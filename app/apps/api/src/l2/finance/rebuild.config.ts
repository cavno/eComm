import { NUM_COLUMNS } from '../sales/columns';

export const SALES_REBUILD_SETTINGS = 'sales_rebuild_settings';

/** 分摊依据：economics = Data Kiosk 经济数据里该 MSKU 对应费用的金额；ads_daily = 广告日报的 MSKU 花费；units = 销量；sales = 销售额 */
export type RebuildDriver = 'economics' | 'ads_daily' | 'units' | 'sales';
export const REBUILD_DRIVERS: RebuildDriver[] = ['economics', 'ads_daily', 'units', 'sales'];

/**
 * 销售明细重建参数（SP-API S4）：
 *   allocation        结算报告里不带 MSKU 的账户级费用项（广告、仓储……）按哪些依据分摊到 MSKU，依次尝试，第一个有数的生效
 *   default_drivers   未在 allocation 里列出的账户级费用项的分摊依据
 *   economics_fee_map Data Kiosk 经济数据的费用 / 广告类型名（正则，不分大小写）→ 42 列费用项，用于 economics 依据
 *   carry_columns     亚马逊数据里没有的列（补换货量、多渠道销量、国际物流、站外测评），从现有销售明细按 MSKU 沿用
 *   cost_sources      采购 / 头程单价来源，依次尝试：fba_stock = 领星 FBA 库存导出的单位成本；inbound = 领星入库单加权平均；sales_rows = 现有销售明细最近一次的单价
 *   owner_role        Listing负责人取父 ASIN 在该角色上的负责人；负责人在月中交接时按交接日把一个 MSKU 拆成多行
 */
export interface SalesRebuildSettings {
  allocation: { item: string; drivers: RebuildDriver[] }[];
  default_drivers: RebuildDriver[];
  economics_fee_map: { pattern: string; item: string }[];
  carry_columns: string[];
  cost_sources: ('fba_stock' | 'inbound' | 'sales_rows')[];
  owner_role: string;
}

const STORAGE_DRIVERS: RebuildDriver[] = ['economics', 'units'];
export const DEFAULT_SALES_REBUILD: SalesRebuildSettings = {
  allocation: [
    { item: '广告费', drivers: ['economics', 'ads_daily', 'sales'] },
    { item: '月仓储', drivers: STORAGE_DRIVERS },
    { item: '长期仓储', drivers: STORAGE_DRIVERS },
    { item: '其他仓储费', drivers: STORAGE_DRIVERS },
    { item: '入库配置费', drivers: STORAGE_DRIVERS },
    { item: 'FBA销毁费', drivers: STORAGE_DRIVERS },
    { item: 'FBA移除费', drivers: STORAGE_DRIVERS },
  ],
  default_drivers: ['sales'],
  economics_fee_map: [
    { pattern: 'long[- ]?term|aged', item: '长期仓储' },
    { pattern: 'storage', item: '月仓储' },
    { pattern: 'placement|inbound', item: '入库配置费' },
    { pattern: 'disposal', item: 'FBA销毁费' },
    { pattern: 'removal', item: 'FBA移除费' },
    { pattern: 'fulfil', item: 'FBA发货费' },
    { pattern: 'referral|closing', item: '平台费' },
    { pattern: 'sponsored|advertis|display|video|ads?$', item: '广告费' },
  ],
  carry_columns: ['补（换）货量', '多渠道销量', 'FBA国际物流运费', '站外测评'],
  cost_sources: ['fba_stock', 'inbound', 'sales_rows'],
  owner_role: '主运营',
};

const COLS = new Set(NUM_COLUMNS.map(([h]) => h as string));
const reOk = (x: unknown) => {
  if (typeof x !== 'string' || !x) return false;
  try {
    new RegExp(x, 'i');
    return true;
  } catch {
    return false;
  }
};

export function validateSalesRebuild(raw: unknown): string[] {
  const p = (raw ?? {}) as Partial<SalesRebuildSettings>;
  const e: string[] = [];
  const drivers = (d: unknown, at: string) => {
    if (!Array.isArray(d) || !d.length || d.some((x) => !REBUILD_DRIVERS.includes(x))) e.push(`${at} 应为非空列表，取值 ${REBUILD_DRIVERS.join(' / ')}`);
  };
  if (!Array.isArray(p.allocation)) e.push('allocation 应为列表');
  else
    p.allocation.forEach((a, i) => {
      if (!a || !COLS.has(a.item)) e.push(`allocation[${i}].item 不是 42 列的数值列`);
      drivers(a?.drivers, `allocation[${i}].drivers`);
    });
  drivers(p.default_drivers, 'default_drivers');
  if (!Array.isArray(p.economics_fee_map)) e.push('economics_fee_map 应为列表');
  else
    p.economics_fee_map.forEach((m, i) => {
      if (!m || !reOk(m.pattern)) e.push(`economics_fee_map[${i}].pattern 应为有效的正则`);
      if (!m || !COLS.has(m.item)) e.push(`economics_fee_map[${i}].item 不是 42 列的数值列`);
    });
  if (!Array.isArray(p.carry_columns) || p.carry_columns.some((c) => !COLS.has(c) || ['毛利', '采购成本', '头程成本', '采购单价', '头程单价'].includes(c)))
    e.push('carry_columns 应为 42 列的数值列（不含成本与毛利）');
  if (!Array.isArray(p.cost_sources) || p.cost_sources.some((c) => !['fba_stock', 'inbound', 'sales_rows'].includes(c))) e.push('cost_sources 取值 fba_stock / inbound / sales_rows');
  if (typeof p.owner_role !== 'string' || !p.owner_role.trim()) e.push('owner_role 应为归属角色名（如 主运营）');
  return e;
}
