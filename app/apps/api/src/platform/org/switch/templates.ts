/**
 * 预置组织模板（PRD v1.0 §17.4.5）。职能制：按职能设中心（行政树），原事业部改为产品线虚拟利润中心（核算树），
 * 产品线沿用原事业部编码，父 ASIN 的所属单元、历史业绩与数据范围不断档。
 */
export interface TemplateUnit {
  code: string;
  name: string;
  parentCode: string | null;
  unitType: string;
  tree: 'admin' | 'accounting' | 'access';
}

export const UNIT_TYPES = ['investment_center', 'profit_center', 'cost_center', 'expense_center', 'professional_center', 'functional', 'virtual'] as const;
export const TREES = ['admin', 'accounting', 'access'] as const;

export const FUNCTIONAL_UNITS: TemplateUnit[] = [
  { code: 'ORG-ROOT', name: '公司', parentCode: null, unitType: 'investment_center', tree: 'admin' },
  { code: 'ORG-OPC', name: '运营中心', parentCode: 'ORG-ROOT', unitType: 'professional_center', tree: 'admin' },
  { code: 'ORG-ADC', name: '广告中心', parentCode: 'ORG-ROOT', unitType: 'professional_center', tree: 'admin' },
  { code: 'ORG-DEV', name: '开发中心', parentCode: 'ORG-ROOT', unitType: 'professional_center', tree: 'admin' },
  { code: 'ORG-MKT', name: '品牌营销中心', parentCode: 'ORG-ROOT', unitType: 'expense_center', tree: 'admin' },
  { code: 'ORG-SCM', name: '供应链中心', parentCode: 'ORG-ROOT', unitType: 'cost_center', tree: 'admin' },
  { code: 'ORG-CS', name: '客服部', parentCode: 'ORG-ROOT', unitType: 'cost_center', tree: 'admin' },
  { code: 'ORG-DSN', name: '设计部', parentCode: 'ORG-ROOT', unitType: 'cost_center', tree: 'admin' },
  { code: 'ORG-FIN', name: '财务中心', parentCode: 'ORG-ROOT', unitType: 'functional', tree: 'admin' },
  { code: 'ORG-ADM', name: '行政部', parentCode: 'ORG-ROOT', unitType: 'functional', tree: 'admin' },
  { code: 'ORG-PL', name: '产品线（虚拟利润中心）', parentCode: 'ORG-ROOT', unitType: 'virtual', tree: 'accounting' },
  { code: 'ORG-OPS-BU1', name: '玩具产品线', parentCode: 'ORG-PL', unitType: 'profit_center', tree: 'accounting' },
  { code: 'ORG-OPS-BU2', name: '灯具产品线', parentCode: 'ORG-PL', unitType: 'profit_center', tree: 'accounting' },
];

/** 旧单元 → 新单元的默认映射（职能制） */
const UNIT_MAP: Record<string, string> = {
  'ORG-OPS': 'ORG-OPC',
  'ORG-OPS-BU1': 'ORG-OPC',
  'ORG-OPS-BU2': 'ORG-OPC',
  'ORG-OPS-PLN': 'ORG-SCM',
  'ORG-WH': 'ORG-SCM',
  'ORG-PUR': 'ORG-SCM',
};
/** 按岗位族落到职能中心 */
const POSITION_UNIT: Record<string, string> = { 'POS-08': 'ORG-ADC', 'POS-05': 'ORG-DEV' };
/** 事业部经理改任产品线负责人（P&L 在核算树） */
const LINE_HEADS = new Set(['POS-01']);
/** 事业部运营虚线挂产品线 */
const LINE_MEMBERS = new Set(['POS-02']);

export function functionalMapping(position: string, unit: string): { toUnit: string; secondary: string[]; note: string | null } {
  const isBu = /^ORG-OPS-BU\d+$/.test(unit);
  if (LINE_HEADS.has(position) && isBu) return { toUnit: unit, secondary: [], note: '事业部经理改任产品线负责人' };
  if (LINE_MEMBERS.has(position) && isBu) return { toUnit: 'ORG-OPC', secondary: [unit], note: '实线运营中心，虚线挂产品线' };
  const toUnit = POSITION_UNIT[position] ?? UNIT_MAP[unit] ?? unit;
  return { toUnit, secondary: [], note: toUnit === unit ? null : '按职能归入中心' };
}

/**
 * 审批节点：按权限找人（不写死人名或部门）。scoped 的节点按数据范围覆盖父 ASIN 找审批人；
 * 其余为全局节点，只看持有人数。
 */
export const APPROVAL_NODES: { perm: string; scoped: boolean }[] = [
  { perm: 'platform.config.approve', scoped: false },
  { perm: 'platform.org.switch.approve', scoped: false },
  { perm: 'l3.incentive.confirm', scoped: false },
  { perm: 'l3.incentive.payout_approve', scoped: false },
  { perm: 'l3.strategy.approve_gm', scoped: false },
  { perm: 'l3.strategy.approve', scoped: true },
  { perm: 'platform.mdm.approve', scoped: true },
  { perm: 'l2.marketing.approve', scoped: true },
  { perm: 'l2.lifecycle.decide', scoped: true },
  { perm: 'l2.forecast.confirm', scoped: true },
  { perm: 'l2.keywords.decide', scoped: true },
];
