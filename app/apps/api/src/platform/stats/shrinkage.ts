/**
 * 平台统计服务（PRD v2.0 §8.5“收缩估计成为平台统计服务”）：小样本比率的经验贝叶斯收缩与 Wilson 区间。
 * 来源：关键词结构分析台 M4（DerSimonian-Laird 随机效应先验）；新品发射台的收缩 CVR 同理。
 * 纯函数，不依赖数据库；关键词、广告与生命周期模块共用。
 */

export interface Prior {
  /** 先验均值（组内加权比率） */
  mu: number;
  /** 等效先验样本量（越大收缩越强） */
  nu: number;
  /** 参与估计的个体数 */
  k: number;
  /** dl = DerSimonian-Laird 估计；pooled = 个体不足，用合并比率 + 缺省强度 */
  method: 'dl' | 'pooled';
  /** 类间方差 τ² */
  tau2: number | null;
}

export interface PriorOptions {
  /** 个体进入估计的最小试验数（如点击 ≥ 5） */
  minN: number;
  /** 至少这么多个体才做 DL 估计，否则降级 */
  minK: number;
  /** ν 的夹取区间 */
  nuRange: [number, number];
  /** 降级时的先验强度 */
  fallbackNu: number;
  /** 合并比率为 0 时的保底均值 */
  floorMu: number;
}

export const DEFAULT_PRIOR_OPTIONS: PriorOptions = { minN: 5, minK: 4, nuRange: [10, 500], fallbackNu: 40, floorMu: 0.005 };

/**
 * DerSimonian-Laird 随机效应先验：
 *   μ = Σx ÷ Σn；Q = Σ nᵢ (pᵢ − μ)²；c = N − Σnᵢ² ÷ N；τ² = max(0, (Q − (K − 1) μ(1 − μ)) ÷ c)；
 *   ν = clamp(μ(1 − μ) ÷ τ² − 1, 10, 500)（τ² = 0 时取上限）。
 * 个体不足 minK 时降级为合并比率 + fallbackNu。
 */
export function dlPrior(items: { x: number; n: number }[], opts: Partial<PriorOptions> = {}): Prior {
  const o = { ...DEFAULT_PRIOR_OPTIONS, ...opts };
  const all = items.filter((i) => i.n > 0);
  const pooledMu = Math.max(o.floorMu, all.reduce((s, i) => s + i.x, 0) / Math.max(1, all.reduce((s, i) => s + i.n, 0)));
  const use = all.filter((i) => i.n >= o.minN);
  if (use.length < o.minK) return { mu: pooledMu, nu: o.fallbackNu, k: use.length, method: 'pooled', tau2: null };
  const N = use.reduce((s, i) => s + i.n, 0);
  const mu = Math.max(o.floorMu, use.reduce((s, i) => s + i.x, 0) / N);
  const Q = use.reduce((s, i) => s + i.n * (i.x / i.n - mu) ** 2, 0);
  const c = N - use.reduce((s, i) => s + i.n * i.n, 0) / N;
  const tau2 = c > 0 ? Math.max(0, (Q - (use.length - 1) * mu * (1 - mu)) / c) : 0;
  const nu = tau2 > 0 ? Math.min(o.nuRange[1], Math.max(o.nuRange[0], (mu * (1 - mu)) / tau2 - 1)) : o.nuRange[1];
  return { mu, nu, k: use.length, method: 'dl', tau2 };
}

/** 收缩估计：(x + μν) ÷ (n + ν)。 */
export const shrink = (x: number, n: number, p: Pick<Prior, 'mu' | 'nu'>) => (x + p.mu * p.nu) / (n + p.nu);

/** Wilson 得分区间（默认 95%）。n = 0 时返回 [0, 1]。 */
export function wilson(x: number, n: number, z = 1.96): [number, number] {
  if (n <= 0) return [0, 1];
  const p = x / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const h = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - h) / d), Math.min(1, (c + h) / d)];
}
