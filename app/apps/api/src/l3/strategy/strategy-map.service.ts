import { BadRequestException, Injectable } from '@nestjs/common';
import { AdsService } from '../../l2/ads/ads.service';
import { ComplianceService } from '../../l2/compliance/compliance.service';
import { ForecastService } from '../../l2/forecast/forecast.service';
import { LifecycleService } from '../../l2/lifecycle/lifecycle.service';
import { SupplyService } from '../../l2/supply/supply.service';
import { MarketingService } from '../../l2/marketing/marketing.service';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser } from '../../platform/identity/permissions';
import { MetricsRegistry } from '../../platform/metrics/metrics.registry';
import { MetricsService } from '../../platform/metrics/metrics.service';
import { OrgService } from '../../platform/org/org.service';
import { RulesService } from '../../platform/rules/rules.service';
import { MAP_KPIS, Perspective, PERSPECTIVES } from './strategy.config';
import { StrategyService } from './strategy.service';

const PERIOD_RE = /^\d{4}-\d{2}$/;
const SYSTEM: AuthUser = { id: '00000000-0000-0000-0000-000000000000', username: 'system', displayName: '系统', roles: [], permissions: ['*'] };
const addMonths = (ym: string, n: number) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const lastDay = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
const r4 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);

/** 一个指标的取值：actual 当月、prior 上月（用于无目标时的“不退步”判断与趋势）；na = 无法取数的原因。 */
interface Reading {
  actual: number | null;
  prior?: number | null;
  basis?: string;
  na?: string;
  scope?: string;
}

const lastDayOf = (p: string) => new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5, 7)), 0)).toISOString().slice(0, 10);

export type MapStatus = 'ok' | 'warn' | 'bad' | 'na';

/**
 * 战略地图（BSC，PRD v2.0 §4.2 阶段 2 展示形态）：四个层面的指标从各业务模块实时取数，
 * 目标来自战略意图的 scorecard（缺省取指标目录的缺省目标、财务边界或“与上月比不退步”），
 * 并标出指标服务的年度主题、因果链（学习成长 → 内部流程 → 客户 → 财务）、风险边界与战略假设检验结果。
 */
@Injectable()
export class StrategyMapService {
  constructor(
    private readonly db: DbService,
    private readonly strategy: StrategyService,
    private readonly metrics: MetricsRegistry,
    private readonly metricsService: MetricsService,
    private readonly config: ConfigService,
    private readonly org: OrgService,
    private readonly rules: RulesService,
    private readonly lifecycle: LifecycleService,
    private readonly forecast: ForecastService,
    private readonly ads: AdsService,
    private readonly compliance: ComplianceService,
    private readonly marketing: MarketingService,
    private readonly supply: SupplyService,
  ) {}

  private async guard<T>(f: () => Promise<T>): Promise<T | null> {
    try {
      return await f();
    } catch {
      return null;
    }
  }

  /** 公司（或本人数据范围内最高层级单元）的财务读数。 */
  private async financial(user: AuthUser, p: string) {
    const [board, prev] = await Promise.all([this.metricsService.board(user, p), this.guard(() => this.metricsService.board(user, addMonths(p, -1)))]);
    // 运营部（多个事业部的上级）排在最后；数据范围受限时取可见的第一个单元
    const pick = (b: typeof board | null) => (b ? b.units.find((u) => u.unitCode === board.units[board.units.length - 1]?.unitCode) ?? null : null);
    const cur = pick(board);
    const pre = pick(prev);
    const ad = (u: typeof cur) => (u && u.sales ? (u.tacos ?? null) : null);
    return { unit: cur ? { code: cur.unitCode, name: cur.name } : null, cur, pre, ad: ad(cur), adPrev: ad(pre), warnings: board.warnings };
  }

