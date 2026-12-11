/**
 * 考核评分核心（v1.0 §7.3 评分规则；配置基线 V1.1 §2.2；PRD v2.0 §6.2 成对指标）。纯函数。
 *
 * 评分规则：
 *   higher  越大越好 = min(实际 ÷ 目标, 封顶) × 100；可设门槛 gate（低于门槛该项 0 分）
 *   lower   越小越好 = (2 − 实际 ÷ 目标) × 100，下限 0、上限 封顶 × 100；可设门槛 gate（高于门槛该项 0 分）
 *   band    区间型：区间内 100 分，区间外按偏离区间宽度的比例线性扣分；区间可按组织单元分别设定
 *   gate    门槛型：达标 100 分，否则 0 分；目标可取同一输入行的另一项（如 长尾词ACOS ≤ 广告前毛利率）
 *   tier    阶梯型：按档位给固定分
 *   qualitative 定性：评分人直接打分（0 ~ 封顶 × 100）
 * 护栏：主指标的 guards 中若有门槛型护栏未达标，主指标得分记 0；veto 项未达标则总分 0（一票否决）。
 */

export type Rule = 'higher' | 'lower' | 'band' | 'gate' | 'tier' | 'qualitative';
export type Source = 'metric' | 'input' | 'manual' | 'qualitative';

export interface ItemSpec {
  code: string;
  name: string;
  source: Source;
  /** source = metric：指标中心编码与粒度（本人负责范围 / 所在组织单元） */
  metric?: string;
  grain?: 'person' | 'unit';
  /** source = input：专项指标输入的类型与指标名；target_key 取同一行的另一项作为目标 */
  input?: { type: string; key: string; target_key?: string };
  rule: Rule;
  /** gate 的方向：up 实际 ≥ 目标为达标（默认），down 实际 ≤ 目标为达标 */
  direction?: 'up' | 'down';
  target?: number;
  cap?: number;
  gate?: number;
  band?: [number, number];
  band_by_unit?: Record<string, [number, number]>;
  tiers?: [number, number | null, number][];
  weight: number;
  guards?: string[];
  veto?: boolean;
  /** 展示格式：ratio 百分比、number 数值、multiple 倍数 */
  format?: 'ratio' | 'number' | 'multiple';
}

export interface AppraisalParams {
  positions: string[];
  /** 指标取数口径：settlement 结算口径（默认）/ shipping 发货口径（PRD v1.0 §17.3.2 方案级口径） */
  caliber?: 'settlement' | 'shipping';
  intent?: { encourages?: string; risks?: string };
  cap?: number;
  grade_bands: [number | null, number | null, string][];
  items: ItemSpec[];
}

export interface ItemInput {
  actual: number | null;
  ref: number | null;
  score: number | null; // 定性项由评分人给分
}

export interface ItemScore {
  code: string;
  score: number | null;
  pass: boolean | null;
  guardFailed: boolean;
  detail: string;
}

const r2 = (x: number) => Math.round(x * 100) / 100;
export const fmtVal = (v: number | null, f?: string) =>
  v == null ? '—' : f === 'ratio' ? `${(v * 100).toFixed(1)}%` : f === 'multiple' ? v.toFixed(2) : String(r2(v));

