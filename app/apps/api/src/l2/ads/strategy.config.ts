/**
 * 广告策略包（PRD v2.0 D4、v1.0 §6 广告）：保守 / 敏捷两套预设，按组合角色自动选用；
 * 数据准入（i.i.d.）、大数定律、熔断器强制前置，不能在策略包里关闭，只能调参数。
 * 目标 ACOS 区间 [m·b, m]（m = 广告前毛利率，b = 花费弹性），按角色取锚点；老品三本账（防御 / 效率 / 探索）按角色配比。
 */
export const AD_STRATEGY = 'ad_strategy';
export const PACKS = ['conservative', 'agile'] as const;
export type PackCode = (typeof PACKS)[number];
export const PACK_NAMES: Record<PackCode, string> = { conservative: '保守', agile: '敏捷' };
export const ROLES = ['探索', '发射', '增长', '现金牛', '防御', '收割', '退出'] as const;
export const BOOKS = ['防御', '效率', '探索'] as const;
export type Book = (typeof BOOKS)[number];
/** 六分舱（C1–C6）的含义：广告活动名称中的 C1…C6 标识舱位 */
export const CABINS: Record<string, string> = {
  C1: '品牌防御精准',
  C2: '核心大词与黄金适龄精准',
  C3: '黄金年龄与属性受控词组',
  C4: '边缘年龄与泛词独立控价',
  C5: '旺季礼物与限定宽泛脉冲',
  C6: '高转关联 ASIN 商品定位',
};

export interface Pack {
  name: string;
  /** 取数窗口（天，截至“数据日 − 排除近 N 天”） */
  window_days: number;
  /** 大数定律：点击少于此数不调价 */
  min_clicks: number;
  /** 常规优化间隔（天）：距上次已执行的优化不足此天数只观察 */
  cadence_days: number;
  /** 单次调价护栏（±） */
  step: number;
  /** 批量阻尼：置信权重 = clamp(点击 ÷ confidence_clicks, 0.35, 1) */
  confidence_clicks: number;
  /** 调幅区间 [lo, hi]（护栏之前） */
  multiplier: [number, number];
}

export interface AdStrategyParams {
  packs: Record<PackCode, Pack>;
  /** 组合角色 → 策略包；组合评审改角色后自动切换 */
  role_pack: Record<string, PackCode>;
  /** 数据准入：排除近 N 天（≥ 3，反作弊回扣与归因未稳）、日均售价偏离窗口中位数超过 price_change 视为改价 */
  iid: { exclude_recent_days: number; price_change: number };
  /** 大促日历：窗口跨大促即不满足 i.i.d. */
  promo_periods: { name: string; from: string; to: string }[];
  /** 熔断器：点击 ≥ min_clicks 且 CVR < 父 ASIN 基准 × cvr_ratio → 停止加价，转 Listing 诊断（HYP-ADS-BREAKER） */
  breaker: { min_clicks: number; cvr_ratio: number };
  /** 目标 ACOS：花费弹性 b 与按角色的锚点（区间内位置 0–1） */
  target_acos: { elasticity: number; anchors: Record<string, number> };
  /** 老品三本账配比（按角色）；发射角色使用新品三本账（信息 / 评论 / 排名） */
  book_ratios: Record<string, Record<Book, number>>;
  /** 舱位 → 预算账 */
  cabin_book: Record<string, Book>;
  /** 实际防御账占比偏离配比超过此值告警 */
  book_deviation: number;
  /** 季节系数（月份 1–12 → 系数），缺省 1 */
  season: Record<string, number>;
}