  private async readings(user: AuthUser, p: string): Promise<{ readings: Record<string, Reading>; unit: { code: string; name: string } | null; warnings: string[] }> {
    const prev = addMonths(p, -1);
    const out: Record<string, Reading> = {};
    const fin = await this.financial(user, p);
    const scope = fin.unit?.name;
    out.F_SALES_ACH = fin.cur?.salesAch != null ? { actual: fin.cur.salesAch, prior: fin.pre?.salesAch ?? null, scope, basis: `销售额 ${Math.round(fin.cur.sales)} ÷ 目标 ${Math.round(fin.cur.salesTarget ?? 0)}` } : { actual: null, na: '没有年度目标或当月销售数据' };
    out.F_GROSS_ACH = fin.cur?.grossAch != null ? { actual: fin.cur.grossAch, prior: fin.pre?.grossAch ?? null, scope, basis: `毛利 ${Math.round(fin.cur.gross)} ÷ 目标 ${Math.round(fin.cur.grossTarget ?? 0)}` } : { actual: null, na: '没有年度目标或当月销售数据' };
    out.F_ROI_R3 = fin.cur?.roiR3 != null ? { actual: fin.cur.roiR3, prior: fin.pre?.roiR3 ?? null, scope, basis: `回款毛利 ÷ 投入（滚动 ${fin.cur.windowMonthsWithData} 个月）` } : { actual: null, na: '没有销售数据' };
    out.F_AD_RATIO = fin.ad != null ? { actual: fin.ad, prior: fin.adPrev, scope, basis: '广告费 ÷ 销售额（结算口径）' } : { actual: null, na: '没有销售数据' };
    const capSnap = ((await this.guard(() => this.supply.snapshots())) ?? []).filter((x) => x.kind === 'fba' && x.snapDate <= lastDayOf(p)).map((x) => x.snapDate).sort().pop();
    const cap = capSnap ? await this.guard(() => this.supply.capital(capSnap)) : null;
    out.F_INVENTORY = cap
      ? { actual: cap.total, basis: `FBA 在库 + 在途 + 本地仓 + 未到货采购（${capSnap} 快照）` }
      : { actual: null, na: '没有库存快照：在导入中心导入领星 FBA 库存与库存明细' };

    // 客户
    const share = async (m: string) => {
      const g = await this.guard(() => this.lifecycle.gears(null, m));
      if (!g || g.period !== m) return null;
      let own = 0;
      let market = 0;
      for (const r of g.rows as { series: { month: string; own: number; market: number }[] }[]) {
        const s = r.series.find((x) => x.month === m);
        if (s) {
          own += s.own;
          market += s.market;
        }
      }
      return market > 0 ? { v: own / market, own, market } : null;
    };
    const [sh, shp] = await Promise.all([share(p), share(prev)]);
    out.C_SHARE = sh ? { actual: sh.v, prior: shp?.v ?? null, basis: `本品购买量 ${Math.round(sh.own)} ÷ 细分市场 ${Math.round(sh.market)}` } : { actual: null, na: '当月没有市场与品牌拆分数据' };
    const [mk, mkp] = await Promise.all([this.guard(() => this.marketing.overview(p)), this.guard(() => this.marketing.overview(prev))]);
    const sumPeople = (o: typeof mk, f: (x: NonNullable<typeof mk>['people'][number]) => number) => (o && o.period ? o.people.reduce((t, x) => t + f(x), 0) : null);
    const net = mk?.period === p ? mk.platforms.reduce((t, x) => t + x.net, 0) : null;
    const netPrev = mkp?.period === prev ? mkp.platforms.reduce((t, x) => t + x.net, 0) : null;
    out.C_MEMBERS = net != null && mk!.platforms.length ? { actual: net, prior: netPrev, basis: `${mk!.platforms.length} 个平台 Σ(新增 − 流失)` } : { actual: null, na: '当月没有会员与私域数据' };
    const ms = mk?.period === p ? sumPeople(mk, (x) => x.edmSales + x.campaignSales) : null;
    const msp = mkp?.period === prev ? sumPeople(mkp, (x) => x.edmSales + x.campaignSales) : null;
    out.C_MKT_SALES = ms != null && mk!.people.length ? { actual: ms, prior: msp, basis: '已批准 / 已结案活动归因窗口内、落在当月的归因销售额' } : { actual: null, na: '当月没有站外归因数据' };
    out.C_RATING = { actual: null, na: '评分、复购待接入客服与账户健康（D10，阶段 3）' };

    // 内部流程
    const launches = await this.guard(() => this.lifecycle.launches(SYSTEM, { status: 'active' }));
    const paced = (launches?.launches ?? []).filter((l) => l.pace);
    out.P_LAUNCH_PACE = paced.length
      ? { actual: paced.filter((l) => l.pace!.onTrack).length / paced.length, basis: `${paced.length} 个进行中的发射项目，评论数达到节奏线的 ${paced.filter((l) => l.pace!.onTrack).length} 个（截至 ${launches!.asOf}）` }
      : { actual: null, na: '没有进行中的新品发射项目' };
    const [acc, accp] = await Promise.all([this.guard(() => this.forecast.accuracy(p)), this.guard(() => this.forecast.accuracy(prev))]);
    out.P_WAPE = acc?.wape != null ? { actual: acc.wape, prior: accp?.wape ?? null, basis: `${p} 实际 vs 截至 ${addMonths(p, -1)} 的预测作业 P50，${acc.rows.length} 个父 ASIN` } : { actual: null, na: `没有截至 ${addMonths(p, -1)} 的预测作业（在月销预测页运行后可得）` };
    const oos = await this.db.query<{ month: string; days: number; n: number }>(
      `SELECT month, sum(oos_days)::float8 AS days, count(*)::int AS n FROM l2_forecast.demand_monthly WHERE active AND month IN ($1, $2) GROUP BY month`,
      [p, prev],
    );
    const o = oos.find((x) => x.month === p);
    out.P_OOS = o ? { actual: o.days, prior: oos.find((x) => x.month === prev)?.days ?? null, basis: `${o.n} 个父 ASIN 的断货天数合计` } : { actual: null, na: '当月没有月度需求与流量数据' };
    const acos = async (m: string) => {
      const d = await this.guard(() => this.ads.parentDays(m));
      if (!d?.length) return null;
      const spend = d.reduce((t, x) => t + x.spend, 0);
      const sales = d.reduce((t, x) => t + x.adSales, 0);
      return sales > 0 ? { v: spend / sales, spend, sales } : null;
    };
    const [ac, acp] = await Promise.all([acos(p), acos(prev)]);
    out.P_ACOS = ac ? { actual: ac.v, prior: acp?.v ?? null, basis: `广告花费 ${Math.round(ac.spend)} ÷ 广告销售额 ${Math.round(ac.sales)}（广告日报）` } : { actual: null, na: '当月没有广告日报' };
    const cert = await this.guard(() => this.compliance.evaluate(lastDay(p)));
    if (cert) {
      const bad = cert.rows.filter((r) => r.configured && (r.status === 'missing' || r.status === 'expired'));
      out.P_CERT = { actual: bad.length, basis: `${cert.rows.filter((r) => r.configured).length} 个配置了必备认证的 SKU，按 ${lastDay(p)} 判断（${cert.source}）` };
    } else out.P_CERT = { actual: null, na: '合规模块不可用' };

    // 学习与成长
    const cov = await this.org.coverage();
    out.L_COVERAGE = { actual: cov.rate, basis: `${cov.total} 条职责中 ${cov.covered} 条有流程或指标落点` };
    const schemes = await this.config.resolveAll<{ positions: string[] }>('appraisal_scheme', lastDay(p));
    const covered = new Set(schemes.flatMap((s) => s.params.positions ?? []));
    const positions = await this.org.positions();
    const active = (positions as { code: string; status?: string }[]).filter((x) => !x.status || x.status === 'active');
    out.L_APPRAISAL = { actual: active.length ? active.filter((x) => covered.has(x.code)).length / active.length : null, basis: `${active.length} 个岗位中 ${active.filter((x) => covered.has(x.code)).length} 个有生效的考核方案` };
    const hyps = (await this.rules.hypotheses()) as { status: string }[];
    out.L_HYPOTHESES = hyps.length ? { actual: hyps.filter((h) => h.status !== 'untested').length / hyps.length, basis: `${hyps.length} 条假设参数中 ${hyps.filter((h) => h.status !== 'untested').length} 条做过检验` } : { actual: null, na: '假设参数表为空' };
    const heads = async (m: string) => new Set((await this.org.incentiveRoster(`${m}-01`, lastDay(m))).map((e) => e.id)).size;
    const [hc, hcp] = await Promise.all([heads(p), heads(prev)]);
    out.L_PRODUCTIVITY = fin.cur && hc ? { actual: fin.cur.gross / hc, prior: fin.pre && hcp ? fin.pre.gross / hcp : null, scope, basis: `毛利 ${Math.round(fin.cur.gross)} ÷ 在职 ${hc} 人` } : { actual: null, na: '没有销售数据或在职人员' };
    return { readings: out, unit: fin.unit, warnings: fin.warnings };
  }