export function scoreItem(spec: ItemSpec, input: ItemInput, unitCode: string, capDefault = 1.2): ItemScore {
  const cap = spec.cap ?? capDefault;
  const out = (score: number | null, pass: boolean | null, detail: string): ItemScore => ({ code: spec.code, score: score == null ? null : r2(score), pass, guardFailed: false, detail });
  if (spec.rule === 'qualitative') {
    if (input.score == null) return out(null, null, '待评分');
    return out(Math.max(0, Math.min(input.score, cap * 100)), null, '评分人打分');
  }
  const a = input.actual;
  if (a == null) return out(null, null, '缺少实际值');
  const f = spec.format;
  switch (spec.rule) {
    case 'higher': {
      if (spec.gate != null && a < spec.gate) return out(0, false, `${fmtVal(a, f)} 低于门槛 ${fmtVal(spec.gate, f)}`);
      if (!spec.target) return out(null, null, '未设目标');
      const ratio = a / spec.target;
      return out(Math.max(0, Math.min(ratio, cap)) * 100, true, `${fmtVal(a, f)} ÷ 目标 ${fmtVal(spec.target, f)} = ${(ratio * 100).toFixed(1)}%（封顶 ${cap * 100}）`);
    }
    case 'lower': {
      if (spec.gate != null && a > spec.gate) return out(0, false, `${fmtVal(a, f)} 高于门槛 ${fmtVal(spec.gate, f)}`);
      if (spec.target == null) return out(null, null, '未设目标');
      if (spec.target === 0) return out(a <= 0 ? 100 : 0, a <= 0, `目标 0，实际 ${fmtVal(a, f)}`);
      const ratio = a / spec.target;
      return out(Math.max(0, Math.min((2 - ratio) * 100, cap * 100)), true, `(2 − ${fmtVal(a, f)} ÷ ${fmtVal(spec.target, f)}) × 100`);
    }
    case 'band': {
      const band = spec.band_by_unit?.[unitCode] ?? spec.band;
      if (!band) return out(null, null, `未设 ${unitCode} 的目标区间`);
      const [lo, hi] = band;
      const range = `区间 ${fmtVal(lo, f)}–${fmtVal(hi, f)}`;
      if (a >= lo && a <= hi) return out(100, true, `${fmtVal(a, f)} 在${range}内`);
      const dist = a < lo ? lo - a : a - hi;
      const width = hi - lo || Math.abs(hi) || 1;
      return out(Math.max(0, 100 * (1 - dist / width)), false, `${fmtVal(a, f)} 偏离${range} ${fmtVal(dist, f)}`);
    }
    case 'gate': {
      const t = spec.input?.target_key ? input.ref : spec.target;
      if (t == null) return out(null, null, '缺少门槛值');
      const down = spec.direction === 'down';
      const pass = down ? a <= t : a >= t;
      return out(pass ? 100 : 0, pass, `${fmtVal(a, f)} ${down ? '≤' : '≥'} ${fmtVal(t, f)} ${pass ? '✓' : '✗'}`);
    }
    case 'tier': {
      const tiers = [...(spec.tiers ?? [])].sort((x, y) => x[0] - y[0]);
      if (!tiers.length) return out(null, null, '未设档位');
      const hit = tiers.find(([lo, hi]) => a >= lo && (hi == null || a < hi)) ?? tiers[0];
      return out(hit[2], null, `${fmtVal(a, f)} → 档位 ${hit[2]} 分`);
    }
  }
  return out(null, null, `未知规则 ${spec.rule}`);
}

export function gradeOf(bands: AppraisalParams['grade_bands'], total: number): string {
  const sorted = [...bands].sort((a, b) => (a[0] ?? -Infinity) - (b[0] ?? -Infinity));
  for (const [lo, hi, g] of sorted) if ((lo == null || total >= lo) && (hi == null || total < hi)) return g;
  return sorted[0][2];
}

/** 整张考核单：逐项评分 → 护栏 → 一票否决 → 加权总分 → 等级。任何一项未得分时 total 为 null。 */
export function scoreAppraisal(p: AppraisalParams, inputs: Map<string, ItemInput>, unitCode: string) {
  const scores = new Map(p.items.map((it) => [it.code, scoreItem(it, inputs.get(it.code) ?? { actual: null, ref: null, score: null }, unitCode, p.cap)]));
  for (const it of p.items) {
    const s = scores.get(it.code)!;
    for (const g of it.guards ?? []) {
      const gs = scores.get(g);
      const spec = p.items.find((x) => x.code === g);
      if (spec?.rule === 'gate' && gs?.pass === false && s.score != null) {
        s.score = 0;
        s.guardFailed = true;
        s.detail += `；护栏「${spec.name}」未达标，本项记 0 分`;
      }
    }
  }
  const vetoed = p.items.filter((it) => it.veto && scores.get(it.code)?.pass === false).map((it) => it.name);
  const pending = p.items.filter((it) => scores.get(it.code)!.score == null).map((it) => it.name);
  let total: number | null = null;
  if (!pending.length) total = vetoed.length ? 0 : r2(p.items.reduce((t, it) => t + (it.weight * scores.get(it.code)!.score!) / 100, 0));
  return { items: [...scores.values()], total, grade: total == null ? null : gradeOf(p.grade_bands, total), vetoed, pending };
}
