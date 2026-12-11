import { CALIBERS, isCaliber } from '../../platform/metrics/caliber';
import { TEMPLATE_ORDER, TEMPLATES } from './engine';

export const COMMISSION_SCHEME = 'commission_scheme';
export const INCENTIVE_SETTINGS = 'incentive_settings';

import { isRole, ROLES } from '../strategy/strategy.config';

type P = Record<string, unknown>;
const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const isRate = (v: unknown) => isNum(v) && (v as number) >= 0 && (v as number) <= 1;

function brackets(errors: string[], name: string, v: unknown, kind: 'rate' | 'coef') {
  if (!Array.isArray(v) || !v.length) return errors.push(`${name} 应为非空的区间数组 [[下限, 上限|null, 值], …]`);
  const rows = v as unknown[][];
  rows.forEach((r, i) => {
    if (!Array.isArray(r) || r.length !== 3 || !isNum(r[0]) || !(r[1] === null || isNum(r[1])) || !isNum(r[2])) {
      errors.push(`${name} 第 ${i + 1} 段格式应为 [下限, 上限|null, 值]`);
    } else if (r[1] !== null && (r[1] as number) <= (r[0] as number)) errors.push(`${name} 第 ${i + 1} 段上限应大于下限`);
    else if (kind === 'rate' && !isRate(r[2])) errors.push(`${name} 第 ${i + 1} 段费率应在 0–1 之间`);
  });
  const sorted = rows.filter((r) => Array.isArray(r) && isNum(r[0])).sort((a, b) => (a[0] as number) - (b[0] as number));
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i - 1][1] !== sorted[i][0]) errors.push(`${name} 区间不连续：${sorted[i - 1][1]} 与 ${sorted[i][0]} 之间有缺口或重叠`);
  }
}

const need = (errors: string[], p: P, keys: string[], check: (v: unknown) => boolean, what: string) => {
  for (const k of keys) if (!check(p[k])) errors.push(`${k} 应为${what}`);
};

