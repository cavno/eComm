export const SUPPLIER_SCORING = 'supplier_scoring';

/** 供应商评分参数：四项 0–1 分按权重加总；准时 = 首次入库不晚于预计到货 + 宽限天数；降本按上次采购价或参考价。 */
export interface SupplierScoring {
  grace_days: number;
  weights: { ontime: number; quality: number; fill: number; cost: number };
  /** last_price = 同 SKU 上一张采购单的单价；reference = 领星“参考价” */
  cost_basis: 'last_price' | 'reference';
  /** 降本率达到 cost_scale 记满分，涨价同幅记 0 分，持平 0.5 */
  cost_scale: number;
  grades: { grade: string; min: number }[];
  /** 统计期内应到采购明细少于 min_lines 的供应商不评级 */
  min_lines: number;
  /** 补货建议确认后多少天内下的采购单算“采纳”（缺省 30） */
  adoption_window_days?: number;
}

export const DEFAULT_SUPPLIER_SCORING: SupplierScoring = {
  grace_days: 3,
  weights: { ontime: 0.35, quality: 0.3, fill: 0.2, cost: 0.15 },
  cost_basis: 'last_price',
  cost_scale: 0.05,
  grades: [
    { grade: 'A', min: 0.9 },
    { grade: 'B', min: 0.75 },
    { grade: 'C', min: 0.6 },
  ],
  min_lines: 3,
  adoption_window_days: 30,
};

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

export function validateSupplierScoring(raw: unknown): string[] {
  const p = (raw ?? {}) as Partial<SupplierScoring>;
  const e: string[] = [];
  if (!Number.isInteger(p.grace_days) || p.grace_days! < 0 || p.grace_days! > 30) e.push('grace_days 应为 0–30 的整数');
  const w = p.weights;
  if (!w || !['ontime', 'quality', 'fill', 'cost'].every((k) => isNum((w as Record<string, unknown>)[k]) && (w as Record<string, number>)[k] >= 0)) e.push('weights 应包含 ontime / quality / fill / cost 四个非负数');
  else if (Math.abs(w.ontime + w.quality + w.fill + w.cost - 1) > 1e-6) e.push('weights 四项之和应为 1');
  if (p.cost_basis !== 'last_price' && p.cost_basis !== 'reference') e.push('cost_basis 应为 last_price 或 reference');
  if (!isNum(p.cost_scale) || p.cost_scale <= 0 || p.cost_scale > 0.5) e.push('cost_scale 应在 (0, 0.5]');
  if (!Array.isArray(p.grades) || !p.grades.length || p.grades.some((g) => !g || typeof g.grade !== 'string' || !isNum(g.min) || g.min < 0 || g.min > 1)) e.push('grades 应为 { grade, min ∈ [0, 1] } 列表');
  else if (p.grades.some((g, i) => i > 0 && g.min >= p.grades![i - 1].min)) e.push('grades 应按 min 从高到低排列');
  if (!Number.isInteger(p.min_lines) || p.min_lines! < 1) e.push('min_lines 应为正整数');
  if (p.adoption_window_days != null && (!Number.isInteger(p.adoption_window_days) || p.adoption_window_days < 1 || p.adoption_window_days > 120)) e.push('adoption_window_days 应为 1–120 的整数');
  return e;
}