  async map(user: AuthUser, period?: string) {
    const periods = ((await this.metrics.facts?.periods()) ?? []).sort();
    const p = period && PERIOD_RE.test(period) ? period : periods[periods.length - 1];
    if (!p) throw new BadRequestException('还没有经营数据');
    const intent = await this.strategy.intent(p);
    const sc = intent?.params.scorecard ?? {};
    const { readings, unit, warnings } = await this.readings(user, p);
    const kpis = MAP_KPIS.map((k) => {
      const r = readings[k.code] ?? { actual: null, na: '未取数' };
      const override = sc[k.code];
      let target: number | null = override?.target ?? k.target;
      let targetSource = override?.target != null ? '战略意图记分卡' : k.target != null ? '缺省目标' : null;
      if (override?.target == null && k.fromBounds && intent) {
        target = intent.params.bounds[k.fromBounds];
        targetSource = '战略意图财务边界';
      }
      let status: MapStatus = 'na';
      let rule = '';
      if (r.actual != null) {
        const better = (a: number, b: number) => (k.direction === 'up' ? a >= b : a <= b);
        if (target != null) {
          // 达标 → ok；差距在 10% 以内（或零容忍指标未达标）→ warn / bad
          const gap = k.direction === 'up' ? (target ? (target - r.actual) / Math.abs(target) : -r.actual) : target ? (r.actual - target) / Math.abs(target) : r.actual;
          status = better(r.actual, target) ? 'ok' : target !== 0 && gap <= 0.1 ? 'warn' : 'bad';
          rule = `${k.direction === 'up' ? '≥' : '≤'} ${target}`;
        } else if (r.prior != null) {
          status = better(r.actual, r.prior) ? 'ok' : 'warn';
          rule = '不低于上月';
          targetSource = '与上月比';
        } else {
          status = 'na';
          rule = '没有目标与上月数据';
        }
      }
      const theme = override?.theme ?? null;
      return {
        ...k,
        perspectiveName: PERSPECTIVES[k.perspective],
        actual: r.actual == null ? null : r4(r.actual),
        prior: r.prior == null ? null : r4(r.prior),
        target,
        targetSource,
        rule,
        status: r.na ? ('na' as MapStatus) : status,
        basis: r.basis ?? null,
        na: r.na ?? null,
        scope: r.scope ?? null,
        theme,
        themeName: theme != null ? intent?.params.themes[theme] ?? null : null,
      };
    });
    const byCode = new Map(kpis.map((k) => [k.code, k]));
    const hypotheses = await this.strategy.hypotheses(p);
    const order: Perspective[] = ['financial', 'customer', 'process', 'learning'];
    const summary = Object.fromEntries(order.map((x) => [x, { ok: 0, warn: 0, bad: 0, na: 0 }])) as Record<Perspective, Record<MapStatus, number>>;
    for (const k of kpis) summary[k.perspective][k.status]++;
    return {
      period: p,
      periods,
      unit,
      warnings,
      intent: intent
        ? { schemeCode: intent.schemeCode, versionNo: intent.versionNo, year: intent.params.year, themes: intent.params.themes, postures: intent.params.postures, risks: intent.params.risks, bounds: intent.params.bounds }
        : null,
      perspectives: order.map((x) => ({ code: x, name: PERSPECTIVES[x], summary: summary[x], kpis: kpis.filter((k) => k.perspective === x) })),
      /** 因果链：上游（驱动）→ 下游，只列两端都在目录里的 */
      links: kpis.flatMap((k) => k.drives.filter((d) => byCode.has(d)).map((d) => ({ from: k.code, to: d }))),
      themes: (intent?.params.themes ?? []).map((t, i) => ({
        index: i,
        name: t,
        kpis: kpis.filter((k) => k.theme === i).map((k) => ({ code: k.code, name: k.name, status: k.status })),
      })),
      hypotheses,
    };
  }

