import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../platform/audit/audit.service';
import { ConfigRegistry } from '../../platform/config/config.registry';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser, hasPermission } from '../../platform/identity/permissions';
import { round2 } from '../../platform/ingest/normalize';
import { MdmService } from '../../platform/mdm/mdm.service';
import { MetricsRegistry } from '../../platform/metrics/metrics.registry';
import { MetricsService } from '../../platform/metrics/metrics.service';
import { LifecycleService } from '../../l2/lifecycle/lifecycle.service';
import { ForecastService } from '../../l2/forecast/forecast.service';
import { PlanningService } from '../planning/planning.service';
import {
  isRole,
  RESOURCE_QUOTA,
  ResourceQuotaParams,
  Role,
  ROLES,
  STRATEGY_INTENT,
  StrategyIntentParams,
  validateIntent,
  validateQuota,
} from './strategy.config';

const PERIOD_RE = /^\d{4}-\d{2}$/;
const addMonths = (ym: string, n: number) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const monthsBetween = (from: string, to: string) => {
  const [a, b] = [from.split('-').map(Number), to.split('-').map(Number)];
  return (b[0] - a[0]) * 12 + (b[1] - a[1]);
};

interface ParentFacts {
  sales: number;
  gross: number;
  ad: number;
}
interface Suggestion {
  role: Role;
  rule: string;
  /** launch 新品阶段门 · gear 老品档位 · simple 简版回退规则 */
  source?: 'launch' | 'gear' | 'simple';
}
interface ReviewRow {
  id: number;
  period: string;
  status: string;
  level: string;
  levelReason: string | null;
  note: string | null;
  createdBy: string | null;
  decidedBy: string | null;
  decision: string | null;
  linkage: Linkage | null;
}
interface ItemRow {
  id: number;
  parentAsin: string;
  parentName: string;
  buUnit: string | null;
  fromRole: string | null;
  toRole: Role;
  suggestedRole: string | null;
  effectiveFrom: string;
  reason: string;
}
export interface Linkage {
  roles: { parentAsin: string; from: string | null; to: string; effectiveFrom: string }[];
  quotaDraft: { versionId: number; schemeCode: string; effectiveFrom: string; changes: { parentAsin: string; from: number; to: number }[] } | null;
  targetDrafts: { period: string; rows: number; sales: number; gross: number; adSpend: number }[];
  incentiveScope: { schemeCode: string; schemeName: string; period: string; parentAsin: string; change: 'added' | 'removed'; applyRoles: string[] }[];
  notes: string[];
}

/**
 * L3 战略与组合（PRD v2.0 §4.2–4.4）：战略意图与资源额度登记为配置类型；组合角色按月生效；
 * 月度组合评审批准后执行联动：角色生效 → 资源额度草案 → 下期目标草案 → 激励适用范围重新匹配。
 */
