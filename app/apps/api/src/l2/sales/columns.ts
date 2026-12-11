/**
 * 销售明细 42 列（与销售明细透视台 v3 的 DIM_COLS 12 + NUM_COLS 30 完全一致）及事实表列名。
 * 指标口径参数以中文列名引用，经此字典白名单映射为数据库列。
 */
export const DIM_COLUMNS = [
  ['国家', 'country'],
  ['日期', 'date_raw'],
  ['MSKU', 'msku'],
  ['ASIN', 'asin'],
  ['父ASIN', 'parent_asin'],
  ['店铺', 'shop'],
  ['品名', 'item_name'],
  ['SKU', 'sku'],
  ['父品名汇总', 'parent_name'],
  ['Listing负责人', 'listing_owner'],
  ['部门', 'dept'],
  ['分类', 'category'],
] as const;

export const NUM_COLUMNS = [
  ['销量', 'units'],
  ['补（换）货量', 'replacement_units'],
  ['多渠道销量', 'mcf_units'],
  ['销售额', 'sales'],
  ['买家运费', 'buyer_shipping'],
  ['促销折扣', 'promo_discount'],
  ['退款金额', 'refund_amount'],
  ['退款量', 'refund_units'],
  ['其它收入', 'other_income'],
  ['FBA库存赔偿', 'fba_reimbursement'],
  ['平台费', 'platform_fee'],
  ['FBA发货费', 'fba_fulfillment_fee'],
  ['其他订单费用', 'other_order_fee'],
  ['月仓储', 'monthly_storage'],
  ['长期仓储', 'longterm_storage'],
  ['FBA销毁费', 'fba_disposal_fee'],
  ['FBA移除费', 'fba_removal_fee'],
  ['其他仓储费', 'other_storage_fee'],
  ['广告费', 'ad_spend'],
  ['推广费', 'promotion_fee'],
  ['FBA国际物流运费', 'intl_freight'],
  ['调整费', 'adjustment_fee'],
  ['平台其他费', 'platform_other_fee'],
  ['入库配置费', 'inbound_placement_fee'],
  ['采购单价', 'unit_purchase_cost'],
  ['采购成本', 'purchase_cost'],
  ['头程单价', 'unit_firstleg_cost'],
  ['头程成本', 'firstleg_cost'],
  ['站外测评', 'offsite_review_cost'],
  ['毛利', 'gross_profit'],
] as const;

export type SalesHeader = (typeof DIM_COLUMNS)[number][0] | (typeof NUM_COLUMNS)[number][0];
export const SALES_HEADERS = [...DIM_COLUMNS, ...NUM_COLUMNS].map(([h]) => h) as SalesHeader[];
export const NUMERIC_DB_COLUMN = new Map<string, string>(NUM_COLUMNS.map(([h, c]) => [h, c]));

/** 指标口径引用的数值列 → 数据库列（不在白名单中的列名直接报错）。 */
export function numericColumn(header: string): string {
  const c = NUMERIC_DB_COLUMN.get(header);
  if (!c) throw new Error(`口径参数引用了未知的销售明细数值列：${header}`);
  return c;
}

/**
 * 口径 → 事实表 scope：结算口径沿用 ''（M3 起的历史数据），发货口径为 'shipping'。
 * 用 scope 区分口径，导入中心“隔离”模式只停用同口径的旧行，两种口径互不干扰。
 */
export const CALIBER_SCOPE = { settlement: '', shipping: 'shipping' } as const;
export type SalesCaliber = keyof typeof CALIBER_SCOPE;
