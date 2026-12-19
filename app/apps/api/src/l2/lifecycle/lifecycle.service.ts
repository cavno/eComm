import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../platform/audit/audit.service';
import { ConfigRegistry } from '../../platform/config/config.registry';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser, hasPermission } from '../../platform/identity/permissions';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { round2 } from '../../platform/ingest/normalize';
import { MdmService } from '../../platform/mdm/mdm.service';
import { AdsService } from '../ads/ads.service';
import { AdPolicyRegistry } from '../ads/policy.registry';
import { launchWeeklyImporter, marketMonthlyImporter } from './lifecycle.importer';
import {
  alarmIllusion,
  alarmShare,
  computeBurns,
  DEFAULT_LIFECYCLE_RULES,
  deriveParams,
  downStreak,
  G0_ITEMS,
  g1Verdict,
  g2Verdict,
  g3Verdict,
  GateVerdict,
  gearOf,
  LaunchParams,
  LIFECYCLE_RULES,
  LifecycleRules,
  phaseOf,
  reviewPace,
  slope,
  validateLaunchParams,
  validateLifecycleRules,
  WeekRow,
  ymAdd,
  yoyOrMom,
} from './lifecycle.logic';

const PERIOD_RE = /^\d{4}-\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const GATES = ['G0', 'G1', 'G2', 'G3'] as const;
type Gate = (typeof GATES)[number];
/** 各门的审理周（数据满该周即到期）与可选结论；cleared 为放行结论。 */
const GATE_SPEC: Record<Gate, { week: number; outcomes: string[]; cleared: string[]; name: string }> = {
  G0: { week: 0, outcomes: ['pass'], cleared: ['pass'], name: '发射前清单' },
  G1: { week: 2, outcomes: ['pass', 'fix'], cleared: ['pass'], name: '转化底线与探索纪律' },
  G2: { week: 8, outcomes: ['full', 'downgrade', 'review', 'surgery', 'exit'], cleared: ['full', 'downgrade'], name: '生死线' },
  G3: { week: 12, outcomes: ['graduate', 'alert'], cleared: ['graduate'], name: 'TACOS 拐点' },
};
const OUTCOME_LABEL: Record<string, string> = {
  pass: '通过',
  fix: '需整改',
  full: '满配放量',
  downgrade: '降档放量',
  review: '两周复审',
  surgery: '先手术后复审',
  exit: '退出',
  graduate: '毕业',
  alert: '依赖型警报',
};
const SYSTEM: AuthUser = { id: '00000000-0000-0000-0000-000000000000', username: 'system', displayName: '系统', roles: [], permissions: ['*'] };

const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const monthEnd = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const todayCN = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);

interface LaunchRow {
  id: number;
  parentAsin: string;
  name: string;
  startDate: string;
  params: LaunchParams;
  g0Checks: boolean[];
  status: 'active' | 'graduated' | 'exited' | 'closed';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  /** 来源尽调档案（市场尽调立项后生成的项目） */
  diligenceId: number | null;
}
interface DecisionRow {
  id: number;
  launchId: number;
  gate: Gate;
  week: number;
  systemStatus: string;
  systemVerdict: string;
  decision: 'accept' | 'override';
  outcome: string;
  suggestRole: string | null;
  note: string | null;
  decidedBy: string;
  decidedAt: string;
}
type Verdict = Omit<GateVerdict, 'gate'>;
export interface LifecycleSuggestion {
  role: string;
  rule: string;
  source: 'launch' | 'gear';
}

/**
 * L2 运营生命周期（PRD v2.0 D5）：
 * - 老品档位：市场与品牌拆分月度数据 → 档位判定树（退役收割 / 防御战 / 再加速 / 现金牛）、份额与利润幻觉警报、建议组合角色；
 * - 新品发射：判决书参数 → 作战阈值，作战周报（广告列按周汇总广告日报），阶段门 G0–G3 判决与签字，新品三本账（信息 / 评论 / 排名）。
 * 建议角色经 suggestions() 提供给 L3 组合评审。阈值来自配置 lifecycle_rules。
 */
