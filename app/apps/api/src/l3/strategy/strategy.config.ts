/**
 * 战略意图（PRD v2.0 §4.2）与资源额度（§4.4）的参数结构与校验器。二者都是配置对象，
 * 版本、审批、期间锁由配置治理负责；这里只定义“什么样的参数是合法的”。
 */
export const STRATEGY_INTENT = 'strategy_intent';
export const RESOURCE_QUOTA = 'resource_quota';

/** 组合角色（§4.3），顺序即生命周期顺序。 */
export const ROLES = ['探索', '发射', '增长', '现金牛', '防御', '收割', '退出'] as const;
export type Role = (typeof ROLES)[number];
export const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v);

/** 角色的默认联动：目标草案系数（相对基准）与广告预算系数。 */
export interface RolePolicy {
  sales: number;
  gross: number;
  ad: number;
  note?: string;
}

export interface Hypothesis {
  code: string;
  statement: string;
  /** 检验口径：品类月销售额环比增长 / 品类广告占比 */
  metric: 'category_sales_growth' | 'category_ad_ratio';
  category: string;
  op: '>=' | '<=';
  value: number;
}

export interface StrategyIntentParams {
  year: number;
  themes: string[];
  bounds: { min_net_profit: number; max_inventory_capital: number; max_ad_ratio: number };
  postures: Record<string, string>;
  risks: string[];
  hypotheses: Hypothesis[];
  role_policies: Record<Role, RolePolicy>;
}

export interface ResourceQuotaParams {
  /** 库存资金：组织单元 → { 总额度, 父 ASIN 额度 } */
  inventory: Record<string, { total: number; parents: Record<string, number> }>;
  /** 广告预算（月）：父 ASIN → 金额 */
  ad_budget: Record<string, number>;
  /** 开发名额（季度）：组织单元 → 立项数 */
  dev_slots: Record<string, number>;
}

const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const nonNeg = (v: unknown) => num(v) && (v as number) >= 0;

export function validateIntent(raw: unknown): string[] {
  const p = (raw ?? {}) as Partial<StrategyIntentParams>;
  const e: string[] = [];
  if (!Number.isInteger(p.year)) e.push('year 应为年份');
  if (!Array.isArray(p.themes) || p.themes.length < 1 || p.themes.length > 3 || p.themes.some((t) => typeof t !== 'string' || !t.trim()))
    e.push('年度主题 themes 应为 1–3 条文字（主题多了等于没有主题）');
  const b = p.bounds;
  if (!b || !nonNeg(b.min_net_profit) || !(num(b.max_inventory_capital) && b.max_inventory_capital > 0)) e.push('财务边界 bounds 需要 min_net_profit ≥ 0、max_inventory_capital > 0');
  if (!b || !num(b.max_ad_ratio) || b.max_ad_ratio <= 0 || b.max_ad_ratio >= 1) e.push('bounds.max_ad_ratio（最大广告花费占比）应在 0–1 之间');
  if (p.postures && typeof p.postures !== 'object') e.push('品类姿态 postures 应为 {品类: 姿态}');
  if (p.risks && !Array.isArray(p.risks)) e.push('风险边界 risks 应为文字列表');
  for (const [i, h] of (p.hypotheses ?? []).entries()) {
    if (!h.code || !h.statement) e.push(`战略假设 #${i + 1} 需要编码与陈述`);
    if (!['category_sales_growth', 'category_ad_ratio'].includes(h.metric)) e.push(`战略假设 ${h.code ?? i + 1} 的检验口径未知：${h.metric}`);
    if (!['>=', '<='].includes(h.op) || !num(h.value)) e.push(`战略假设 ${h.code ?? i + 1} 需要比较符（>= / <=）与数值`);
  }
  const rp = p.role_policies as Record<string, RolePolicy> | undefined;
  if (!rp || typeof rp !== 'object') e.push('角色联动 role_policies 必填');
  else {
    for (const r of ROLES) {
      const x = rp[r];
      if (!x) e.push(`role_policies 缺少角色「${r}」`);
      else if (!nonNeg(x.sales) || !nonNeg(x.gross) || !nonNeg(x.ad)) e.push(`role_policies.${r} 的 sales / gross / ad 系数应为非负数`);
    }
    for (const k of Object.keys(rp)) if (!isRole(k)) e.push(`role_policies 中的未知角色：${k}`);
  }
  return e;
}

/**
 * 资源额度校验：父 ASIN 必须存在且属于所填事业部；父 ASIN 额度之和不超过事业部额度；
 * 各事业部库存资金额度之和不超过战略意图的“最大库存资金占用”（§4.4）。
 */
export function validateQuota(raw: unknown, ctx: { parents: { asin: string; buUnit: string | null }[]; intent: StrategyIntentParams | null }): string[] {
  const p = (raw ?? {}) as Partial<ResourceQuotaParams>;
  const e: string[] = [];
  const byAsin = new Map(ctx.parents.map((x) => [x.asin, x]));
  if (!p.inventory || typeof p.inventory !== 'object') e.push('库存资金额度 inventory 必填');
  let sum = 0;
  for (const [unit, q] of Object.entries(p.inventory ?? {})) {
    if (!q || !nonNeg(q.total)) {
      e.push(`inventory.${unit}.total 应为非负数`);
      continue;
    }
    sum += q.total;
    let sub = 0;
    for (const [asin, v] of Object.entries(q.parents ?? {})) {
      const par = byAsin.get(asin);
      if (!par) e.push(`inventory.${unit}：父 ASIN ${asin} 不在主数据中`);
      else if (par.buUnit && par.buUnit !== unit) e.push(`inventory.${unit}：${asin} 属于 ${par.buUnit}，不能占用 ${unit} 的额度`);
      if (!nonNeg(v)) e.push(`inventory.${unit}.parents.${asin} 应为非负数`);
      else sub += v;
    }
    if (sub > q.total + 0.005) e.push(`${unit} 父 ASIN 库存资金额度合计 ${sub.toFixed(0)} 超过事业部额度 ${q.total.toFixed(0)}`);
  }
  if (ctx.intent && sum > ctx.intent.bounds.max_inventory_capital + 0.005)
    e.push(`库存资金额度合计 ${sum.toFixed(0)} 超过战略意图的最大库存资金占用 ${ctx.intent.bounds.max_inventory_capital.toFixed(0)}`);
  if (!ctx.intent) e.push('没有生效的战略意图，无法校验资金总上限');
  for (const [asin, v] of Object.entries(p.ad_budget ?? {})) {
    if (!byAsin.has(asin)) e.push(`ad_budget：父 ASIN ${asin} 不在主数据中`);
    if (!nonNeg(v)) e.push(`ad_budget.${asin} 应为非负数`);
  }
  for (const [unit, v] of Object.entries(p.dev_slots ?? {})) if (!Number.isInteger(v) || (v as number) < 0) e.push(`dev_slots.${unit} 应为非负整数`);
  return e;
}