export const DEFAULT_AD_STRATEGY: AdStrategyParams = {
  packs: {
    conservative: { name: '保守', window_days: 45, min_clicks: 100, cadence_days: 45, step: 0.15, confidence_clicks: 40, multiplier: [0.6, 1.2] },
    agile: { name: '敏捷', window_days: 30, min_clicks: 60, cadence_days: 30, step: 0.3, confidence_clicks: 40, multiplier: [0.45, 1.35] },
  },
  role_pack: { 探索: 'conservative', 发射: 'agile', 增长: 'agile', 现金牛: 'conservative', 防御: 'conservative', 收割: 'conservative', 退出: 'conservative' },
  iid: { exclude_recent_days: 3, price_change: 0.1 },
  promo_periods: [
    { name: 'Prime 大促（10 月）', from: '2026-10-07', to: '2026-10-08' },
    { name: '黑五网一', from: '2026-11-27', to: '2026-12-01' },
  ],
  breaker: { min_clicks: 150, cvr_ratio: 0.6 },
  target_acos: { elasticity: 0.5, anchors: { 探索: 0.4, 发射: 1, 增长: 1, 现金牛: 0.4, 防御: 0.85, 收割: 0.02, 退出: 0.02 } },
  book_ratios: {
    增长: { 防御: 0.15, 效率: 0.6, 探索: 0.25 },
    现金牛: { 防御: 0.15, 效率: 0.75, 探索: 0.1 },
    防御: { 防御: 0.3, 效率: 0.6, 探索: 0.1 },
    收割: { 防御: 0.1, 效率: 0.85, 探索: 0.05 },
    退出: { 防御: 0.1, 效率: 0.85, 探索: 0.05 },
    探索: { 防御: 0.1, 效率: 0.5, 探索: 0.4 },
  },
  cabin_book: { C1: '防御', C2: '效率', C3: '效率', C4: '探索', C5: '探索', C6: '效率' },
  book_deviation: 0.07,
  season: {},
};

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function validateAdStrategy(raw: unknown): string[] {
  const p = (raw ?? {}) as Partial<AdStrategyParams>;
  const e: string[] = [];
  for (const k of PACKS) {
    const x = p.packs?.[k];
    if (!x) {
      e.push(`缺少策略包 ${k}（${PACK_NAMES[k]}）`);
      continue;
    }
    const at = `packs.${k}`;
    if (!Number.isInteger(x.window_days) || x.window_days < 7 || x.window_days > 60) e.push(`${at}.window_days 应为 7–60 天（超过 60 天容易跨到不同分布的月份）`);
    if (!Number.isInteger(x.min_clicks) || x.min_clicks < 30) e.push(`${at}.min_clicks 不应低于 30（大数定律前置，不能关闭）`);
    if (!Number.isInteger(x.cadence_days) || x.cadence_days < 7 || x.cadence_days > 60) e.push(`${at}.cadence_days 应为 7–60 天`);
    if (!isNum(x.step) || x.step <= 0 || x.step > 0.3) e.push(`${at}.step 应在 (0, 0.3]（单次调价护栏不超过 ±30%）`);
    if (!isNum(x.confidence_clicks) || x.confidence_clicks <= 0) e.push(`${at}.confidence_clicks 应为正数`);
    if (!Array.isArray(x.multiplier) || x.multiplier.length !== 2 || !isNum(x.multiplier[0]) || !isNum(x.multiplier[1]) || x.multiplier[0] <= 0 || x.multiplier[0] >= 1 || x.multiplier[1] <= 1)
      e.push(`${at}.multiplier 应为 [下限 < 1, 上限 > 1]`);
  }
  for (const r of ROLES) {
    if (!p.role_pack || !PACKS.includes(p.role_pack[r] as PackCode)) e.push(`role_pack.${r} 应为 ${PACKS.join(' / ')}`);
    if (!p.target_acos?.anchors || !isNum(p.target_acos.anchors[r]) || p.target_acos.anchors[r] < 0 || p.target_acos.anchors[r] > 1) e.push(`target_acos.anchors.${r} 应在 0–1`);
  }
  if (!p.iid || !Number.isInteger(p.iid.exclude_recent_days) || p.iid.exclude_recent_days < 3) e.push('iid.exclude_recent_days 不应少于 3 天（数据准入前置，不能关闭）');
  if (!p.iid || !isNum(p.iid.price_change) || p.iid.price_change <= 0 || p.iid.price_change > 0.2) e.push('iid.price_change 应在 (0, 0.2]');
  if (!Array.isArray(p.promo_periods)) e.push('promo_periods 应为数组');
  else
    p.promo_periods.forEach((x, i) => {
      if (!x || !x.name || !DATE_RE.test(x.from ?? '') || !DATE_RE.test(x.to ?? '') || x.from > x.to) e.push(`promo_periods[${i}] 需要 name 与 from ≤ to（YYYY-MM-DD）`);
    });
  if (!p.breaker || !Number.isInteger(p.breaker.min_clicks) || p.breaker.min_clicks < 50) e.push('breaker.min_clicks 不应低于 50（熔断器前置，不能关闭）');
  if (!p.breaker || !isNum(p.breaker.cvr_ratio) || p.breaker.cvr_ratio <= 0 || p.breaker.cvr_ratio >= 1) e.push('breaker.cvr_ratio 应在 (0, 1)');
  if (!p.target_acos || !isNum(p.target_acos.elasticity) || p.target_acos.elasticity <= 0 || p.target_acos.elasticity >= 1) e.push('target_acos.elasticity 应在 (0, 1)');
  for (const [role, r] of Object.entries(p.book_ratios ?? {})) {
    if (!(ROLES as readonly string[]).includes(role)) e.push(`book_ratios：未知角色 ${role}`);
    if (role === '发射') e.push('book_ratios：发射角色使用新品三本账（信息 / 评论 / 排名），不在这里配置');
    const vs = BOOKS.map((b) => r?.[b]);
    if (vs.some((v) => !isNum(v) || v < 0)) e.push(`book_ratios.${role} 需要 ${BOOKS.join(' / ')} 三个非负比例`);
    else if (Math.abs(vs.reduce((s, v) => s + (v as number), 0) - 1) > 1e-6) e.push(`book_ratios.${role} 合计应为 100%`);
  }
  for (const [c, b] of Object.entries(p.cabin_book ?? {})) {
    if (!(c in CABINS)) e.push(`cabin_book：未知舱位 ${c}（C1–C6）`);
    if (!BOOKS.includes(b as Book)) e.push(`cabin_book.${c} 应为 ${BOOKS.join(' / ')}`);
  }
  if (!isNum(p.book_deviation) || p.book_deviation <= 0 || p.book_deviation >= 0.5) e.push('book_deviation 应在 (0, 0.5)');
  for (const [m, v] of Object.entries(p.season ?? {})) if (!/^(1[0-2]|[1-9])$/.test(m) || !isNum(v) || v <= 0 || v > 2) e.push(`season.${m}：月份 1–12，系数 (0, 2]`);
  return e;
}

