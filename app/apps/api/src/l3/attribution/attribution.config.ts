import { ConfigType } from '../../platform/config/config.registry';
import { AttributionParams } from './engine';

export const ATTRIBUTION_RULE = 'attribution_rule';

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** 规则完整性校验（v1.0 §17.0 校验器）：阶段区间连续不重叠、模板份额合计、拆分比例、角色存在性。 */
export function validateAttribution(p: unknown, roles: string[]): string[] {
  const e: string[] = [];
  const params = p as Partial<AttributionParams>;
  if (!params || typeof params !== 'object') return ['参数应为对象'];
  const stages = params.stage_by_month;
  if (!Array.isArray(stages) || !stages.length) e.push('stage_by_month 不能为空');
  else {
    let expect = 1;
    for (const [i, s] of stages.entries()) {
      if (!Array.isArray(s) || s.length !== 3 || !isNum(s[0]) || !isNum(s[1]) || typeof s[2] !== 'string') {
        e.push(`stage_by_month[${i}] 应为 [起始月序, 结束月序, 阶段名]`);
        continue;
      }
      if (s[0] !== expect) e.push(`生命周期区间不连续：第 ${i + 1} 段应从第 ${expect} 个月开始，实际 ${s[0]}`);
      if (s[1] < s[0]) e.push(`第 ${i + 1} 段的结束月序小于起始月序`);
      expect = s[1] + 1;
    }
  }
  const tpl = params.template ?? {};
  for (const s of Array.isArray(stages) ? stages : []) {
    const t = tpl[s[2]];
    if (!t) {
      e.push(`缺少阶段“${s[2]}”的分配模板`);
      continue;
    }
    let sum = 0;
    for (const [role, share] of Object.entries(t)) {
      if (!isNum(share) || share < 0 || share > 1) e.push(`模板“${s[2]}”中 ${role} 的份额应在 0–1 之间`);
      else sum += share;
      if (!roles.includes(role)) e.push(`模板“${s[2]}”引用了不存在的归属角色：${role}`);
    }
    if (Math.abs(sum - 1) > 1e-9) e.push(`模板“${s[2]}”的份额合计为 ${Number(sum.toFixed(6))}，应为 1`);
  }
  const split = params.main_vice_split;
  if (!Array.isArray(split) || split.length !== 2 || !split.every(isNum) || Math.abs(split[0] + split[1] - 1) > 1e-9) e.push('main_vice_split 应为两个比例且合计为 1');
  if (!params.no_developer_goes_to || !roles.includes(params.no_developer_goes_to)) e.push('no_developer_goes_to 应为存在的归属角色');
  const ss = params.sales_share_for_appraisal ?? {};
  if (!Object.keys(ss).length) e.push('sales_share_for_appraisal 不能为空');
  for (const [role, v] of Object.entries(ss)) {
    if (!roles.includes(role)) e.push(`销售额考核份额引用了不存在的归属角色：${role}`);
    if (!isNum(v) || v < 0 || v > 1) e.push(`销售额考核份额 ${role} 应在 0–1 之间`);
  }
  return e;
}

export type AttributionConfigType = ConfigType;