@Injectable()
export class LifecycleService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly configTypes: ConfigRegistry,
    private readonly config: ConfigService,
    private readonly mdm: MdmService,
    private readonly ads: AdsService,
    private readonly policy: AdPolicyRegistry,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.ingest.register(marketMonthlyImporter);
    this.ingest.register(launchWeeklyImporter);
    this.configTypes.register({
      code: LIFECYCLE_RULES,
      name: '生命周期规则',
      module: 'l2.lifecycle',
      description: '老品档位判定树阈值（退役 / 防御 / 再加速）、份额与利润幻觉警报、档位 → 建议角色；新品阶段门 G1 转化底线、G2 生死线折扣与最少点击、G3 拐点斜率与毕业角色',
      lockByPeriod: false,
      validate: validateLifecycleRules,
    });
  }

  async rules(on: string): Promise<{ schemeCode: string; versionNo: number | null; params: LifecycleRules; source: string }> {
    const [v] = await this.config.resolveAll<LifecycleRules>(LIFECYCLE_RULES, on);
    if (v) return { schemeCode: v.schemeCode, versionNo: v.versionNo, params: v.params, source: `${v.schemeCode} v${v.versionNo}` };
    return { schemeCode: 'DEFAULT', versionNo: null, params: DEFAULT_LIFECYCLE_RULES, source: '内置默认' };
  }

  async marketPeriods(): Promise<string[]> {
    const rows = await this.db.query<{ month: string }>(`SELECT DISTINCT month FROM l2_lifecycle.market_monthly WHERE active ORDER BY month DESC`);
    return rows.map((r) => r.month);
  }

  /** 市场购买量与本品购买量（父 ASIN × 月），供预测的自下而上腿使用。 */
  async marketSeries(): Promise<Map<string, { month: string; market: number; own: number }[]>> {
    const rows = await this.db.query<{ parentAsin: string; month: string; market: number; own: number }>(
      `SELECT parent_asin AS "parentAsin", month, market_units::float8 AS market, own_units::float8 AS own
         FROM l2_lifecycle.market_monthly WHERE active ORDER BY parent_asin, month`,
    );
    const out = new Map<string, { month: string; market: number; own: number }[]>();
    for (const r of rows) out.set(r.parentAsin, [...(out.get(r.parentAsin) ?? []), { month: r.month, market: r.market, own: r.own }]);
    return out;
  }

  // ───────── 老品档位 ─────────
  async gears(user: AuthUser | null, period?: string) {
    const periods = await this.marketPeriods();
    const p = period || periods[0];
    if (!p) return { period: null, periods, rules: null, rows: [], missing: [], warnings: ['尚未导入市场与品牌拆分数据（导入中心 → 市场与品牌拆分（月））'] };
    if (!PERIOD_RE.test(p)) throw new BadRequestException('期间格式应为 YYYY-MM');
    const rules = await this.rules(`${p}-01`);
    const R = rules.params;
    const visible = user ? await this.ads.visibleParents(user, p) : null;
    const [parents, roles, launches] = await Promise.all([this.mdm.parentList(), this.policy.roles(p), this.activeLaunchParents()]);
    const data = await this.db.query<{ parentAsin: string; month: string; market: number; own: number; brand: number | null; nonbrand: number | null }>(
      `SELECT parent_asin AS "parentAsin", month, market_units::float8 AS market, own_units::float8 AS own,
              brand_ad_sales::float8 AS brand, nonbrand_ad_sales::float8 AS nonbrand
         FROM l2_lifecycle.market_monthly WHERE active AND month <= $1 AND month > $2 ORDER BY parent_asin, month`,
      [p, ymAdd(p, -24)],
    );
    const by = new Map<string, typeof data>();
    for (const d of data) by.set(d.parentAsin, [...(by.get(d.parentAsin) ?? []), d]);
    const rows = [];
    const missing: { parentAsin: string; name: string; reason: string }[] = [];
    for (const par of parents) {
      if (visible && !visible.has(par.asin)) continue;
      const ser = by.get(par.asin) ?? [];
      const role = roles.get(par.asin) ?? null;
      if (!ser.length) {
        missing.push({ parentAsin: par.asin, name: par.name, reason: launches.has(par.asin) ? '新品发射中（见新品发射）' : '无市场数据' });
        continue;
      }
      const last = ser[ser.length - 1].month;
      const recent = ser.filter((s) => s.month > ymAdd(p, -12));
      const shares = recent.map((s) => (s.market > 0 ? s.own / s.market : 0));
      const mk = yoyOrMom(ser.map((s) => ({ ym: s.month, v: s.market })));
      const nbSer = ser.filter((s) => s.nonbrand != null).map((s) => ({ ym: s.month, v: s.nonbrand! }));
      const nb = yoyOrMom(nbSer);
      const ev = { exitFlag: role === '退出', mktG: mk.g, mktMode: mk.mode, nbG: nb.g, nbMode: nb.mode, shareSlope: slope(shares.map((x) => x * 100)), streak: downStreak(shares) };
      const stale = last < p;
      const enough = ser.length >= 6;
      const g = enough ? gearOf(ev, R.gear) : null;
      const split = ser
        .filter((s) => s.brand != null && s.nonbrand != null && s.brand + s.nonbrand > 0)
        .map((s) => ({ ym: s.month, brandSh: s.brand! / (s.brand! + s.nonbrand!), nS: s.nonbrand! }));
      const share = enough ? alarmShare(ev, R.gear, R.alarms) : null;
      const illusion = alarmIllusion(split, R.alarms);
      rows.push({
        parentAsin: par.asin,
        name: par.name,
        buUnit: par.buUnit,
        role,
        inLaunch: launches.has(par.asin),
        months: ser.length,
        lastMonth: last,
        stale,
        gear: g?.gear ?? null,
        why: g?.why ?? [`仅 ${ser.length} 个月数据（至少 6 个月）`],
        suggestedRole: g && !stale ? R.gear_role[g.gear] : null,
        alarms: { share, illusion },
        evidence: {
          marketGrowth: ev.mktG,
          marketMode: ev.mktMode,
          nonbrandGrowth: ev.nbG,
          nonbrandMode: ev.nbMode,
          shareSlope: round2(ev.shareSlope * 1000) / 1000,
          streak: ev.streak,
          share: shares.length ? shares[shares.length - 1] : null,
        },
        series: recent.map((s, i) => ({ month: s.month, market: s.market, own: s.own, share: shares[i], brandShare: s.brand != null && s.nonbrand != null && s.brand + s.nonbrand > 0 ? s.brand / (s.brand + s.nonbrand) : null })),
      });
    }
    const warnings: string[] = [];
    const stale = rows.filter((r) => r.stale);
    if (stale.length) warnings.push(`${stale.map((r) => r.name).join('、')} 的市场数据未更新到 ${p}，不给出建议角色`);
    return { period: p, periods, rules: { schemeCode: rules.schemeCode, versionNo: rules.versionNo, source: rules.source }, rows, missing, warnings };
  }

  // ───────── 新品发射 ─────────
  private async activeLaunchParents(): Promise<Set<string>> {
    const rows = await this.db.query<{ asin: string }>(`SELECT parent_asin AS asin FROM l2_lifecycle.launches WHERE status = 'active'`);
    return new Set(rows.map((r) => r.asin));
  }

  private async launchRows(where = 'true', params: unknown[] = []): Promise<LaunchRow[]> {
    return this.db.query<LaunchRow>(
      `SELECT id::int, parent_asin AS "parentAsin", name, start_date::text AS "startDate", params, g0_checks AS "g0Checks", status,
              created_by AS "createdBy", created_at AS "createdAt", updated_at AS "updatedAt", closed_at AS "closedAt",
              diligence_id::int AS "diligenceId"
         FROM l2_lifecycle.launches WHERE ${where} ORDER BY start_date DESC, id DESC`,
      params,
    );
  }

  private async launchRow(id: number): Promise<LaunchRow> {
    const [r] = await this.launchRows('id = $1', [id]);
    if (!r) throw new NotFoundException('发射项目不存在');
    return r;
  }

  private async decisions(launchIds: number[]): Promise<DecisionRow[]> {
    if (!launchIds.length) return [];
    return this.db.query<DecisionRow>(
      `SELECT id::int, launch_id::int AS "launchId", gate, week, system_status AS "systemStatus", system_verdict AS "systemVerdict", decision, outcome,
              suggest_role AS "suggestRole", note, decided_by AS "decidedBy", decided_at AS "decidedAt"
         FROM l2_lifecycle.gate_decisions WHERE launch_id = ANY($1) ORDER BY decided_at, id`,
      [launchIds],
    );
  }

  /** 截至日：广告日报最新数据日与期间末 / 今天的较早者。 */
  private async asOf(period?: string): Promise<string> {
    const max = (await this.ads.maxDay()) ?? todayCN();
    const cap = period ? monthEnd(period) : todayCN();
    return max < cap ? max : cap;
  }

  private async assertVisible(user: AuthUser, parentAsin: string, asOf: string) {
    const visible = await this.ads.visibleParents(user, asOf.slice(0, 7));
    if (visible && !visible.has(parentAsin)) throw new ForbiddenException('该父 ASIN 不在你的数据范围内');
  }

  /** 作战周报：第 wk 周 = 发射日起第 wk 个完整 7 天；广告列按周汇总广告日报，其余取周报导入。 */
  async weeks(l: Pick<LaunchRow, 'parentAsin' | 'startDate'>, asOf: string): Promise<(WeekRow & { weekStart: string; imported: boolean })[]> {
    const n = Math.floor((daysBetween(l.startDate, asOf) + 1) / 7);
    if (n <= 0) return [];
    const end = addDays(l.startDate, n * 7 - 1);
    const [days, wk] = await Promise.all([
      this.ads.parentDaysBetween(l.parentAsin, l.startDate, end),
      this.db.query<{ weekStart: string; totalSales: number; units: number; sessions: number; reviews: number; imp: number | null; clk: number | null; pur: number | null }>(
        `SELECT week_start::text AS "weekStart", total_sales::float8 AS "totalSales", units::float8 AS units, sessions::float8 AS sessions, reviews::float8 AS reviews,
                imp_share::float8 AS imp, click_share::float8 AS clk, purchase_share::float8 AS pur
           FROM l2_lifecycle.launch_weekly WHERE active AND parent_asin = $1 AND week_start BETWEEN $2::date AND $3::date ORDER BY week_start`,
        [l.parentAsin, l.startDate, end],
      ),
    ]);
    const out = Array.from({ length: n }, (_, i) => ({
      wk: i + 1,
      weekStart: addDays(l.startDate, i * 7),
      adSpend: 0,
      adClicks: 0,
      adOrders: 0,
      adSales: 0,
      totalSales: 0,
      units: 0,
      sessions: 0,
      reviews: 0,
      impSh: null as number | null,
      clkSh: null as number | null,
      purSh: null as number | null,
      imported: false,
    }));
    for (const d of days) {
      const w = out[Math.floor(daysBetween(l.startDate, d.day) / 7)];
      if (!w) continue;
      w.adSpend += d.spend;
      w.adClicks += d.clicks;
      w.adOrders += d.orders;
      w.adSales += d.adSales;
    }
    for (const r of wk) {
      const w = out[Math.floor(daysBetween(l.startDate, r.weekStart) / 7)];
      if (!w) continue;
      Object.assign(w, { totalSales: r.totalSales, units: r.units, sessions: r.sessions, reviews: r.reviews, impSh: r.imp, clkSh: r.clk, purSh: r.pur, imported: true });
    }
    // 累计评论数未导入的周沿用上周
    for (let i = 1; i < out.length; i++) if (!out[i].imported) out[i].reviews = out[i - 1].reviews;
    return out;
  }

  /** 一个发射项目截至某日的完整评估：阈值、周报、三本账、阶段门判决与签字、评论配速。 */
  private async evaluate(l: LaunchRow, decisions: DecisionRow[], asOf: string) {
    const rules = await this.rules(asOf);
    const R = rules.params.launch;
    const P = l.params;
    const D = deriveParams(P, R);
    const rows = await this.weeks(l, asOf);
    const maxWk = rows.length;
    const burns = computeBurns(rows, D, P);
    const mine = decisions.filter((d) => d.launchId === l.id);
    const latest = (g: Gate) => [...mine].reverse().find((d) => d.gate === g) ?? null;
    const checks = G0_ITEMS.map((_, i) => !!l.g0Checks?.[i]);
    const left = G0_ITEMS.filter((_, i) => !checks[i]);
    // G1 的两项探索纪律在签字时确认（签字接口强制），判决只审转化底线
    const g1 = g1Verdict(rows, P, D, R, { a: true, b: true });
    if (g1.status !== 'pending' && !latest('G1')) g1.notes.push('签字时需确认两项探索纪律：前 14 天词级 CVR 不作决策依据；预写否定词表第 1 天挂上');
    const verdicts: Record<Gate, Verdict> = {
      G0: left.length
        ? { status: 'fix', verdict: 'G0 清单未齐', suggestRole: null, notes: [`尚有 ${left.length} 项未完成：${left.join('；')}`] }
        : { status: 'pass', verdict: 'G0 清单齐备', suggestRole: null, notes: ['十项全部勾选，可签字放行发射'] },
      G1: g1,
      G2: g2Verdict(rows, P, D, R),
      G3: g3Verdict(rows, R),
    };
    const gates = GATES.map((g, i) => {
      const dec = latest(g);
      const prev = i > 0 ? latest(GATES[i - 1]) : null;
      const prevCleared = i === 0 || (!!prev && GATE_SPEC[GATES[i - 1]].cleared.includes(prev.outcome));
      const cleared = !!dec && GATE_SPEC[g].cleared.includes(dec.outcome);
      const due = maxWk >= GATE_SPEC[g].week;
      const v = verdicts[g];
      return {
        gate: g,
        name: GATE_SPEC[g].name,
        week: GATE_SPEC[g].week,
        due,
        system: { status: v.status, verdict: v.verdict, suggestRole: v.suggestRole, notes: v.notes } as Verdict,
        decision: dec,
        history: mine.filter((d) => d.gate === g),
        cleared,
        signable: l.status === 'active' && prevCleared && !cleared && due && !['pending', 'insufficient'].includes(v.status) && !(g === 'G0' && v.status !== 'pass'),
      };
    });
    const ph = phaseOf(maxWk);
    const pace = reviewPace(rows.filter((r) => r.imported), P);
    const pctOf = (v: number, cap: number) => (cap > 0 ? v / cap : null);
    const books = [
      { key: 'info', name: '信息账', note: '第 1–8 周广告花费：买关键词与转化率的信息', burn: round2(burns.info), cap: round2(D.infoCap) },
      { key: 'review', name: '评论账', note: `补贴期（前 ${P.sub_weeks} 周）件数 × 单件补贴：买到评论目标 ${P.p25} 条`, burn: round2(burns.review), cap: round2(D.reviewCap) },
      { key: 'rank', name: '排名账', note: '第 9 周起超出盈亏平衡 ACOS 的广告花费：买自然位', burn: round2(burns.rank), cap: round2(D.rankCap) },
    ].map((b) => {
      const pct = pctOf(b.burn, b.cap);
      return { ...b, pct, level: pct == null ? 'g' : pct > 1 ? 'r' : pct > 0.8 ? 'y' : 'g' };
    });
    return {
      asOf,
      rules: { schemeCode: rules.schemeCode, versionNo: rules.versionNo, source: rules.source },
      derived: {
        cpcMid: round2(D.cpcMid),
        beCVR: D.beCVR,
        beACOS: D.beACOS,
        g2CVR: D.g2CVR,
        g1Floor: P.prior_cvr * R.g1_floor,
        infoCap: round2(D.infoCap),
        organicNeed: D.organicNeed,
        ordersNeed: D.ordersNeed,
        reviewCap: round2(D.reviewCap),
        rankCap: D.rankCap,
      },
      week: maxWk,
      phase: ph,
      weeks: rows.map((r) => ({
        ...r,
        adSpend: round2(r.adSpend),
        adSales: round2(r.adSales),
        acos: r.adSales > 0 ? r.adSpend / r.adSales : null,
        tacos: r.totalSales > 0 ? r.adSpend / r.totalSales : null,
        organic: r.totalSales > 0 ? 1 - r.adSales / r.totalSales : null,
        cvr: r.sessions > 0 ? r.units / r.sessions : null,
        adCvr: r.adClicks > 0 ? r.adOrders / r.adClicks : null,
        r2: r.clkSh && r.purSh != null ? r.purSh / r.clkSh : null,
      })),
      missingWeeks: rows.filter((r) => !r.imported).map((r) => r.wk),
      books,
      burnSeries: burns.series.map((s) => ({ wk: s.wk, info: round2(s.info), review: round2(s.review), rank: round2(s.rank) })),
      pace: pace && { ...pace, need: round2(pace.need), gap: round2(pace.gap), rate: round2(pace.rate), proj: round2(pace.proj) },
      gates,
      g0: G0_ITEMS.map((text, i) => ({ text, done: checks[i] })),
      nextGate: gates.find((g) => !g.cleared) ?? null,
    };
  }

  async launches(user: AuthUser, opts: { status?: string } = {}) {
    const asOf = await this.asOf();
    const visible = await this.ads.visibleParents(user, asOf.slice(0, 7));
    const all = (await this.launchRows(opts.status ? 'status = $1' : 'true', opts.status ? [opts.status] : [])).filter((l) => !visible || visible.has(l.parentAsin));
    const decs = await this.decisions(all.map((l) => l.id));
    const parents = new Map((await this.mdm.parentList()).map((p) => [p.asin, p]));
    const out = [];
    for (const l of all) {
      const e = await this.evaluate(l, decs, asOf);
      out.push({
        id: l.id,
        parentAsin: l.parentAsin,
        parentName: parents.get(l.parentAsin)?.name ?? l.parentAsin,
        buUnit: parents.get(l.parentAsin)?.buUnit ?? null,
        name: l.name,
        startDate: l.startDate,
        status: l.status,
        week: e.week,
        phase: e.phase,
        nextGate: e.nextGate && {
          gate: e.nextGate.gate,
          due: e.nextGate.due,
          signable: e.nextGate.signable,
          verdict: e.nextGate.system.verdict,
          status: e.nextGate.system.status,
          /** 到期日：G0 为项目创建日，其余为审理周最后一天 */
          dueSince: e.nextGate.week ? addDays(l.startDate, e.nextGate.week * 7 - 1) : new Date(l.createdAt).toISOString().slice(0, 10),
        },
        books: e.books.map((b) => ({ key: b.key, name: b.name, pct: b.pct, level: b.level })),
        pace: e.pace && { have: e.pace.have, need: e.pace.need, onTrack: e.pace.onTrack },
      });
    }
    return { asOf, launches: out, g0Items: G0_ITEMS };
  }

  async launch(user: AuthUser, id: number) {
    const l = await this.launchRow(id);
    const asOf = await this.asOf();
    await this.assertVisible(user, l.parentAsin, asOf);
    const e = await this.evaluate(l, await this.decisions([l.id]), asOf);
    const par = (await this.mdm.parentList()).find((p) => p.asin === l.parentAsin);
    return { ...l, parentName: par?.name ?? l.parentAsin, buUnit: par?.buUnit ?? null, ...e };
  }

  /** 新建发射项目；diligenceId 由市场尽调立项调用时传入（判决书参数来自尽调档案）。 */
  async createLaunch(user: AuthUser, b: { parentAsin?: string; name?: string; startDate?: string; params?: Partial<LaunchParams> }, diligenceId: number | null = null) {
    const asin = (b.parentAsin ?? '').trim().toUpperCase();
    const parents = await this.mdm.parentList();
    const par = parents.find((p) => p.asin === asin);
    if (!par) throw new BadRequestException('父 ASIN 不在主数据中');
    if (!b.startDate || !DATE_RE.test(b.startDate)) throw new BadRequestException('发射日期格式应为 YYYY-MM-DD');
    await this.assertVisible(user, asin, b.startDate);
    const errs = validateLaunchParams(b.params ?? {});
    if (errs.length) throw new BadRequestException(`判决书参数不完整：${errs.join('；')}`);
    if (await this.db.query(`SELECT 1 FROM l2_lifecycle.launches WHERE parent_asin = $1 AND status = 'active'`, [asin]).then((r) => r.length))
      throw new BadRequestException('该父 ASIN 已有进行中的发射项目');
    const [r] = await this.db.query<{ id: number }>(
      `INSERT INTO l2_lifecycle.launches(parent_asin, name, start_date, params, created_by, diligence_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id::int`,
      [asin, b.name?.trim() || `${par.name} 发射`, b.startDate, JSON.stringify(b.params), user.username, diligenceId],
    );
    await this.audit.record({ action: 'lifecycle.launch_created', actorId: user.id, actorName: user.username, objectType: 'launch', objectId: String(r.id), detail: { parentAsin: asin, startDate: b.startDate, diligenceId } });
    return this.launch(user, r.id);
  }

  private async editable(user: AuthUser, id: number) {
    const l = await this.launchRow(id);
    if (l.status !== 'active') throw new BadRequestException('项目已结束，不能修改');
    await this.assertVisible(user, l.parentAsin, await this.asOf());
    return l;
  }

  /** 修改判决书参数：G2 签字后阈值冻结（生死线是预注册的，事后改线等于作弊）。 */
  async updateLaunch(user: AuthUser, id: number, b: { name?: string; startDate?: string; params?: Partial<LaunchParams>; reason?: string }) {
    const l = await this.editable(user, id);
    const decs = await this.decisions([id]);
    if (b.params) {
      if (decs.some((d) => d.gate === 'G2')) throw new BadRequestException('G2 已签字，判决书参数冻结（生死线是预注册的）');
      const errs = validateLaunchParams(b.params);
      if (errs.length) throw new BadRequestException(`判决书参数不完整：${errs.join('；')}`);
      if (!b.reason?.trim()) throw new BadRequestException('修改判决书参数需要说明原因');
    }
    if (b.startDate && b.startDate !== l.startDate) {
      if (!DATE_RE.test(b.startDate)) throw new BadRequestException('发射日期格式应为 YYYY-MM-DD');
      if (decs.length) throw new BadRequestException('已有阶段门签字，不能修改发射日期');
    }
    await this.db.query(
      `UPDATE l2_lifecycle.launches SET name = coalesce($2, name), start_date = coalesce($3::date, start_date), params = coalesce($4::jsonb, params), updated_at = now() WHERE id = $1`,
      [id, b.name?.trim() || null, b.startDate ?? null, b.params ? JSON.stringify(b.params) : null],
    );
    await this.audit.record({ action: 'lifecycle.launch_updated', actorId: user.id, actorName: user.username, objectType: 'launch', objectId: String(id), detail: { before: l.params, after: b.params ?? null, startDate: b.startDate ?? null, reason: b.reason ?? null } });
    return this.launch(user, id);
  }

  async setChecks(user: AuthUser, id: number, checks: boolean[]) {
    await this.editable(user, id);
    if (!Array.isArray(checks) || checks.length !== G0_ITEMS.length) throw new BadRequestException(`G0 清单应为 ${G0_ITEMS.length} 项`);
    if ((await this.decisions([id])).some((d) => d.gate === 'G0')) throw new BadRequestException('G0 已签字，清单冻结');
    await this.db.query(`UPDATE l2_lifecycle.launches SET g0_checks = $2, updated_at = now() WHERE id = $1`, [id, JSON.stringify(checks.map(Boolean))]);
    return this.launch(user, id);
  }

  async close(user: AuthUser, id: number, b: { reason?: string }) {
    await this.editable(user, id);
    if (!b.reason?.trim()) throw new BadRequestException('关闭项目需要说明原因');
    await this.db.query(`UPDATE l2_lifecycle.launches SET status = 'closed', closed_at = now(), updated_at = now() WHERE id = $1`, [id]);
    await this.audit.record({ action: 'lifecycle.launch_closed', actorId: user.id, actorName: user.username, objectType: 'launch', objectId: String(id), detail: { reason: b.reason } });
    return this.launch(user, id);
  }

  /**
   * 阶段门签字：采纳系统判决，或改判（必须写理由）。G1 签字同时确认两项探索纪律。
   * G2 退出 → 项目转“已退出”、建议角色“退出”；G3 毕业 → 项目转“已毕业”、建议角色为毕业角色。按 G0 → G3 顺序放行。
   */
  async decide(user: AuthUser, id: number, gate: string, b: { decision?: 'accept' | 'override'; outcome?: string; note?: string; discipline?: { a?: boolean; b?: boolean } }) {
    if (!GATES.includes(gate as Gate)) throw new BadRequestException('阶段门应为 G0–G3');
    const g = gate as Gate;
    const l = await this.editable(user, id);
    if (l.createdBy === user.username && g !== 'G0' && !hasPermission(user.permissions, 'platform.config.approve'))
      throw new ForbiddenException('项目创建人不能为自己的项目签 G1–G3（需上级签字）');
    const asOf = await this.asOf();
    const decs = await this.decisions([id]);
    if (g === 'G1') {
      if (!b.discipline?.a || !b.discipline?.b) throw new BadRequestException('G1 签字需确认两项探索纪律：前 14 天词级 CVR 不作决策依据；预写否定词表第 1 天挂上');
    }
    const e = await this.evaluate(l, decs, asOf);
    const gi = e.gates.find((x) => x.gate === g)!;
    const sys = gi.system;
    const idx = GATES.indexOf(g);
    if (idx > 0 && !e.gates[idx - 1].cleared) throw new BadRequestException(`${GATES[idx - 1]} 尚未放行`);
    if (gi.cleared) throw new BadRequestException(`${g} 已放行`);
    if (!gi.due) throw new BadRequestException(`${g} 在第 ${GATE_SPEC[g].week} 周审理，当前第 ${e.week} 周`);
    if (['pending', 'insufficient'].includes(sys.status)) throw new BadRequestException(`${g} 当前不可判决：${sys.notes[0] ?? sys.verdict}`);
    if (g === 'G0' && sys.status !== 'pass') throw new BadRequestException('G0 清单未齐，不能放行');
    const decision = b.decision === 'override' ? 'override' : 'accept';
    let outcome = sys.status;
    if (decision === 'override') {
      if (!b.outcome || !GATE_SPEC[g].outcomes.includes(b.outcome)) throw new BadRequestException(`改判结论应为：${GATE_SPEC[g].outcomes.map((o) => `${o}（${OUTCOME_LABEL[o]}）`).join('、')}`);
      if (b.outcome === sys.status) throw new BadRequestException('改判结论与系统判决相同，请直接采纳');
      if ((b.note ?? '').trim().length < 5) throw new BadRequestException('改判需要写明理由（至少 5 个字）');
      outcome = b.outcome;
    }
    const rules = await this.rules(asOf);
    const suggestRole = outcome === 'exit' ? '退出' : outcome === 'graduate' ? rules.params.launch.graduate_role : null;
    const snapshot = { asOf, week: e.week, system: sys, derived: e.derived, books: e.books, params: l.params };
    await this.db.tx(async (c) => {
      await c.query(
        `INSERT INTO l2_lifecycle.gate_decisions(launch_id, gate, week, system_status, system_verdict, decision, outcome, suggest_role, note, snapshot, decided_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id, g, e.week, sys.status, sys.verdict, decision, outcome, suggestRole, b.note?.trim() || null, JSON.stringify(snapshot), user.username],
      );
      if (outcome === 'exit') await c.query(`UPDATE l2_lifecycle.launches SET status = 'exited', closed_at = now(), updated_at = now() WHERE id = $1`, [id]);
      if (outcome === 'graduate') await c.query(`UPDATE l2_lifecycle.launches SET status = 'graduated', closed_at = now(), updated_at = now() WHERE id = $1`, [id]);
    });
    await this.audit.record({
      action: 'lifecycle.gate_signed',
      actorId: user.id,
      actorName: user.username,
      objectType: 'launch',
      objectId: String(id),
      detail: { gate: g, decision, outcome, system: sys.status, note: b.note ?? null },
    });
    return this.launch(user, id);
  }

  /** 待签字的阶段门（待办）：进行中项目的下一道门已到审理周且可判决。 */
  async dueGates(user: AuthUser) {
    const { launches } = await this.launches(user, { status: 'active' });
    return launches.filter((l) => l.nextGate?.signable).map((l) => ({ ...l, gate: l.nextGate!.gate }));
  }

  /**
   * 供 L3 组合评审的建议角色（父 ASIN → 角色）：
   * 新品项目优先（已签字的退出 / 毕业 → 判决中的退出 / 毕业 → 发射中），其余按老品档位。
   * 某期间无数据的父 ASIN 不出现，由调用方回退到简版规则。
   */
  async suggestions(period: string): Promise<Map<string, LifecycleSuggestion>> {
    const out = new Map<string, LifecycleSuggestion>();
    const end = monthEnd(period);
    const asOf = await this.asOf(period);
    const all = (await this.launchRows('start_date <= $1', [end])).reverse(); // 新的覆盖旧的
    const decs = await this.decisions(all.map((l) => l.id));
    for (const l of all) {
      // 已签字的结论即时生效（评审在月初针对上月数据进行，签字通常晚于期间末）
      const signed = decs.filter((d) => d.launchId === l.id);
      const exit = signed.find((d) => d.outcome === 'exit');
      const grad = signed.find((d) => d.outcome === 'graduate');
      if (exit) out.set(l.parentAsin, { role: '退出', rule: `新品 G2 已签字退出（${exit.decidedBy}）`, source: 'launch' });
      else if (grad) out.set(l.parentAsin, { role: grad.suggestRole ?? '现金牛', rule: `新品 G3 已签字毕业（${grad.decidedBy}）`, source: 'launch' });
      else if (l.status === 'closed') continue;
      else {
        const e = await this.evaluate(l, decs, asOf);
        const g2 = e.gates.find((g) => g.gate === 'G2')!;
        const g3 = e.gates.find((g) => g.gate === 'G3')!;
        if (g2.system.suggestRole && !g2.cleared) out.set(l.parentAsin, { role: g2.system.suggestRole, rule: `新品第 ${e.week} 周 ${g2.system.verdict}（待签字）`, source: 'launch' });
        else if (g3.system.suggestRole) out.set(l.parentAsin, { role: g3.system.suggestRole, rule: `新品第 ${e.week} 周 ${g3.system.verdict}（待签字）`, source: 'launch' });
        else out.set(l.parentAsin, { role: '发射', rule: `新品发射第 ${e.week} 周 · ${e.phase.name}${e.nextGate ? ` · 下一道门 ${e.nextGate.gate}` : ''}`, source: 'launch' });
      }
    }
    const gears = await this.gears(null, period).catch(() => null);
    if (gears?.period === period) {
      for (const r of gears.rows) {
        if (out.has(r.parentAsin) || !r.suggestedRole || !r.gear) continue;
        const red = [r.alarms.illusion.lv === 'r' ? '利润幻觉红灯' : ''].filter(Boolean);
        out.set(r.parentAsin, { role: r.suggestedRole, rule: `老品档位「${r.gear}」：${r.why[0]}${red.length ? `（警报：${red.join('、')}）` : ''}`, source: 'gear' });
      }
    }
    return out;
  }

  /** 系统视角的待签字阶段门（待办统计用）。 */
  async openGates() {
    return this.dueGates(SYSTEM);
  }
}