@Injectable()
export class StrategyService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly configTypes: ConfigRegistry,
    private readonly config: ConfigService,
    private readonly mdm: MdmService,
    private readonly metrics: MetricsRegistry,
    private readonly metricsService: MetricsService,
    private readonly planning: PlanningService,
    private readonly audit: AuditService,
    private readonly lifecycle: LifecycleService,
    private readonly forecast: ForecastService,
  ) {}

  onModuleInit() {
    this.configTypes.register({
      code: STRATEGY_INTENT,
      name: '战略意图',
      module: 'l3.strategy',
      description: '年度主题（≤3）、财务边界（净利润下限、最大库存资金占用、最大广告占比）、品类姿态、风险边界、战略假设、角色联动系数',
      lockByPeriod: true,
      validate: (p) => validateIntent(p),
    });
    this.configTypes.register({
      code: RESOURCE_QUOTA,
      name: '资源额度',
      module: 'l3.strategy',
      description: '库存资金（事业部 → 父 ASIN）、广告预算（月）、开发名额（季度）；库存资金合计不得超过战略意图的总上限',
      lockByPeriod: true,
      validate: async (p) => validateQuota(p, { parents: await this.mdm.parentList(), intent: (await this.intent())?.params ?? null }),
    });
  }

  // ───────── 读取 ─────────
  /** 某月生效的战略意图（缺省取最新生效版本）。 */
  async intent(period?: string) {
    const on = period ? `${period}-01` : '9999-12-31';
    const [v] = await this.config.resolveAll<StrategyIntentParams>(STRATEGY_INTENT, on);
    return v ?? null;
  }

  async quota(period: string) {
    const [v] = await this.config.resolveAll<ResourceQuotaParams>(RESOURCE_QUOTA, `${period}-01`);
    return v ?? null;
  }

  /** 父 ASIN → 该月生效的组合角色。 */
  async roleMap(period: string): Promise<Map<string, Role>> {
    const rows = await this.db.query<{ asin: string; role: Role }>(
      `SELECT DISTINCT ON (parent_asin) parent_asin AS asin, role FROM l3_strategy.portfolio_roles
        WHERE effective_from <= $1 ORDER BY parent_asin, effective_from DESC`,
      [period],
    );
    return new Map(rows.map((r) => [r.asin, r.role]));
  }

  private async dataPeriods(): Promise<string[]> {
    return ((await this.metrics.facts?.periods()) ?? []).sort();
  }

  private async parentFacts(periods: string[]): Promise<Map<string, ParentFacts>> {
    const out = new Map<string, ParentFacts>();
    if (!periods.length || !this.metrics.facts) return out;
    const cal = await this.metricsService.factCaliber();
    for (const f of await this.metrics.facts.parentMonth(periods, [cal.sales, cal.gross, cal.ad])) {
      out.set(`${f.parentAsin}|${f.period}`, { sales: f.values[cal.sales] ?? 0, gross: f.values[cal.gross] ?? 0, ad: -(f.values[cal.ad] ?? 0) });
    }
    return out;
  }

  /**
   * 建议角色（简版回退规则，仅在生命周期模块对该父 ASIN 没有判定时使用）：上架 < 6 个月 → 发射；当月毛利率 < 0 → 退出；
   * 毛利率 < 5% → 收割；当月销售额较前两月均值增长 ≥ 20% → 增长；毛利率 ≥ 15% → 现金牛；其余 → 防御。
   */
  private suggest(launch: string | undefined, period: string, cur?: ParentFacts, prev: ParentFacts[] = []): Suggestion | null {
    const age = launch ? monthsBetween(launch, period) : null;
    if (age != null && age < 6) return { role: '发射', rule: `上架 ${age} 个月（< 6）` };
    if (!cur || !cur.sales) return null;
    const margin = cur.gross / cur.sales;
    if (margin < 0) return { role: '退出', rule: `毛利率 ${(margin * 100).toFixed(1)}% < 0` };
    if (margin < 0.05) return { role: '收割', rule: `毛利率 ${(margin * 100).toFixed(1)}% < 5%` };
    const base = prev.length ? prev.reduce((t, x) => t + x.sales, 0) / prev.length : 0;
    const growth = base ? cur.sales / base - 1 : 0;
    if (growth >= 0.2) return { role: '增长', rule: `销售额较前 ${prev.length} 月均值 +${(growth * 100).toFixed(0)}%（≥ 20%，未剔除季节）` };
    if (margin >= 0.15) return { role: '现金牛', rule: `毛利率 ${(margin * 100).toFixed(1)}% ≥ 15%，增长 ${(growth * 100).toFixed(0)}%` };
    return { role: '防御', rule: `毛利率 ${(margin * 100).toFixed(1)}%，增长 ${(growth * 100).toFixed(0)}%` };
  }

  /** 组合看板：每个父 ASIN 的现角色、建议角色、关键指标、资源额度与本月消耗。 */
  async portfolio(period?: string) {
    const periods = await this.dataPeriods();
    const p = period ?? periods[periods.length - 1];
    if (!p || !PERIOD_RE.test(p)) throw new BadRequestException('没有可用的期间');
    const window = [addMonths(p, -2), addMonths(p, -1), p].filter((m) => periods.includes(m));
    const facts = await this.parentFacts(window);
    const [parents, launches, roles, quota, intent] = await Promise.all([this.mdm.parentList(), this.mdm.launchMonths(), this.roleMap(p), this.quota(p), this.intent(p)]);
    const history = await this.db.query<{ parentAsin: string; role: string; effectiveFrom: string; reviewId: number | null }>(
      `SELECT parent_asin AS "parentAsin", role, effective_from AS "effectiveFrom", review_id::int AS "reviewId" FROM l3_strategy.portfolio_roles ORDER BY parent_asin, effective_from`,
    );
    const invQuota = new Map<string, number>();
    for (const q of Object.values(quota?.params.inventory ?? {})) for (const [a, v] of Object.entries(q.parents ?? {})) invQuota.set(a, v);
    const life = await this.lifecycle.suggestions(p);
    const fc = await this.forecast.summary();
    const rows = parents.map((par) => {
      const cur = facts.get(`${par.asin}|${p}`);
      const prev = window.filter((m) => m !== p).map((m) => facts.get(`${par.asin}|${m}`)).filter((x): x is ParentFacts => !!x);
      const lc = life.get(par.asin);
      const simple = this.suggest(launches.get(par.asin), p, cur, prev);
      const sug: Suggestion | null = lc && isRole(lc.role) ? { role: lc.role, rule: lc.rule, source: lc.source } : simple && { ...simple, source: 'simple' };
      const budget = quota?.params.ad_budget?.[par.asin] ?? null;
      return {
        parentAsin: par.asin,
        name: par.name,
        category: par.category,
        buUnit: par.buUnit,
        launchMonth: launches.get(par.asin) ?? null,
        role: roles.get(par.asin) ?? null,
        suggested: sug,
        sales: round2(cur?.sales ?? 0),
        gross: round2(cur?.gross ?? 0),
        margin: cur?.sales ? cur.gross / cur.sales : null,
        adSpend: round2(cur?.ad ?? 0),
        adBudget: budget,
        adOver: budget != null && (cur?.ad ?? 0) > budget,
        inventoryQuota: invQuota.get(par.asin) ?? null,
        history: history.filter((h) => h.parentAsin === par.asin),
        /** S&OP：最新预测作业的下月 P50 与补货建议 */
        forecast: fc.get(par.asin) ?? null,
      };
    });
    const units = Object.entries(quota?.params.inventory ?? {}).map(([unit, q]) => ({ unit, total: q.total, allocated: Object.values(q.parents ?? {}).reduce((t, v) => t + v, 0), devSlots: quota?.params.dev_slots?.[unit] ?? null }));
    return {
      period: p,
      intent: intent ? { schemeCode: intent.schemeCode, versionNo: intent.versionNo, params: intent.params } : null,
      quota: quota ? { schemeCode: quota.schemeCode, versionNo: quota.versionNo, versionId: quota.versionId, units } : null,
      roles: ROLES,
      rows,
      inventoryNote: '库存资金消耗（在库 + 在途 + 已下单未到货）待接入领星库存与采购单数据；当前只展示额度',
    };
  }

  // ───────── 复盘回路（§4.6）─────────
  /**
   * 战略假设检验：category_sales_growth = 品类当月销售额 ÷ 两个月前 − 1（季度内增速）；
   * category_ad_ratio = 品类当月广告费 ÷ 销售额。数据不足时标“无法检验”。
   */
  async hypotheses(period: string) {
    const intent = await this.intent(period);
    if (!intent) return [];
    const base = addMonths(period, -2);
    const facts = await this.parentFacts([base, period]);
    const parents = await this.mdm.parentList();
    const cat = (c: string, m: string) =>
      parents.filter((p) => p.category === c).reduce((t, p) => {
        const f = facts.get(`${p.asin}|${m}`);
        return f ? { sales: t.sales + f.sales, ad: t.ad + f.ad, n: t.n + 1 } : t;
      }, { sales: 0, ad: 0, n: 0 });
    return intent.params.hypotheses.map((h) => {
      const now = cat(h.category, period);
      let actual: number | null = null;
      let basis = '';
      if (h.metric === 'category_sales_growth') {
        const b = cat(h.category, base);
        actual = b.sales && now.n ? now.sales / b.sales - 1 : null;
        basis = `${h.category} ${period} 销售额 ${Math.round(now.sales)} ÷ ${base} ${Math.round(b.sales)} − 1`;
      } else {
        actual = now.sales ? now.ad / now.sales : null;
        basis = `${h.category} ${period} 广告费 ${Math.round(now.ad)} ÷ 销售额 ${Math.round(now.sales)}`;
      }
      const pass = actual == null ? null : h.op === '>=' ? actual >= h.value : actual <= h.value;
      return { ...h, actual, basis, verdict: pass == null ? '无法检验' : pass ? '支持' : '不支持' };
    });
  }

  /**
   * 角色执行偏差：广告费超出额度；“增长”角色没拿到预算（消耗 < 80%）；“收割 / 退出”仍在投广告（消耗 > 50% 额度）；
   * 建议角色与现角色不一致（提示进入下次组合评审）。
   */
  async deviations(period: string) {
    const p = await this.portfolio(period);
    const out: { parentAsin: string; name: string; role: string | null; kind: string; text: string }[] = [];
    for (const r of p.rows) {
      const used = r.adBudget ? r.adSpend / r.adBudget : null;
      const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
      if (r.adOver) out.push({ parentAsin: r.parentAsin, name: r.name, role: r.role, kind: '超预算', text: `广告费 ${Math.round(r.adSpend)} 超出月度额度 ${r.adBudget}（${pct(used!)}）` });
      if (r.role === '增长' && used != null && used < 0.8) out.push({ parentAsin: r.parentAsin, name: r.name, role: r.role, kind: '增长未拿到预算', text: `增长角色广告预算只用了 ${pct(used)}` });
      if ((r.role === '收割' || r.role === '退出') && used != null && used > 0.5) out.push({ parentAsin: r.parentAsin, name: r.name, role: r.role, kind: '收割仍在投入', text: `${r.role}角色广告消耗 ${pct(used)} 额度` });
      if (r.suggested && r.role && r.suggested.role !== r.role) out.push({ parentAsin: r.parentAsin, name: r.name, role: r.role, kind: '建议角色不一致', text: `建议「${r.suggested.role}」（${r.suggested.rule}），提交下次组合评审确认` });
    }
    return out;
  }

  // ───────── 组合评审 ─────────
  private async review(id: number): Promise<ReviewRow> {
    const [r] = await this.db.query<ReviewRow>(
      `SELECT id::int, period, status, level, level_reason AS "levelReason", note, created_by AS "createdBy", decided_by AS "decidedBy", decision, linkage
         FROM l3_strategy.reviews WHERE id = $1`,
      [id],
    );
    if (!r) throw new NotFoundException('组合评审不存在');
    return r;
  }

  private async items(id: number): Promise<ItemRow[]> {
    return this.db.query<ItemRow>(
      `SELECT id::int, parent_asin AS "parentAsin", parent_name AS "parentName", bu_unit AS "buUnit", from_role AS "fromRole", to_role AS "toRole",
              suggested_role AS "suggestedRole", effective_from AS "effectiveFrom", reason
         FROM l3_strategy.review_items WHERE review_id = $1 ORDER BY parent_asin`,
      [id],
    );
  }

  async reviews() {
    return this.db.query(
      `SELECT r.id::int, r.period, r.status, r.level, r.level_reason AS "levelReason", r.note, r.created_at AS "createdAt", cu.display_name AS "createdBy",
              r.decided_at AS "decidedAt", du.display_name AS "decidedBy", r.decision,
              (SELECT count(*)::int FROM l3_strategy.review_items i WHERE i.review_id = r.id) AS items
         FROM l3_strategy.reviews r
         LEFT JOIN platform_identity.users cu ON cu.id = r.created_by
         LEFT JOIN platform_identity.users du ON du.id = r.decided_by
        ORDER BY r.id DESC`,
    );
  }

  async reviewDetail(id: number) {
    const r = await this.review(id);
    const drafts = await this.db.query(
      `SELECT period, parent_asin AS "parentAsin", parent_name AS "parentName", role, base_sales::float8 AS "baseSales", base_gross::float8 AS "baseGross",
              base_ad::float8 AS "baseAd", sales::float8, gross::float8, ad_spend::float8 AS "adSpend", inventory_quota::float8 AS "inventoryQuota", basis, published_scope AS "publishedScope"
         FROM l3_strategy.target_drafts WHERE review_id = $1 ORDER BY period, parent_asin`,
      [id],
    );
    return { ...r, items: await this.items(id), targetDrafts: drafts };
  }

  async createReview(input: { period?: string; note?: string }, user: AuthUser) {
    const periods = await this.dataPeriods();
    const period = input.period || periods[periods.length - 1];
    if (!period || !PERIOD_RE.test(period)) throw new BadRequestException('评审月份格式应为 YYYY-MM');
    const [r] = await this.db.query<{ id: number }>(`INSERT INTO l3_strategy.reviews(period, note, created_by) VALUES ($1,$2,$3) RETURNING id::int`, [period, input.note ?? null, user.id]);
    await this.audit.record({ action: 'strategy.review_created', actorId: user.id, actorName: user.username, objectType: 'portfolio_review', objectId: String(r.id), detail: { period } });
    return { id: r.id, period, status: 'draft' };
  }

  /** 设置评审的角色变更项（整体替换）。生效月份缺省为评审月的下一个月（下期生效）。 */
  async setItems(id: number, items: { parentAsin: string; toRole: string; effectiveFrom?: string; reason: string }[], user: AuthUser) {
    const r = await this.review(id);
    if (r.status !== 'draft') throw new BadRequestException('只有草稿状态的评审可以修改');
    if (r.createdBy && r.createdBy !== user.id && !hasPermission(user.permissions, 'l3.strategy.approve_gm')) throw new ForbiddenException('只能修改本人发起的评审');
    if (!Array.isArray(items)) throw new BadRequestException('items 应为列表');
    const parents = new Map((await this.mdm.parentList()).map((p) => [p.asin, p]));
    const data = await this.portfolio(r.period);
    const sug = new Map(data.rows.map((x) => [x.parentAsin, x.suggested?.role ?? null]));
    const seen = new Set<string>();
    const rows: Omit<ItemRow, 'id'>[] = [];
    for (const it of items) {
      const par = parents.get(it.parentAsin);
      if (!par) throw new BadRequestException(`父 ASIN 不存在：${it.parentAsin}`);
      if (seen.has(it.parentAsin)) throw new BadRequestException(`同一评审中 ${it.parentAsin} 只能出现一次`);
      seen.add(it.parentAsin);
      if (!isRole(it.toRole)) throw new BadRequestException(`未知角色：${it.toRole}（可选：${ROLES.join('、')}）`);
      const eff = it.effectiveFrom || addMonths(r.period, 1);
      if (!PERIOD_RE.test(eff)) throw new BadRequestException('生效月份格式应为 YYYY-MM');
      if (!it.reason?.trim()) throw new BadRequestException(`${it.parentAsin} 请填写变更理由`);
      const from = (await this.roleMap(eff)).get(it.parentAsin) ?? null;
      if (from === it.toRole) throw new BadRequestException(`${it.parentAsin} 在 ${eff} 已经是「${from}」`);
      rows.push({ parentAsin: par.asin, parentName: par.name, buUnit: par.buUnit, fromRole: from, toRole: it.toRole, suggestedRole: sug.get(par.asin) ?? null, effectiveFrom: eff, reason: it.reason });
    }
    await this.db.tx(async (c) => {
      await c.query(`DELETE FROM l3_strategy.review_items WHERE review_id = $1`, [id]);
      for (const x of rows) {
        await c.query(
          `INSERT INTO l3_strategy.review_items(review_id, parent_asin, parent_name, bu_unit, from_role, to_role, suggested_role, effective_from, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [id, x.parentAsin, x.parentName, x.buUnit, x.fromRole, x.toRole, x.suggestedRole, x.effectiveFrom, x.reason],
        );
      }
    });
    return this.reviewDetail(id);
  }

  /**
   * 提交：按 Q2 的分级判定审批层级。跨事业部（一次评审涉及多个事业部）或追溯期间（生效月份已有经营数据）
   * 由总经理批准；其余由运营总监批准。期间已锁定的不能提交。
   */
  async submit(id: number, user: AuthUser) {
    const r = await this.review(id);
    if (r.status !== 'draft') throw new BadRequestException('评审已提交');
    const items = await this.items(id);
    if (!items.length) throw new BadRequestException('评审没有角色变更项');
    const periods = await this.dataPeriods();
    const latest = periods[periods.length - 1] ?? '0000-00';
    const reasons: string[] = [];
    for (const it of items) if (await this.config.isLocked(it.effectiveFrom)) throw new BadRequestException(`${it.effectiveFrom} 已锁定，不能再调整该期间的角色`);
    const retro = items.filter((i) => i.effectiveFrom <= latest);
    if (retro.length) reasons.push(`追溯调整：${retro.map((i) => `${i.parentAsin} 自 ${i.effectiveFrom}`).join('、')}（${latest} 已有经营数据）`);
    const bus = [...new Set(items.map((i) => i.buUnit ?? '未分配'))];
    if (bus.length > 1) reasons.push(`跨事业部：${bus.join('、')}`);
    const level = reasons.length ? 'gm' : 'bu';
    await this.db.query(`UPDATE l3_strategy.reviews SET status = 'submitted', level = $2, level_reason = $3, submitted_at = now() WHERE id = $1`, [
      id,
      level,
      reasons.join('；') || '事业部内、下期生效',
    ]);
    await this.audit.record({ action: 'strategy.review_submitted', actorId: user.id, actorName: user.username, objectType: 'portfolio_review', objectId: String(id), detail: { level, reasons } });
    return { id, status: 'submitted', level, levelReason: reasons.join('；') || '事业部内、下期生效' };
  }

  async reject(id: number, user: AuthUser, note: string) {
    const r = await this.review(id);
    if (r.status !== 'submitted') throw new BadRequestException('只有已提交的评审可以驳回');
    this.assertApprover(r, user);
    if (!note?.trim()) throw new BadRequestException('请填写驳回理由');
    await this.db.query(`UPDATE l3_strategy.reviews SET status = 'rejected', decided_by = $2, decided_at = now(), decision = $3 WHERE id = $1`, [id, user.id, note]);
    await this.audit.record({ action: 'strategy.review_rejected', actorId: user.id, actorName: user.username, objectType: 'portfolio_review', objectId: String(id), detail: { note } });
    return { id, status: 'rejected' };
  }

  private assertApprover(r: ReviewRow, user: AuthUser) {
    if (r.createdBy === user.id) throw new ForbiddenException('发起人不能批准自己的评审');
    const need = r.level === 'gm' ? 'l3.strategy.approve_gm' : 'l3.strategy.approve';
    if (!hasPermission(user.permissions, need) && !hasPermission(user.permissions, 'l3.strategy.approve_gm'))
      throw new ForbiddenException(r.level === 'gm' ? '该评审需总经理级批准' : '需要运营总监批准');
  }

  /** 批准并执行联动（PRD §4.3 第 4 步）。 */
  async approve(id: number, user: AuthUser, note?: string) {
    const r = await this.review(id);
    if (r.status !== 'submitted') throw new BadRequestException('只有已提交的评审可以批准');
    this.assertApprover(r, user);
    const items = await this.items(id);
    for (const it of items) if (await this.config.isLocked(it.effectiveFrom)) throw new BadRequestException(`${it.effectiveFrom} 已锁定`);
    const linkage: Linkage = { roles: [], quotaDraft: null, targetDrafts: [], incentiveScope: [], notes: [] };

    // ① 角色生效（同月已有记录则覆盖）
    await this.db.tx(async (c) => {
      for (const it of items) {
        await c.query(
          `INSERT INTO l3_strategy.portfolio_roles(parent_asin, role, effective_from, review_id, note) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (parent_asin, effective_from) DO UPDATE SET role = EXCLUDED.role, review_id = EXCLUDED.review_id, note = EXCLUDED.note`,
          [it.parentAsin, it.toRole, it.effectiveFrom, id, it.reason],
        );
        linkage.roles.push({ parentAsin: it.parentAsin, from: it.fromRole, to: it.toRole, effectiveFrom: it.effectiveFrom });
      }
    });

    const intent = await this.intent(items[0].effectiveFrom);
    const policies = intent?.params.role_policies;
    if (!policies) linkage.notes.push('没有生效的战略意图（角色联动系数），未生成额度与目标草案');
    const effPeriods = [...new Set(items.map((i) => i.effectiveFrom))].sort();

    // ② 资源额度草案：按角色的广告预算系数调整变更父 ASIN 的月度广告预算（走配置治理审批）
    if (policies) {
      const eff = effPeriods[0];
      const q = await this.quota(eff);
      if (!q) linkage.notes.push(`${eff} 没有生效的资源额度，未生成额度草案`);
      else {
        const params = JSON.parse(JSON.stringify(q.params)) as ResourceQuotaParams;
        const base = await this.baseline(eff);
        const changes: { parentAsin: string; from: number; to: number }[] = [];
        for (const it of items) {
          const old = params.ad_budget?.[it.parentAsin] ?? 0;
          const fromAd = it.fromRole && isRole(it.fromRole) ? policies[it.fromRole].ad : 1;
          const next = fromAd > 0 && old > 0 ? (old * policies[it.toRole].ad) / fromAd : (base.get(it.parentAsin)?.ad ?? 0) * policies[it.toRole].ad;
          const v = Math.round(next / 100) * 100;
          if (v !== old) {
            params.ad_budget = { ...(params.ad_budget ?? {}), [it.parentAsin]: v };
            changes.push({ parentAsin: it.parentAsin, from: old, to: v });
          }
        }
        if (changes.length) {
          const { versionId } = await this.config.copyVersion(q.versionId, user, { effectiveFrom: `${eff}-01`, note: `组合评审 #${id} 联动生成` });
          await this.config.updateDraft(versionId, { params, reason: `组合评审 #${id}：${changes.map((x) => `${x.parentAsin} 广告预算 ${x.from} → ${x.to}`).join('；')}` }, user);
          linkage.quotaDraft = { versionId, schemeCode: q.schemeCode, effectiveFrom: `${eff}-01`, changes };
        } else linkage.notes.push('角色变更不影响广告预算，未生成额度草案');
      }
    }

    // ③ 目标草案（每个生效月份一份，覆盖全部父 ASIN）
    if (policies) for (const p of effPeriods) linkage.targetDrafts.push(await this.buildTargetDraft(id, p, policies));

    // ④ 激励适用范围：按方案的 apply_roles 重新匹配
    for (const p of effPeriods) {
      const schemes = await this.config.resolveAll<{ apply_roles?: string[] }>('commission_scheme', `${p}-01`);
      for (const s of schemes) {
        const ar = s.params.apply_roles;
        if (!Array.isArray(ar) || !ar.length) continue;
        for (const it of items.filter((i) => i.effectiveFrom === p)) {
          const before = !!it.fromRole && ar.includes(it.fromRole);
          const after = ar.includes(it.toRole);
          if (before !== after) linkage.incentiveScope.push({ schemeCode: s.schemeCode, schemeName: s.schemeName, period: p, parentAsin: it.parentAsin, change: after ? 'added' : 'removed', applyRoles: ar });
        }
      }
    }

    await this.db.query(`UPDATE l3_strategy.reviews SET status = 'approved', decided_by = $2, decided_at = now(), decision = $3, linkage = $4 WHERE id = $1`, [
      id,
      user.id,
      note ?? null,
      JSON.stringify(linkage),
    ]);
    await this.audit.record({ action: 'strategy.review_approved', actorId: user.id, actorName: user.username, objectType: 'portfolio_review', objectId: String(id), detail: { ...linkage } });
    return { id, status: 'approved', linkage };
  }

  /** 基准：生效月份前最近 3 个有数据的月份的实际均值（广告费取正数）。 */
  private async baseline(period: string): Promise<Map<string, ParentFacts & { months: string[] }>> {
    const months = (await this.dataPeriods()).filter((m) => m < period).slice(-3);
    const facts = await this.parentFacts(months);
    const out = new Map<string, ParentFacts & { months: string[] }>();
    for (const [k, v] of facts) {
      const asin = k.split('|')[0];
      const m = out.get(asin) ?? { sales: 0, gross: 0, ad: 0, months };
      m.sales += v.sales / months.length;
      m.gross += v.gross / months.length;
      m.ad += v.ad / months.length;
      out.set(asin, m);
    }
    return out;
  }

  /**
   * 目标草案（PRD §4.5“目标从角色和额度推导”）：已有导入目标的月份以导入目标为基准，否则以前 3 个月实际均值为基准；
   * 乘以该月角色的联动系数；广告费不超过资源额度中的月度广告预算。季节档案待 D6 接入后叠加。
   */
  private async buildTargetDraft(reviewId: number, period: string, policies: StrategyIntentParams['role_policies']) {
    const [parents, roles, quota, base] = await Promise.all([this.mdm.parentList(), this.roleMap(period), this.quota(period), this.baseline(period)]);
    const version = (await this.planning.versions()).find(Boolean);
    const imported = version ? await this.planning.parentMonth([period], version) : [];
    const byImported = new Map(imported.filter((t) => t.parentAsin).map((t) => [t.parentAsin!, t]));
    const inv = new Map<string, number>();
    for (const q of Object.values(quota?.params.inventory ?? {})) for (const [a, v] of Object.entries(q.parents ?? {})) inv.set(a, v);
    let sales = 0;
    let gross = 0;
    let ad = 0;
    await this.db.tx(async (c) => {
      await c.query(`DELETE FROM l3_strategy.target_drafts WHERE review_id = $1 AND period = $2`, [reviewId, period]);
      for (const par of parents) {
        const role = roles.get(par.asin);
        if (!role) continue;
        const pol = policies[role];
        const t = byImported.get(par.asin);
        const b = t ? { sales: t.sales, gross: t.gross, ad: t.adSpend } : base.get(par.asin) ?? { sales: 0, gross: 0, ad: 0 };
        const src = t ? `导入目标（${version}）` : `前 ${base.get(par.asin)?.months.length ?? 0} 月实际均值`;
        const budget = quota?.params.ad_budget?.[par.asin];
        let adv = b.ad * pol.ad;
        let capNote = '';
        if (budget != null && adv > budget) {
          adv = budget;
          capNote = `；广告费按额度封顶 ${budget}`;
        }
        const row = { sales: round2(b.sales * pol.sales), gross: round2(b.gross * pol.gross), ad: round2(adv) };
        sales += row.sales;
        gross += row.gross;
        ad += row.ad;
        await c.query(
          `INSERT INTO l3_strategy.target_drafts(review_id, period, parent_asin, parent_name, role, base_sales, base_gross, base_ad, sales, gross, ad_spend, inventory_quota, basis)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [reviewId, period, par.asin, par.name, role, round2(b.sales), round2(b.gross), round2(b.ad), row.sales, row.gross, row.ad, inv.get(par.asin) ?? null,
            `${src} × ${role}系数（销售 ${pol.sales} / 毛利 ${pol.gross} / 广告 ${pol.ad}）${capNote}`],
        );
      }
    });
    const [{ n }] = await this.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM l3_strategy.target_drafts WHERE review_id = $1 AND period = $2`, [reviewId, period]);
    return { period, rows: n, sales: round2(sales), gross: round2(gross), adSpend: round2(ad) };
  }

  /** 把评审生成的目标草案发布为计划模块中的目标版本（可被考核方案 / 提成设置引用）。 */
  async publishTargets(id: number, user: AuthUser) {
    const r = await this.review(id);
    if (r.status !== 'approved') throw new BadRequestException('评审批准后才能发布目标草案');
    const drafts = await this.db.query<{ period: string; parentAsin: string; parentName: string; role: string; sales: number; gross: number; adSpend: number; inventoryQuota: number | null; publishedScope: string | null }>(
      `SELECT period, parent_asin AS "parentAsin", parent_name AS "parentName", role, sales::float8, gross::float8, ad_spend::float8 AS "adSpend",
              inventory_quota::float8 AS "inventoryQuota", published_scope AS "publishedScope" FROM l3_strategy.target_drafts WHERE review_id = $1 ORDER BY period, parent_asin`,
      [id],
    );
    if (!drafts.length) throw new BadRequestException('该评审没有目标草案');
    if (drafts.some((d) => d.publishedScope)) throw new BadRequestException(`已发布为目标版本：${drafts[0].publishedScope}`);
    const periods = [...new Set(drafts.map((d) => d.period))];
    const scope = `组合评审 #${id} 目标草案（${periods.join('、')}）`;
    await this.planning.publishVersion(scope, drafts.map((d) => ({ ...d, source: `portfolio_review:${id}` })));
    await this.db.query(`UPDATE l3_strategy.target_drafts SET published_scope = $2 WHERE review_id = $1`, [id, scope]);
    await this.audit.record({ action: 'strategy.targets_published', actorId: user.id, actorName: user.username, objectType: 'portfolio_review', objectId: String(id), detail: { scope, rows: drafts.length } });
    return { scope, rows: drafts.length };
  }
}