/** 提成方案参数校验：按模板检查必填参数、区间连续性、费率范围。 */
export function validateScheme(p: P): string[] {
  const errors: string[] = [];
  const t = p.template as string;
  if (!TEMPLATE_ORDER.includes(t)) return [`template 应为以下之一：${TEMPLATE_ORDER.map((x) => `${x}（${TEMPLATES[x]}）`).join('；')}`];
  if (p.payout_current !== undefined) need(errors, p, ['payout_current'], isRate, '0–1 之间的比例');
  if (p.release !== undefined && !['quarter_end', 'year_end', 'current'].includes(p.release as string)) errors.push('release 应为 quarter_end / year_end / current');
  switch (t) {
    case 'ops_gross':
      need(errors, p, ['gate_min_margin', 'gate_min_sales_completion', 'payback_rate_threshold', 'ded_aging_rate', 'ded_longterm_rate', 'ded_refund_excess_gross_rate', 'team_pool_rate'], isRate, '0–1 之间的比例');
      need(errors, p, ['payback_coef_pass', 'payback_coef_fail', 'cap_salary_multiple'], isNum, '数值');
      need(errors, p, ['payback_rate_window_months'], (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 12, '1–12 的整数');
      brackets(errors, 'progressive', p.progressive, 'rate');
      brackets(errors, 'gross_ach_coef', p.gross_ach_coef, 'coef');
      if (!Array.isArray(p.pool_clamp) || p.pool_clamp.length !== 2 || !(p.pool_clamp[0] <= p.pool_clamp[1])) errors.push('pool_clamp 应为 [下限倍数, 上限倍数]');
      if (typeof p.refund_benchmark !== 'object' || !p.refund_benchmark) errors.push('refund_benchmark 应为 {类目: 退款率基准}');
      break;
    case 'bu_profit':
    case 'dept_profit':
      need(errors, p, [t === 'bu_profit' ? 'bu_fixed_cost_alloc' : 'dept_fixed_cost_alloc', 'gate_min_roi', 'cap_salary_multiple'], isNum, '数值');
      need(errors, p, ['rate'], isRate, '0–1 之间的费率');
      need(errors, p, ['roi_window_months'], (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 12, '1–12 的整数');
      brackets(errors, 'roi_coef', p.roi_coef, 'coef');
      break;
    case 'ads_efficiency':
      need(errors, p, ['rate'], isRate, '0–1 之间的费率');
      need(errors, p, ['cap', 'tacos_coef_within', 'tacos_coef_over_le_2pp', 'tacos_coef_over_gt_2pp'], isNum, '数值');
      if (typeof p.tacos_target !== 'object' || !p.tacos_target) errors.push('tacos_target 应为 {组织单元编码: [下限, 上限]}');
      else for (const [k, v] of Object.entries(p.tacos_target)) if (!Array.isArray(v) || v.length !== 2 || !(v[0] <= v[1])) errors.push(`tacos_target.${k} 应为 [下限, 上限]`);
      break;
    case 'dev_share':
      need(errors, p, ['rate', 'gate_min_margin', 'payout_current_share_component'], isRate, '0–1 之间的比例');
      need(errors, p, ['cap'], isNum, '数值');
      if (typeof p.events !== 'object' || !p.events || Object.values(p.events).some((v) => !isNum(v))) errors.push('events 应为 {事件名: 奖励金额}');
      if (p.apply_roles != null && (!Array.isArray(p.apply_roles) || (p.apply_roles as unknown[]).some((r) => !isRole(r))))
        errors.push(`apply_roles 应为组合角色列表（${ROLES.join('、')}）`);
      break;
    case 'plan_matrix': {
      need(errors, p, ['base'], isNum, '数值');
      const rows = p.turnover_rows as unknown[];
      const cols = p.stockout_cols as unknown[];
      const m = p.matrix as unknown[][];
      if (!Array.isArray(rows) || !Array.isArray(cols) || !Array.isArray(m)) errors.push('turnover_rows / stockout_cols / matrix 均应为数组');
      else if (m.length !== rows.length || m.some((r) => !Array.isArray(r) || r.length !== cols.length || r.some((x) => !isNum(x)))) {
        errors.push(`matrix 应为 ${rows.length} 行 × ${cols.length} 列的数值矩阵`);
      }
      brackets(errors, 'acc_coef', p.acc_coef, 'coef');
      break;
    }
    case 'saving_bonus':
      need(errors, p, ['rate', 'gate_on_time', 'gate_pass_rate'], isRate, '0–1 之间的比例');
      need(errors, p, ['cap'], isNum, '数值');
      break;
    case 'support_pool':
      need(errors, p, ['company_other_fixed_cost', 'cap_multiple_of_base'], isNum, '数值');
      need(errors, p, ['pool_rate'], isRate, '0–1 之间的比例');
      if (typeof p.grade_base !== 'object' || !p.grade_base || Object.values(p.grade_base).some((v) => !isNum(v))) errors.push('grade_base 应为 {职级: 基数}');
      break;
  }
  return errors;
}

/** 提成通用设置：绩效等级系数、核算口径、目标版本、事实列映射。 */
export function validateSettings(p: P): string[] {
  const errors: string[] = [];
  const pc = p.perf_coef as Record<string, unknown> | undefined;
  if (!pc || typeof pc !== 'object' || !Object.keys(pc).length) errors.push('perf_coef 应为 {绩效等级: 系数}');
  else for (const [g, v] of Object.entries(pc)) if (!isNum(v) || (v as number) < 0) errors.push(`perf_coef.${g} 应为非负数`);
  if (p.basis !== undefined && typeof p.basis !== 'string') errors.push('basis 应为文本');
  if (p.target_version != null && typeof p.target_version !== 'string') errors.push('target_version 应为规划版本名称或 null（取最近导入的版本）');
  if (p.caliber != null && !isCaliber(p.caliber)) errors.push(`caliber 应为 ${Object.keys(CALIBERS).join(' / ')}（${Object.values(CALIBERS).join(' / ')}）`);
  if (p.health != null) {
    if (typeof p.health !== 'object') errors.push('health 应为 {阈值名: 比例}');
    else
      for (const [k, v] of Object.entries(p.health as Record<string, unknown>)) {
        if (k === 'caliber_diff_streak') {
          if (!Number.isInteger(v) || (v as number) < 2) errors.push('health.caliber_diff_streak 应为 ≥ 2 的整数（连续同向月数）');
        } else if (!isRate(v)) errors.push(`health.${k} 应为 0–1 之间的比例`);
      }
  }
  return errors;
}