  /**
   * 库存资金占用对照资源额度：父 ASIN 与事业部的实际占用（供应链镜像）÷ 当月生效的库存资金额度；
   * 公司合计对照战略意图财务边界的最大库存资金占用。≥ 90% 记为接近，> 100% 记为超额度。
   */
  async inventoryCapital(period?: string) {
    if (period && !PERIOD_RE.test(period)) throw new BadRequestException('period 应为 YYYY-MM');
    const cap = await this.supply.capital(period ? lastDayOf(period) : undefined);
    const p = period ?? (cap.fbaDate ?? '').slice(0, 7);
    const [quota, intent] = p ? await Promise.all([this.strategy.quota(p), this.strategy.intent(p)]) : [null, null];
    const q = quota?.params.inventory ?? {};
    const status = (actual: number, limit: number | null) => (limit == null || limit <= 0 ? 'none' : actual > limit ? 'over' : actual >= limit * 0.9 ? 'near' : 'ok');
    const units = new Map<string, { unit: string; quota: number | null; actual: number; parents: { parentAsin: string; parentName: string; quota: number | null; actual: number; fba: number; inbound: number; local: number; openPo: number; ratio: number | null; status: string }[] }>();
    for (const x of cap.parents) {
      const unit = x.unit ?? Object.keys(q).find((u) => q[u].parents?.[x.parentAsin] != null) ?? '（未归事业部）';
      const u = units.get(unit) ?? { unit, quota: q[unit]?.total ?? null, actual: 0, parents: [] };
      const limit = q[unit]?.parents?.[x.parentAsin] ?? null;
      u.actual += x.total;
      u.parents.push({ parentAsin: x.parentAsin, parentName: x.parentName, quota: limit, actual: x.total, fba: x.fba, inbound: x.inbound, local: x.local, openPo: x.openPo, ratio: limit ? Math.round((x.total / limit) * 1e4) / 1e4 : null, status: status(x.total, limit) });
      units.set(unit, u);
    }
    const rows = [...units.values()].map((u) => ({ ...u, actual: Math.round(u.actual * 100) / 100, ratio: u.quota ? Math.round((u.actual / u.quota) * 1e4) / 1e4 : null, status: status(u.actual, u.quota) })).sort((a, b) => a.unit.localeCompare(b.unit));
    const bound = intent?.params.bounds.max_inventory_capital ?? null;
    return {
      period: p || null,
      fbaDate: cap.fbaDate,
      localDate: cap.localDate,
      quota: quota ? `${quota.schemeCode} v${quota.versionNo}` : null,
      units: rows,
      total: cap.total,
      bound,
      boundStatus: status(cap.total, bound),
      over: rows.flatMap((u) => u.parents.filter((x) => x.status === 'over').map((x) => x.parentAsin)),
    };
  }
}
