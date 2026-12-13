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
  /** 战略地图记分卡（可选）：指标编码 → 目标值与所服务的年度主题（themes 下标） */
  scorecard?: Record<string, { target?: number | null; theme?: number | null }>;
}

export type Perspective = 'financial' | 'customer' | 'process' | 'learning';
export const PERSPECTIVES: Record<Perspective, string> = { financial: '财务', customer: '客户', process: '内部流程', learning: '学习与成长' };

/**
 * 战略地图（BSC）指标目录（PRD v2.0 §4.2：战略地图是战略意图的展示形态，数据来自各模块）。
 * target 为缺省目标（null = 与上月比，不退步即达标；from_bounds = 取战略意图的财务边界）；drives = 因果链上影响的下游指标。
 */
export const MAP_KPIS: { code: string; perspective: Perspective; name: string; direction: 'up' | 'down'; format: 'ratio' | 'multiple' | 'amount' | 'number'; target: number | null; fromBounds?: 'max_ad_ratio' | 'max_inventory_capital'; drives: string[]; source: string }[] = [
  { code: 'F_SALES_ACH', perspective: 'financial', name: '销售额达成率', direction: 'up', format: 'ratio', target: 1, drives: [], source: '指标中心 · 年度目标' },
  { code: 'F_GROSS_ACH', perspective: 'financial', name: '毛利额达成率', direction: 'up', format: 'ratio', target: 1, drives: [], source: '指标中心 · 年度目标' },
  { code: 'F_ROI_R3', perspective: 'financial', name: 'ROI（滚动 3 个月）', direction: 'up', format: 'multiple', target: 2, drives: [], source: '指标中心' },
  { code: 'F_AD_RATIO', perspective: 'financial', name: '广告花费占比', direction: 'down', format: 'ratio', target: null, fromBounds: 'max_ad_ratio', drives: ['F_ROI_R3'], source: '指标中心 · 战略意图财务边界' },
  { code: 'F_INVENTORY', perspective: 'financial', name: '库存资金占用', direction: 'down', format: 'amount', target: null, fromBounds: 'max_inventory_capital', drives: ['F_ROI_R3'], source: '供应链镜像（FBA 在库 + 在途 + 本地仓 + 未到货采购）· 战略意图财务边界' },
  { code: 'C_SHARE', perspective: 'customer', name: '市场份额（购买量加权）', direction: 'up', format: 'ratio', target: null, drives: ['F_SALES_ACH'], source: '运营生命周期 · 市场与品牌拆分' },
  { code: 'C_MEMBERS', perspective: 'customer', name: '会员净增长', direction: 'up', format: 'number', target: null, drives: ['C_MKT_SALES'], source: '站外营销 · 会员与私域' },
  { code: 'C_MKT_SALES', perspective: 'customer', name: '站外归因销售额', direction: 'up', format: 'amount', target: null, drives: ['F_SALES_ACH'], source: '站外营销 · 归因' },
  { code: 'C_RATING', perspective: 'customer', name: '评分与复购', direction: 'up', format: 'ratio', target: null, drives: ['C_SHARE'], source: '待接入客服与账户健康（D10，阶段 3）' },
  { code: 'P_LAUNCH_PACE', perspective: 'process', name: '新品评论节奏达标率', direction: 'up', format: 'ratio', target: 0.6, drives: ['C_SHARE'], source: '运营生命周期 · 新品发射' },
  { code: 'P_WAPE', perspective: 'process', name: '预测误差 WAPE', direction: 'down', format: 'ratio', target: 0.25, drives: ['P_OOS', 'F_INVENTORY'], source: '计划与预测 · 预测准确度' },
  { code: 'P_OOS', perspective: 'process', name: '断货天数（父 ASIN × 天）', direction: 'down', format: 'number', target: 10, drives: ['C_SHARE'], source: '计划与预测 · 月度需求' },
  { code: 'P_ACOS', perspective: 'process', name: '广告 ACOS', direction: 'down', format: 'ratio', target: 0.3, drives: ['F_AD_RATIO'], source: '广告日报' },
  { code: 'P_CERT', perspective: 'process', name: '认证缺失 / 过期 SKU', direction: 'down', format: 'number', target: 0, drives: ['C_SHARE'], source: '合规与认证（风险边界：零容忍）' },
  { code: 'L_COVERAGE', perspective: 'learning', name: '职责覆盖率', direction: 'up', format: 'ratio', target: 0.7, drives: ['L_APPRAISAL'], source: '组织与岗位' },
  { code: 'L_APPRAISAL', perspective: 'learning', name: '考核方案覆盖岗位', direction: 'up', format: 'ratio', target: 0.6, drives: ['P_WAPE', 'P_ACOS', 'P_LAUNCH_PACE'], source: '绩效 · 考核方案' },
  { code: 'L_HYPOTHESES', perspective: 'learning', name: '假设参数已检验比例', direction: 'up', format: 'ratio', target: 0.3, drives: ['P_ACOS', 'P_WAPE'], source: '规则引擎 · 假设参数表' },
  { code: 'L_PRODUCTIVITY', perspective: 'learning', name: '人效（人均毛利 / 月）', direction: 'up', format: 'amount', target: null, drives: ['F_GROSS_ACH'], source: '指标中心 · 在职人数' },
];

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
  const codes = new Set(MAP_KPIS.map((k) => k.code));
  for (const [code, sc] of Object.entries(p.scorecard ?? {})) {
    if (!codes.has(code)) e.push(`scorecard：未知的战略地图指标 ${code}`);
    if (sc?.target != null && !num(sc.target)) e.push(`scorecard.${code}.target 应为数值`);
    if (sc?.theme != null && (!Number.isInteger(sc.theme) || sc.theme < 0 || sc.theme >= (p.themes?.length ?? 0))) e.push(`scorecard.${code}.theme 应为年度主题的序号（0 起）`);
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