/** 目标 ACOS：区间 [m·b, m] 内按锚点取位置。 */
export function targetAcos(m: number, b: number, anchor: number) {
  const lo = m * b;
  return { lo, hi: m, target: lo + (m - lo) * anchor };
}

/**
 * 批量阻尼调价：调幅 = clamp(1 + (目标 ACOS ÷ 实际 ACOS − 1) × 置信权重, 下限, 上限) × 季节系数，再用单次护栏夹住。
 * 返回调幅（新 CPC = 实际 CPC × 调幅）。
 */
export function bidMultiplier(target: number, actual: number, clicks: number, pack: Pack, season = 1) {
  const conf = Math.min(1, Math.max(0.35, clicks / pack.confidence_clicks));
  const raw = Math.min(pack.multiplier[1], Math.max(pack.multiplier[0], 1 + (target / actual - 1) * conf)) * season;
  const m = Math.min(1 + pack.step, Math.max(1 - pack.step, raw));
  return { conf, raw, multiplier: m, clamped: Math.abs(m - raw) > 1e-9 };
}

/** 广告活动名称中的舱位（C1–C6）。 */
export const cabinOf = (campaign: string) => /(?:^|[^A-Za-z0-9])(C[1-6])(?![0-9])/.exec(campaign)?.[1] ?? null;
