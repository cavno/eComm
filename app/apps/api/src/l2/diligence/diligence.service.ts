import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { AuditService } from '../../platform/audit/audit.service';
import { ConfigRegistry } from '../../platform/config/config.registry';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser, hasPermission } from '../../platform/identity/permissions';
import { MdmService } from '../../platform/mdm/mdm.service';
import { OrgService } from '../../platform/org/org.service';
import { PARENT_SQL } from '../ads/ads.service';
import { DEFAULT_SETTLEMENT_SETTINGS, fxRate, SETTLEMENT_SETTINGS, SettlementSettings } from '../finance/settlement.logic';
import { LaunchParams } from '../lifecycle/lifecycle.logic';
import { LifecycleService } from '../lifecycle/lifecycle.service';
import {
  AbaRow,
  DEFAULT_SCORECARD,
  DILIGENCE_SCORECARD,
  DiligenceInputs,
  normalizeInputs,
  RESTRICTIVE_POSTURE,
  score,
  ScorecardParams,
  ScoreResult,
  SUGGESTED_DECISION,
  validateScorecard,
  VERDICT_NAMES,
  VerdictCode,
} from './diligence.logic';

const TZ = 'Asia/Shanghai';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** 战略意图 / 资源额度的配置类型（属于 l3.strategy，这里只读配置，不依赖 L3 模块） */
const STRATEGY_INTENT = 'strategy_intent';
const RESOURCE_QUOTA = 'resource_quota';
const SITE_CURRENCY: Record<string, string> = { US: 'USD', CA: 'CAD', MX: 'MXN', UK: 'GBP', DE: 'EUR', FR: 'EUR', IT: 'EUR', ES: 'EUR', NL: 'EUR', JP: 'JPY', AU: 'AUD' };
export const STATUS_NAMES: Record<string, string> = {
  draft: '草稿', submitted: '待评审', approved: '已立项', rejected: '已驳回', deferred: '已推迟', launched: '已发射', abandoned: '已放弃',
};
export const DECISION_NAMES: Record<string, string> = { approve: '批准立项', reject: '驳回', defer: '推迟到下一季' };
const quarterOf = (day: string) => `${day.slice(0, 4)}-Q${Math.ceil(Number(day.slice(5, 7)) / 3)}`;
const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

