import { CALIBERS, isCaliber } from '../../platform/metrics/caliber';
import { AppraisalParams, ItemSpec } from './appraisal.engine';

export const APPRAISAL_SCHEME = 'appraisal_scheme';

const RULES = ['higher', 'lower', 'band', 'gate', 'tier', 'qualitative'];
const SOURCES = ['metric', 'input', 'manual', 'qualitative'];
const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);

export interface MetricDefLite {
  code: string;
  name: string;
  guards: string[];
  params: Record<string, unknown>;
}

/** 指标 m 能否充当护栏 g：同一指标，或 m 是以 g 为实际值的达成率（如 SALES_ACH 之于 SALES）。 */
function covers(defs: Map<string, MetricDefLite>, m: string | undefined, g: string) {
  return !!m && (m === g || defs.get(m)?.params?.actual === g);
}

/** 主指标权重门槛与护栏最小权重（PRD v2.0 §6.2） */
export const PRIMARY_WEIGHT = 15;
export const GUARD_WEIGHT = 5;

/**
 * 考核方案校验：适用岗位、方案说明书（鼓励什么 / 可能扭曲什么）、权重合计 100、各项规则参数、
 * 指标引用存在、等级区间，以及成对指标：权重 ≥ 15% 的主指标必须有护栏（权重 ≥ 5% 或门槛型）。
 */
export function validateAppraisal(raw: Record<string, unknown>, metricDefs: MetricDefLite[], positions: string[]): string[] {
  const p = raw as unknown as AppraisalParams;
  const errors: string[] = [];
  const defs = new Map(metricDefs.map((d) => [d.code, d]));
  if (!Array.isArray(p.positions) || !p.positions.length) errors.push('positions 应为适用岗位编码数组');
  if (p.caliber != null && !isCaliber(p.caliber)) errors.push(`caliber 应为 ${Object.keys(CALIBERS).join(' / ')}`);
  else for (const c of p.positions) if (!positions.includes(c)) errors.push(`岗位 ${c} 不存在`);
  if (!p.intent?.encourages?.trim() || !p.intent?.risks?.trim()) errors.push('intent.encourages / intent.risks 必填：方案会鼓励什么行为、可能诱发什么扭曲（PRD v2.0 §6.1）');
  if (!Array.isArray(p.grade_bands) || !p.grade_bands.length) errors.push('grade_bands 应为 [[下限|null, 上限|null, 等级], …]');
  if (!Array.isArray(p.items) || !p.items.length) return [...errors, 'items 不能为空'];
  const codes = new Set<string>();
  let sum = 0;
  for (const it of p.items as ItemSpec[]) {
    const tag = `考核项「${it?.name ?? it?.code}」`;
    if (!it?.code || !it?.name) {
      errors.push('每个考核项都需要 code 与 name');
      continue;
    }
    if (codes.has(it.code)) errors.push(`考核项编码 ${it.code} 重复`);
    codes.add(it.code);
    if (!SOURCES.includes(it.source)) errors.push(`${tag} source 应为 ${SOURCES.join(' / ')}`);
    if (!RULES.includes(it.rule)) errors.push(`${tag} rule 应为 ${RULES.join(' / ')}`);
    if (!isNum(it.weight) || it.weight < 0) errors.push(`${tag} weight 应为非负数`);
    else sum += it.weight;
    if ((it.source === 'qualitative') !== (it.rule === 'qualitative')) errors.push(`${tag} 定性项的 source 与 rule 都应为 qualitative`);
    if (it.source === 'metric') {
      if (!it.metric || !defs.has(it.metric)) errors.push(`${tag} 引用的指标 ${it.metric ?? '（空）'} 未在指标中心注册`);
      if (it.grain !== 'person' && it.grain !== 'unit') errors.push(`${tag} grain 应为 person 或 unit`);
    }
    if (it.source === 'input' && (!it.input?.type || !it.input?.key)) errors.push(`${tag} 需要 input.type 与 input.key`);
    if ((it.rule === 'higher' || it.rule === 'lower') && !isNum(it.target)) errors.push(`${tag} 需要目标值 target`);
    if (it.rule === 'gate' && !isNum(it.target) && !it.input?.target_key) errors.push(`${tag} 门槛型需要 target 或 input.target_key`);
    if (it.rule === 'band') {
      const bands = [it.band, ...Object.values(it.band_by_unit ?? {})].filter(Boolean) as number[][];
      if (!bands.length) errors.push(`${tag} 区间型需要 band 或 band_by_unit`);
      for (const b of bands) if (!Array.isArray(b) || b.length !== 2 || !(b[0] <= b[1])) errors.push(`${tag} 区间应为 [下限, 上限]`);
    }
    if (it.rule === 'tier' && (!Array.isArray(it.tiers) || !it.tiers.length)) errors.push(`${tag} 阶梯型需要 tiers`);
    for (const g of it.guards ?? []) if (!p.items.some((x) => x.code === g)) errors.push(`${tag} 的护栏 ${g} 不在本方案中`);
  }
  if (Math.abs(sum - 100) > 1e-9) errors.push(`权重合计应为 100%，当前 ${sum}%`);

  // 成对指标（PRD v2.0 §6.2）
  for (const it of p.items) {
    if (it.weight < PRIMARY_WEIGHT || it.rule === 'gate' || it.rule === 'qualitative') continue;
    const suggested = it.metric ? defs.get(it.metric)?.guards ?? [] : [];
    const guards = p.items.filter(
      (g) => g.code !== it.code && ((it.guards ?? []).includes(g.code) || suggested.some((s) => covers(defs, g.metric, s))) && (g.weight >= GUARD_WEIGHT || g.rule === 'gate'),
    );
    if (!guards.length) {
      const hint = suggested.length ? `，建议：${suggested.map((s) => defs.get(s)?.name ?? s).join('、')}` : '';
      errors.push(`主指标「${it.name}」（权重 ${it.weight}%）缺少护栏指标（权重 ≥ ${GUARD_WEIGHT}% 或门槛型，在 guards 中声明或引用指标中心登记的护栏）${hint}`);
    }
  }
  return errors;
}