interface Row {
  id: number;
  code: string;
  name: string;
  category: string;
  marketplace: string;
  currency: string;
  buUnit: string;
  buName: string | null;
  ownerId: string;
  ownerEmpNo: string;
  ownerName: string;
  status: string;
  inputs: DiligenceInputs;
  snapshot: Snapshot | null;
  total: number | null;
  verdict: VerdictCode | null;
  submittedBy: string | null;
  submittedAt: string | null;
  decision: string | null;
  overridden: boolean;
  decisionNote: string | null;
  decidedBy: string | null;
  decidedName: string | null;
  decidedAt: string | null;
  slotQuarter: string | null;
  launchId: number | null;
  parentAsin: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

interface Snapshot {
  on: string;
  inputs: DiligenceInputs;
  aba: AbaRow[];
  result: ScoreResult;
  scorecard: string;
  fx: number | null;
  posture: string | null;
}

const SELECT = `SELECT d.id::int, d.code, d.name, d.category, d.marketplace, d.currency, d.bu_unit AS "buUnit",
    (SELECT u.name FROM platform_org.org_units u JOIN platform_org.org_versions v ON v.code = u.version_code AND v.status = 'active' WHERE u.code = d.bu_unit) AS "buName",
    d.owner_id AS "ownerId", e.emp_no AS "ownerEmpNo", e.name AS "ownerName", d.status, d.inputs, d.snapshot, d.total, d.verdict,
    d.submitted_by AS "submittedBy", d.submitted_at AS "submittedAt", d.decision, d.overridden, d.decision_note AS "decisionNote",
    d.decided_by AS "decidedBy", d.decided_name AS "decidedName", d.decided_at AS "decidedAt", d.slot_quarter AS "slotQuarter",
    d.launch_id::int AS "launchId", d.parent_asin AS "parentAsin", d.created_by AS "createdBy", d.created_at AS "createdAt", d.updated_at AS "updatedAt"
  FROM l2_diligence.dossiers d JOIN platform_org.employees e ON e.id = d.owner_id`;

/**
 * D1 市场尽调与立项（PRD v1.0 §12.1“尽调档案对象 + 评分卡规则 + 立项审批流；判决书落库；判决参数自动流转到新品 L0”）。
 *
 * 与原「市场尽调记分卡台」相比：
 *   - 记分卡阈值、权重、否决线进配置治理（diligence_scorecard），关键参数登记为假设（HYP-DD-*）；
 *   - 结构维的 ABA 前三点击份额按核心词从导入中心的「ABA 热门搜索词」自动取最近一期，并标出我方 Listing 已占位的词；
 *   - 经济维可按同品类（或指定父 ASIN）近 3 个月的结算口径销售明细与广告日报带出售价、佣金率、FBA 费、采购 / 头程单价、CPC、CVR；
 *   - 立项评审：提交冻结快照，数据范围覆盖目标事业部的运营经理 / 总监评审（本人不能评审），对照战略意图品类姿态与事业部季度开发名额；
 *     系统判决“放弃”、开发名额用完或品类姿态为收缩 / 退出时，只有总监（config_approver）可以特批，且须写理由；
 *   - 立项后一键生成新品发射项目（售价、贡献毛利、CPC 区间按汇率折人民币，先验 CVR、入场评论目标 P25、结构性优势、差异化主张直接带入）；
 *   - 发射后回看“尽调假设 vs 实际”（CPC、广告 CVR、评论进度、G2 结论），作为 HYP-DD-* 的检验样本。
 */
@Injectable()
export class DiligenceService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly configTypes: ConfigRegistry,
    private readonly config: ConfigService,
    private readonly mdm: MdmService,
    private readonly org: OrgService,
    private readonly lifecycle: LifecycleService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.configTypes.register({
      code: DILIGENCE_SCORECARD,
      name: '市场尽调记分卡',
      module: 'l2.diligence',
      description: '五维权重（需求 / 结构 / 经济 / 差异化 / 时机）、判决线（进入 / 观察带 / 补偿）、各维分档阈值与硬否决线（规模比、深度收缩、流量与评论双锁、CAC 红线 / 死线、档期冗余）',
      validate: validateScorecard,
      lockByPeriod: false,
    });
  }

  async today() {
    return (await this.db.query<{ d: string }>(`SELECT (now() AT TIME ZONE '${TZ}')::date::text AS d`))[0].d;
  }

  async scorecard(on: string): Promise<{ params: ScorecardParams; source: string }> {
    const [v] = await this.config.resolveAll<ScorecardParams>(DILIGENCE_SCORECARD, on);
    if (v) return { params: v.params, source: `${v.schemeCode} v${v.versionNo}` };
    return { params: DEFAULT_SCORECARD, source: '内置默认' };
  }

  /** 1 单位尽调币种 = ? 元（结算对账参数的汇率；记账币种为 1，缺汇率返回 null） */
  async fx(currency: string, on: string): Promise<number | null> {
    const [v] = await this.config.resolveAll<SettlementSettings>(SETTLEMENT_SETTINGS, on);
    return fxRate(v?.params ?? DEFAULT_SETTLEMENT_SETTINGS, currency, on.slice(0, 7));
  }

  async posture(category: string, on: string): Promise<string | null> {
    const [v] = await this.config.resolveAll<{ postures?: Record<string, string> }>(STRATEGY_INTENT, on);
    return v?.params.postures?.[category] ?? null;
  }

  /** 事业部某季度的开发名额：额度取季度首日生效的资源额度，占用 = 该季度批准立项的档案数（含已发射）。 */
  async slots(bu: string, quarter: string, excludeId: number | null = null) {
    const first = `${quarter.slice(0, 4)}-${String((Number(quarter.slice(-1)) - 1) * 3 + 1).padStart(2, '0')}-01`;
    const [v] = await this.config.resolveAll<{ dev_slots?: Record<string, number> }>(RESOURCE_QUOTA, first);
    const quota = v?.params.dev_slots?.[bu] ?? null;
    const [u] = await this.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM l2_diligence.dossiers WHERE bu_unit = $1 AND slot_quarter = $2 AND status IN ('approved', 'launched') AND ($3::bigint IS NULL OR id <> $3)`,
      [bu, quarter, excludeId],
    );
    return { quarter, quota, used: u.n, left: quota == null ? null : quota - u.n, source: v ? `${v.schemeCode} v${v.versionNo}` : null };
  }

  /** 核心词的 ABA 最近一期（截至 on）：前三点击 / 转化份额合计，前三点击 ASIN 中的我方 Listing。 */
  async abaFor(terms: string[], marketplace: string, on: string): Promise<AbaRow[]> {
    if (!terms.length) return [];
    const rows = await this.db.query<{ term: string; sfr: string; cs: string; vs: string; reportDate: string; asins: string[] }>(
      `SELECT DISTINCT ON (search_term) search_term AS term, sfr, (cs1 + cs2 + cs3) AS cs, (vs1 + vs2 + vs3) AS vs, report_date::text AS "reportDate",
              ARRAY[asin1, asin2, asin3] AS asins
         FROM l2_keywords.aba_terms
        WHERE active AND search_term = ANY($1) AND marketplace = $2 AND report_date <= $3::date
        ORDER BY search_term, report_date DESC, CASE range_type WHEN 'MONTH' THEN 0 WHEN 'QUARTER' THEN 1 ELSE 2 END`,
      [terms, marketplace, on],
    );
    const allAsins = [...new Set(rows.flatMap((r) => r.asins.filter(Boolean)))];
    const ours = allAsins.length
      ? new Set((await this.db.query<{ asin: string }>(`SELECT DISTINCT asin FROM platform_mdm.listings WHERE asin = ANY($1)`, [allAsins])).map((r) => r.asin))
      : new Set<string>();
    const map = new Map(rows.map((r) => [r.term, r]));
    return terms
      .filter((t) => map.has(t))
      .map((t) => {
        const r = map.get(t)!;
        const asins = r.asins.filter(Boolean);
        return { term: t, sfr: Number(r.sfr), cs: r4(Number(r.cs)), vs: r4(Number(r.vs)), source: 'aba' as const, reportDate: r.reportDate, asins, ours: asins.filter((a) => ours.has(a)) };
      });
  }

  /** 评分：ABA 导入数据优先，同一个词手工行不重复计。 */
  async evaluate(inputs: DiligenceInputs, marketplace: string, on: string) {
    const imported = await this.abaFor(inputs.seedTerms, marketplace, on);
    const have = new Set(imported.map((r) => r.term));
    const aba = [...imported, ...inputs.abaManual.filter((r) => !have.has(r.term))].sort((a, b) => a.sfr - b.sfr);
    const sc = await this.scorecard(on);
    return { aba, missingTerms: inputs.seedTerms.filter((t) => !have.has(t)), result: score(inputs, aba, sc.params), scorecard: sc.source };
  }

  /** 试算（不保存）：新建前或修改中的档案即时出判决。 */
  async preview(body: { inputs?: unknown; marketplace?: string; category?: string }) {
    const on = await this.today();
    const inputs = normalizeInputs(body.inputs);
    const site = (body.marketplace ?? 'US').toUpperCase();
    return { ...(await this.evaluate(inputs, site, on)), posture: body.category ? await this.posture(body.category, on) : null };
  }

  // ───────── 参照：同品类在售产品 ─────────
  /**
   * 同品类（或指定父 ASIN）近 3 个结算月的单件经济与广告效率，按汇率折成尽调币种，供经济维一键带入。
   * 只返回汇总；指定父 ASIN 时需在数据范围内。
   */
  async reference(user: AuthUser, q: { category?: string; parent?: string; marketplace?: string }) {
    const on = await this.today();
    const site = (q.marketplace ?? 'US').toUpperCase();
    const currency = SITE_CURRENCY[site] ?? 'USD';
    const parent = (q.parent ?? '').trim().toUpperCase() || null;
    const category = (q.category ?? '').trim() || null;
    if (!parent && !category) throw new BadRequestException('请指定品类或父 ASIN');
    if (parent) {
      const visible = await this.mdm.parentsInScope(user);
      if (visible && !visible.has(parent)) throw new ForbiddenException('该父 ASIN 不在你的数据范围内');
    }
    const parents = (await this.mdm.parentList()).filter((p) => (parent ? p.asin === parent : p.category === category)).map((p) => p.asin);
    if (!parents.length) return { found: false as const, reason: parent ? '父 ASIN 不在主数据中' : `主数据里没有品类“${category}”的父 ASIN` };
    const periods = (
      await this.db.query<{ period: string }>(
        `SELECT DISTINCT period FROM l2_sales.sales_rows WHERE active AND scope = '' AND parent_asin = ANY($1) ORDER BY period DESC LIMIT 3`,
        [parents],
      )
    ).map((r) => r.period);
    if (!periods.length) return { found: false as const, reason: '这些父 ASIN 还没有结算口径销售明细' };
    const [s] = await this.db.query<Record<string, string>>(
      `SELECT count(DISTINCT parent_asin)::int AS parents, sum(units) AS units, sum(sales) AS sales, sum(abs(platform_fee)) AS comm, sum(abs(fba_fulfillment_fee)) AS fba,
              sum(abs(purchase_cost)) AS cogs, sum(abs(firstleg_cost)) AS freight,
              sum(abs(monthly_storage) + abs(longterm_storage) + abs(other_order_fee) + abs(inbound_placement_fee)) AS other,
              sum(abs(ad_spend)) AS ad, sum(gross_profit) AS gross
         FROM l2_sales.sales_rows WHERE active AND scope = '' AND parent_asin = ANY($1) AND period = ANY($2)`,
      [parents, periods],
    );
    const [a] = await this.db.query<{ clicks: string; spend: string; orders: string; from: string; to: string }>(
      `WITH a AS (SELECT a.day, a.clicks, a.spend, a.ad_orders, ${PARENT_SQL} AS parent FROM l2_ads.ad_daily a WHERE a.active),
            p AS (SELECT * FROM a WHERE parent = ANY($1))
       SELECT sum(clicks) AS clicks, sum(spend) AS spend, sum(ad_orders) AS orders, min(day)::text AS from, max(day)::text AS to
         FROM p WHERE day > (SELECT max(day) FROM p) - 90`,
      [parents],
    );
    const rate = await this.fx(currency, `${periods[0]}-01`);
    const units = Number(s.units);
    const sales = Number(s.sales);
    const per = (v: string) => (units > 0 ? Number(v) / units : null);
    const toCur = (v: number | null) => (v == null || !rate ? null : r2(v / rate));
    const clicks = Number(a?.clicks ?? 0);
    const cny = {
      price: per(String(sales)), fba: per(s.fba), cogs: per(s.cogs), freight: per(s.freight), other: per(s.other),
      cpc: clicks > 0 ? Number(a.spend) / clicks : null,
    };
    return {
      found: true as const,
      basis: parent ? `父 ASIN ${parent}` : `品类“${category}”${s.parents} 个父 ASIN`,
      periods: [...periods].reverse(),
      adWindow: clicks > 0 ? `${a.from} ~ ${a.to}` : null,
      currency,
      fx: rate,
      units,
      cny: Object.fromEntries(Object.entries(cny).map(([k, v]) => [k, v == null ? null : r2(v)])),
      econ: {
        price: toCur(cny.price), cogs: toCur(cny.cogs), freight: toCur(cny.freight), fba: toCur(cny.fba), other: toCur(cny.other),
        commPct: sales > 0 ? r4(Number(s.comm) / sales) : null,
        cpc: toCur(cny.cpc),
        cvr: clicks > 0 ? r4(Number(a.orders) / clicks) : null,
      },
      grossMargin: sales > 0 ? r4(Number(s.gross) / sales) : null,
      adRatio: sales > 0 ? r4(Number(s.ad) / sales) : null,
    };
  }

  // ───────── 可见性与权限 ─────────
  private async scope(user: AuthUser) {
    return this.mdm.scopeFor(user);
  }
  private async me(user: AuthUser) {
    return this.org.contextForUser(user.id);
  }
  private async canSee(user: AuthUser, d: Row) {
    const sc = await this.scope(user);
    if (sc.all || sc.units.includes(d.buUnit)) return true;
    const me = await this.me(user);
    return !!me && me.employeeId === d.ownerId;
  }
  private async load(id: number): Promise<Row> {
    const [d] = await this.db.query<Row>(`${SELECT} WHERE d.id = $1`, [id]);
    if (!d) throw new NotFoundException('尽调档案不存在');
    return d;
  }
  private async visible(user: AuthUser, id: number) {
    const d = await this.load(id);
    if (!(await this.canSee(user, d))) throw new ForbiddenException('该尽调档案不在你的数据范围内');
    return d;
  }
  private async isMine(user: AuthUser, d: Row) {
    const me = await this.me(user);
    return d.createdBy === user.username || (!!me && me.employeeId === d.ownerId);
  }

  /** 评审资格：有评审权限、数据范围覆盖目标事业部、不是本人提交 / 负责的档案。返回阻止原因或 null。 */
  async decideBlock(user: AuthUser, d: Row): Promise<string | null> {
    if (!hasPermission(user.permissions, 'l2.diligence.decide')) return '没有立项评审权限';
    if (await this.isMine(user, d)) return '不能评审本人负责或提交的档案';
    if (d.submittedBy === user.username) return '不能评审本人提交的档案';
    const sc = await this.scope(user);
    if (!sc.all && !sc.units.includes(d.buUnit)) return '数据范围未覆盖目标事业部';
    return null;
  }

  // ───────── 列表与详情 ─────────
  async options(user: AuthUser) {
    const on = await this.today();
    const units = await this.db.query<{ code: string; name: string }>(
      `SELECT DISTINCT p.bu_unit AS code, coalesce(u.name, p.bu_unit) AS name
         FROM platform_mdm.parent_asins p
         LEFT JOIN platform_org.org_units u ON u.code = p.bu_unit AND u.version_code = (SELECT code FROM platform_org.org_versions WHERE status = 'active')
        WHERE p.bu_unit IS NOT NULL ORDER BY 1`,
    );
    const cats = (await this.db.query<{ c: string }>(`SELECT DISTINCT category AS c FROM platform_mdm.parent_asins WHERE category IS NOT NULL ORDER BY 1`)).map((r) => r.c);
    const [intent] = await this.config.resolveAll<{ postures?: Record<string, string> }>(STRATEGY_INTENT, on);
    const postures = intent?.params.postures ?? {};
    const me = await this.me(user);
    const quarter = quarterOf(on);
    return {
      today: on,
      quarter,
      me: me ? { empNo: me.empNo, name: me.name } : null,
      canManage: hasPermission(user.permissions, 'l2.diligence.manage'),
      canDecide: hasPermission(user.permissions, 'l2.diligence.decide'),
      units,
      categories: [...new Set([...cats, ...Object.keys(postures)])],
      postures,
      slots: await Promise.all(units.map(async (u) => ({ unit: u.code, name: u.name, ...(await this.slots(u.code, quarter)) }))),
      scorecard: (await this.scorecard(on)).source,
      statuses: STATUS_NAMES,
      sites: Object.keys(SITE_CURRENCY),
    };
  }

  private summary(d: Row, live?: { result: ScoreResult }) {
    const res = d.snapshot?.result ?? live?.result ?? null;
    return {
      id: d.id, code: d.code, name: d.name, category: d.category, marketplace: d.marketplace, currency: d.currency, buUnit: d.buUnit, buName: d.buName ?? d.buUnit,
      ownerEmpNo: d.ownerEmpNo, ownerName: d.ownerName, status: d.status, statusName: STATUS_NAMES[d.status],
      total: res?.total ?? null, verdict: res?.verdict ?? null, verdictName: res ? VERDICT_NAMES[res.verdict] : null, vetoes: res?.vetoes ?? [], scores: res?.scores ?? null,
      cacRatio: res?.dims.econ.ratio ?? null, revP25: res?.dims.struct.revP25 ?? null, cm: res?.dims.econ.cm ?? null,
      frozen: !!d.snapshot, decision: d.decision, decisionName: d.decision ? DECISION_NAMES[d.decision] : null, overridden: d.overridden,
      decidedName: d.decidedName, decidedAt: d.decidedAt, slotQuarter: d.slotQuarter, launchId: d.launchId, parentAsin: d.parentAsin, updatedAt: d.updatedAt,
    };
  }

  async list(user: AuthUser, q: { status?: string; category?: string; bu?: string } = {}) {
    const rows = await this.db.query<Row>(
      `${SELECT} WHERE ($1::text IS NULL OR d.status = $1) AND ($2::text IS NULL OR d.category = $2) AND ($3::text IS NULL OR d.bu_unit = $3) ORDER BY d.updated_at DESC`,
      [q.status || null, q.category || null, q.bu || null],
    );
    const sc = await this.scope(user);
    const me = await this.me(user);
    const seen = rows.filter((d) => sc.all || sc.units.includes(d.buUnit) || (!!me && me.employeeId === d.ownerId));
    const on = await this.today();
    const out = [];
    for (const d of seen) out.push(this.summary(d, d.snapshot ? undefined : await this.evaluate(d.inputs, d.marketplace, on)));
    return out;
  }

  /** 发射后回看：尽调假设 vs 发射项目实际（CPC、广告 CVR、会话 CVR、评论进度、G2 / G3 结论）。 */
  private async outcome(user: AuthUser, d: Row) {
    if (!d.launchId || !d.snapshot) return null;
    let l: Awaited<ReturnType<LifecycleService['launch']>>;
    try {
      l = await this.lifecycle.launch(user, d.launchId);
    } catch {
      return { launchId: d.launchId, visible: false as const };
    }
    const fx = d.snapshot.fx;
    const wk = l.weeks.filter((w) => w.imported);
    const sum = (f: (w: (typeof wk)[number]) => number) => wk.reduce((t, w) => t + f(w), 0);
    const clicks = sum((w) => w.adClicks);
    const sessions = sum((w) => w.sessions);
    const last = wk[wk.length - 1];
    const e = d.snapshot.inputs.econ;
    const res = d.snapshot.result;
    const g = (gate: string) => l.gates.find((x) => x.gate === gate)?.decision ?? null;
    const items = [
      { key: 'cpc', name: 'CPC（元）', assumed: fx ? r2(((e.cpcLo + e.cpcHi) / 2) * fx) : null, actual: clicks > 0 ? r2(sum((w) => w.adSpend) / clicks) : null, better: 'lower' },
      { key: 'ad_cvr', name: '广告 CVR', assumed: e.cvr, actual: clicks > 0 ? r4(sum((w) => w.adOrders) / clicks) : null, better: 'higher' },
      { key: 'cvr', name: '会话 CVR', assumed: e.cvr, actual: sessions > 0 ? r4(sum((w) => w.units) / sessions) : null, better: 'higher' },
      { key: 'reviews', name: `累计评论（目标 P25 = ${res.dims.struct.revP25 != null ? Math.round(res.dims.struct.revP25) : '—'}）`, assumed: res.dims.struct.revP25 != null ? Math.round(res.dims.struct.revP25) : null, actual: last ? last.reviews : null, better: 'higher' },
    ];
    return {
      launchId: d.launchId, visible: true as const, name: l.name, status: l.status, week: l.week, phase: l.phase,
      items: items.map((x) => ({ ...x, gap: x.assumed != null && x.actual != null && x.assumed !== 0 ? r4(x.actual / x.assumed - 1) : null })),
      g2: g('G2') ? { outcome: g('G2')!.outcome, at: g('G2')!.decidedAt } : null,
      g3: g('G3') ? { outcome: g('G3')!.outcome, at: g('G3')!.decidedAt } : null,
    };
  }

  async detail(user: AuthUser, id: number) {
    const d = await this.visible(user, id);
    const on = await this.today();
    const live = d.snapshot ? null : await this.evaluate(d.inputs, d.marketplace, on);
    const view = d.snapshot ? { aba: d.snapshot.aba, result: d.snapshot.result, scorecard: d.snapshot.scorecard, missingTerms: [] as string[] } : live!;
    const posture = d.snapshot ? d.snapshot.posture : await this.posture(d.category, on);
    const fx = d.snapshot ? d.snapshot.fx : await this.fx(d.currency, on);
    const quarter = d.slotQuarter ?? quarterOf(on);
    const slots = await this.slots(d.buUnit, quarter);
    const mine = await this.isMine(user, d);
    const manage = hasPermission(user.permissions, 'l2.diligence.manage');
    const block = d.status === 'submitted' ? await this.decideBlock(user, d) : '不在待评审状态';
    const res = view.result;
    const suggested = SUGGESTED_DECISION[res.verdict];
    const needsDirector = [
      res.verdict === 'off' ? `系统判决“放弃”${res.vetoes.length ? `（硬否决：${res.vetoes.map((k) => ({ demand: '需求', struct: '结构', econ: '经济', diff: '差异化', timing: '时机' })[k]).join('、')}）` : ''}` : null,
      slots.quota != null && slots.left != null && slots.left <= 0 ? `${d.buName ?? d.buUnit} ${quarter} 开发名额已用完（${slots.used} / ${slots.quota}）` : null,
      posture && RESTRICTIVE_POSTURE.test(posture) ? `战略意图中“${d.category}”的品类姿态为“${posture}”` : null,
    ].filter(Boolean) as string[];
    return {
      ...this.summary(d, live ?? undefined),
      inputs: d.snapshot ? d.snapshot.inputs : d.inputs,
      aba: view.aba,
      missingTerms: view.missingTerms,
      result: res,
      scorecard: view.scorecard,
      frozenOn: d.snapshot?.on ?? null,
      posture,
      postureRestrictive: !!posture && RESTRICTIVE_POSTURE.test(posture),
      fx,
      slots,
      suggestedDecision: suggested,
      suggestedDecisionName: DECISION_NAMES[suggested],
      needsDirector,
      submittedBy: d.submittedBy,
      submittedAt: d.submittedAt,
      decisionNote: d.decisionNote,
      createdBy: d.createdBy,
      createdAt: d.createdAt,
      outcome: await this.outcome(user, d),
      can: {
        edit: manage && mine && ['draft', 'rejected', 'deferred'].includes(d.status),
        submit: manage && mine && d.status === 'draft',
        reopen: manage && mine && ['rejected', 'deferred'].includes(d.status),
        abandon: manage && mine && ['draft', 'rejected', 'deferred', 'approved'].includes(d.status),
        decide: d.status === 'submitted' && !block,
        decideBlock: d.status === 'submitted' ? block : null,
        launch: d.status === 'approved' && hasPermission(user.permissions, 'l2.lifecycle.manage') && (mine || (await this.decideBlock(user, d)) !== '数据范围未覆盖目标事业部'),
      },
    };
  }

  // ───────── 新建 / 修改 / 流转 ─────────
  private async validateHead(b: { name?: string; category?: string; buUnit?: string; marketplace?: string }) {
    const name = (b.name ?? '').trim();
    if (!name) throw new BadRequestException('请填写利基名称');
    const category = (b.category ?? '').trim();
    if (!category) throw new BadRequestException('请选择品类');
    const bu = (b.buUnit ?? '').trim();
    const units = (await this.db.query<{ code: string }>(`SELECT DISTINCT bu_unit AS code FROM platform_mdm.parent_asins WHERE bu_unit IS NOT NULL`)).map((r) => r.code);
    if (!units.includes(bu)) throw new BadRequestException(`目标事业部应为：${units.join('、')}`);
    const site = (b.marketplace ?? 'US').trim().toUpperCase();
    if (!SITE_CURRENCY[site]) throw new BadRequestException(`站点应为：${Object.keys(SITE_CURRENCY).join(' / ')}`);
    return { name, category, bu, site, currency: SITE_CURRENCY[site] };
  }

  async create(user: AuthUser, b: { name?: string; category?: string; buUnit?: string; marketplace?: string; ownerEmpNo?: string; inputs?: unknown }) {
    const h = await this.validateHead(b);
    const me = await this.me(user);
    let ownerId = me?.employeeId ?? null;
    if (b.ownerEmpNo && b.ownerEmpNo !== me?.empNo) {
      const [e] = await this.db.query<{ id: string }>(`SELECT id FROM platform_org.employees WHERE emp_no = $1 AND status = 'active'`, [b.ownerEmpNo]);
      if (!e) throw new BadRequestException(`负责人 ${b.ownerEmpNo} 不存在或已离职`);
      ownerId = e.id;
    }
    if (!ownerId) throw new BadRequestException('当前账号未关联员工，请指定负责人工号');
    const inputs = normalizeInputs(b.inputs);
    const year = (await this.today()).slice(0, 4);
    const [{ n }] = await this.db.query<{ n: number }>(`SELECT count(*)::int + 1 AS n FROM l2_diligence.dossiers WHERE code LIKE $1`, [`DD-${year}-%`]);
    const code = `DD-${year}-${String(n).padStart(3, '0')}`;
    const [r] = await this.db.query<{ id: number }>(
      `INSERT INTO l2_diligence.dossiers(code, name, category, marketplace, currency, bu_unit, owner_id, inputs, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id::int`,
      [code, h.name, h.category, h.site, h.currency, h.bu, ownerId, JSON.stringify(inputs), user.username],
    );
    await this.audit.record({ action: 'diligence.created', actorId: user.id, actorName: user.username, objectType: 'diligence', objectId: String(r.id), detail: { code, name: h.name } });
    return this.detail(user, r.id);
  }

  async update(user: AuthUser, id: number, b: { name?: string; category?: string; buUnit?: string; marketplace?: string; inputs?: unknown }) {
    const d = await this.visible(user, id);
    if (!(await this.isMine(user, d))) throw new ForbiddenException('只有创建人或负责人可以修改');
    if (!['draft', 'rejected', 'deferred'].includes(d.status)) throw new BadRequestException(`档案${STATUS_NAMES[d.status]}，不能修改`);
    const h = await this.validateHead({ name: b.name ?? d.name, category: b.category ?? d.category, buUnit: b.buUnit ?? d.buUnit, marketplace: b.marketplace ?? d.marketplace });
    const inputs = b.inputs === undefined ? d.inputs : normalizeInputs(b.inputs);
    // 驳回 / 推迟后修改即回到草稿（旧快照作废，重新提交评审）
    await this.db.query(
      `UPDATE l2_diligence.dossiers SET name = $2, category = $3, bu_unit = $4, marketplace = $5, currency = $6, inputs = $7, status = 'draft', snapshot = NULL, total = NULL, verdict = NULL, updated_at = now() WHERE id = $1`,
      [id, h.name, h.category, h.bu, h.site, h.currency, JSON.stringify(inputs)],
    );
    return this.detail(user, id);
  }

  async reopen(user: AuthUser, id: number) {
    const d = await this.visible(user, id);
    if (!(await this.isMine(user, d))) throw new ForbiddenException('只有创建人或负责人可以重新打开');
    if (!['rejected', 'deferred'].includes(d.status)) throw new BadRequestException('只有已驳回或已推迟的档案可以重新打开');
    await this.db.query(`UPDATE l2_diligence.dossiers SET status = 'draft', snapshot = NULL, total = NULL, verdict = NULL, updated_at = now() WHERE id = $1`, [id]);
    return this.detail(user, id);
  }

  /** 提交立项评审：按当天的记分卡版本、ABA 数据、汇率与品类姿态冻结快照。 */
  async submit(user: AuthUser, id: number) {
    const d = await this.visible(user, id);
    if (!(await this.isMine(user, d))) throw new ForbiddenException('只有创建人或负责人可以提交');
    if (d.status !== 'draft') throw new BadRequestException(`档案${STATUS_NAMES[d.status]}，不能提交`);
    const I = d.inputs;
    const miss: string[] = [];
    if (!(I.demand.sales360 > 0)) miss.push('利基 360 天销量');
    if (!(I.demand.targetMonthly > 0)) miss.push('目标月销');
    if (!(I.econ.price > 0)) miss.push('计划售价');
    if (!(I.econ.cpcLo > 0 && I.econ.cpcHi > 0)) miss.push('建议竞价区间');
    if (!I.census.length) miss.push('首页普查（至少一个核心词）');
    if (miss.length) throw new BadRequestException(`提交前请补齐：${miss.join('、')}`);
    const on = await this.today();
    const ev = await this.evaluate(I, d.marketplace, on);
    const snap: Snapshot = { on, inputs: I, aba: ev.aba, result: ev.result, scorecard: ev.scorecard, fx: await this.fx(d.currency, on), posture: await this.posture(d.category, on) };
    await this.db.query(
      `UPDATE l2_diligence.dossiers SET status = 'submitted', snapshot = $2, total = $3, verdict = $4, submitted_by = $5, submitted_at = now(),
              decision = NULL, overridden = false, decision_note = NULL, decided_by = NULL, decided_name = NULL, decided_at = NULL, updated_at = now() WHERE id = $1`,
      [id, JSON.stringify(snap), ev.result.total, ev.result.verdict, user.username],
    );
    await this.audit.record({ action: 'diligence.submitted', actorId: user.id, actorName: user.username, objectType: 'diligence', objectId: String(id), detail: { total: ev.result.total, verdict: ev.result.verdict, scorecard: ev.scorecard } });
    return this.detail(user, id);
  }

  /**
   * 立项评审：结论与系统建议不同即为改判，须写理由；批准“放弃”判决、超出季度开发名额、品类姿态为收缩 / 退出时只有总监（config_approver）可以特批。
   * 批准即占用决定当天所在季度的开发名额。
   */
  async decide(user: AuthUser, id: number, b: { decision?: string; note?: string }) {
    const d = await this.visible(user, id);
    if (d.status !== 'submitted' || !d.snapshot) throw new BadRequestException('档案不在待评审状态');
    const block = await this.decideBlock(user, d);
    if (block) throw new ForbiddenException(block);
    const decision = b.decision as 'approve' | 'reject' | 'defer';
    if (!DECISION_NAMES[decision]) throw new BadRequestException('结论应为 approve（批准立项）/ reject（驳回）/ defer（推迟到下一季）');
    const note = (b.note ?? '').trim();
    const res = d.snapshot.result;
    const overridden = decision !== SUGGESTED_DECISION[res.verdict];
    if (overridden && !note) throw new BadRequestException(`系统建议“${DECISION_NAMES[SUGGESTED_DECISION[res.verdict]]}”，改判须写理由`);
    if (decision !== 'approve' && !note) throw new BadRequestException('驳回或推迟须写理由');
    const on = await this.today();
    const quarter = quarterOf(on);
    if (decision === 'approve') {
      const director = user.roles.includes('config_approver');
      const slots = await this.slots(d.buUnit, quarter);
      const reasons = [
        res.verdict === 'off' ? '系统判决为放弃' : null,
        slots.left != null && slots.left <= 0 ? `${quarter} 开发名额已用完（${slots.used} / ${slots.quota}）` : null,
        d.snapshot.posture && RESTRICTIVE_POSTURE.test(d.snapshot.posture) ? `品类姿态为“${d.snapshot.posture}”` : null,
      ].filter(Boolean) as string[];
      if (reasons.length && !director) throw new ForbiddenException(`${reasons.join('；')}，需总监特批`);
      if (reasons.length && !note) throw new BadRequestException(`${reasons.join('；')}，特批须写理由`);
    }
    const status = decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'deferred';
    const me = await this.me(user);
    await this.db.query(
      `UPDATE l2_diligence.dossiers SET status = $2, decision = $3, overridden = $4, decision_note = $5, decided_by = $6, decided_name = $7, decided_at = now(),
              slot_quarter = $8, updated_at = now() WHERE id = $1`,
      [id, status, decision, overridden, note || null, user.username, me?.name ?? user.displayName ?? user.username, decision === 'approve' ? quarter : null],
    );
    await this.audit.record({
      action: 'diligence.decided', actorId: user.id, actorName: user.username, objectType: 'diligence', objectId: String(id),
      detail: { decision, overridden, system: res.verdict, total: res.total, note: note || null, quarter: decision === 'approve' ? quarter : null },
    });
    return this.detail(user, id);
  }

  async abandon(user: AuthUser, id: number, b: { reason?: string }) {
    const d = await this.visible(user, id);
    if (!(await this.isMine(user, d))) throw new ForbiddenException('只有创建人或负责人可以放弃');
    if (!['draft', 'rejected', 'deferred', 'approved'].includes(d.status)) throw new BadRequestException(`档案${STATUS_NAMES[d.status]}，不能放弃`);
    const reason = (b.reason ?? '').trim();
    if (!reason) throw new BadRequestException('请填写放弃原因');
    // 已立项后放弃：释放开发名额
    await this.db.query(`UPDATE l2_diligence.dossiers SET status = 'abandoned', slot_quarter = NULL, decision_note = coalesce(decision_note || '；', '') || $2, updated_at = now() WHERE id = $1`, [id, `放弃：${reason}`]);
    await this.audit.record({ action: 'diligence.abandoned', actorId: user.id, actorName: user.username, objectType: 'diligence', objectId: String(id), detail: { reason, from: d.status } });
    return this.detail(user, id);
  }

  /** 判决书 → 发射项目参数（金额按提交时的汇率折人民币；评论账、信息账、排名账的发射假设由发起人补充）。 */
  launchParams(d: Row, extra: Partial<LaunchParams>): Partial<LaunchParams> {
    const s = d.snapshot!;
    const fx = s.fx;
    if (!fx) throw new BadRequestException(`缺少 ${d.currency} 汇率：请先在结算对账参数（settlement_settings）里补充`);
    const e = s.inputs.econ;
    const res = s.result;
    const p25 = res.dims.struct.revP25 != null ? Math.round(res.dims.struct.revP25) : extra.p25;
    return {
      nu: 150, vine: 30, review_rate: 0.02, kws: 30, clicks_kw: 30, subsidy: 0, sub_weeks: 6, rank_cap: 0, surgery: false,
      ...extra,
      price: r2(e.price * fx),
      cm: r2(res.dims.econ.cm * fx),
      cpc_lo: r2(e.cpcLo * fx),
      cpc_hi: r2(e.cpcHi * fx),
      prior_cvr: e.cvr,
      p25,
      target_week: extra.target_week ?? s.inputs.timing.rampWeeks,
      struct_adv: e.structAdv,
      claim: s.inputs.diff.claim,
    };
  }

  async launch(user: AuthUser, id: number, b: { parentAsin?: string; startDate?: string; name?: string; params?: Partial<LaunchParams> }) {
    const d = await this.visible(user, id);
    if (d.status !== 'approved' || !d.snapshot) throw new BadRequestException('只有已立项的档案可以生成发射项目');
    if (!hasPermission(user.permissions, 'l2.lifecycle.manage')) throw new ForbiddenException('没有维护新品发射项目的权限');
    if (!b.startDate || !DATE_RE.test(b.startDate)) throw new BadRequestException('发射日期格式应为 YYYY-MM-DD');
    const params = this.launchParams(d, b.params ?? {});
    const l = await this.lifecycle.createLaunch(user, { parentAsin: b.parentAsin, startDate: b.startDate, name: b.name?.trim() || `${d.name} 发射`, params }, d.id);
    await this.db.query(`UPDATE l2_diligence.dossiers SET status = 'launched', launch_id = $2, parent_asin = $3, updated_at = now() WHERE id = $1`, [id, l.id, l.parentAsin]);
    await this.audit.record({ action: 'diligence.launched', actorId: user.id, actorName: user.username, objectType: 'diligence', objectId: String(id), detail: { launchId: l.id, parentAsin: l.parentAsin } });
    return this.detail(user, id);
  }

  // ───────── 待办与导出 ─────────
  async pendingReview() {
    return this.db.query<Row>(`${SELECT} WHERE d.status = 'submitted' ORDER BY d.submitted_at`);
  }
  async approvedNotLaunched() {
    return this.db.query<Row>(`${SELECT} WHERE d.status = 'approved' ORDER BY d.decided_at`);
  }
  async canDecideRow(user: AuthUser, d: Row) {
    return (await this.decideBlock(user, d)) == null;
  }
  async isMineRow(user: AuthUser, d: Row) {
    return this.isMine(user, d);
  }

  /** 横评导出（XLSX）：可见档案的五维分、判决、关键数字。 */
  async exportXlsx(user: AuthUser, q: { status?: string; category?: string; bu?: string }) {
    const rows = await this.list(user, q);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('尽调横评');
    ws.columns = [
      { header: '编码', key: 'code', width: 14 }, { header: '利基', key: 'name', width: 36 }, { header: '品类', key: 'category', width: 10 },
      { header: '事业部', key: 'bu', width: 18 }, { header: '负责人', key: 'owner', width: 10 }, { header: '状态', key: 'status', width: 10 },
      { header: '总分', key: 'total', width: 8 }, { header: '判决', key: 'verdict', width: 12 }, { header: '硬否决', key: 'vetoes', width: 14 },
      { header: '需求', key: 'demand', width: 8 }, { header: '结构', key: 'struct', width: 8 }, { header: '经济', key: 'econ', width: 8 },
      { header: '差异化', key: 'diff', width: 8 }, { header: '时机', key: 'timing', width: 8 },
      { header: 'CAC / 贡献毛利', key: 'cac', width: 14 }, { header: '入场评论目标 P25', key: 'p25', width: 16 }, { header: '评审结论', key: 'decision', width: 14 },
    ];
    const DN = { demand: '需求', struct: '结构', econ: '经济', diff: '差异化', timing: '时机' } as const;
    for (const r of rows) {
      ws.addRow({
        code: r.code, name: r.name, category: r.category, bu: r.buName, owner: r.ownerName, status: r.statusName, total: r.total, verdict: r.verdictName,
        vetoes: r.vetoes.map((k) => DN[k]).join('、'), ...(r.scores ?? {}), cac: r.cacRatio, p25: r.revP25 != null ? Math.round(r.revP25) : null,
        decision: r.decisionName ? `${r.decisionName}${r.overridden ? '（改判）' : ''}` : '',
      });
    }
    ws.getColumn('cac').numFmt = '0%';
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.getRow(1).font = { bold: true };
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    return { fileName: `尽调横评-${await this.today()}.xlsx`, buffer };
  }
}
