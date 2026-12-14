export const LISTING_SETTINGS = 'listing_settings';

/**
 * Listing 变更日志参数：
 *   watch_fields       记入变更日志的字段（title 标题 / price 价格 / status 状态 / fulfillment 配送方式 / image 主图 / description 描述 / ship_group 运费模板 / asin 绑定 ASIN）；库存数量每天都变，不记
 *   price_change_alert 单次调价幅度达到多少标为“大幅调价”
 *   month_end_days     月末最后几天的调价单独标出（PRD §6.4 月末异常动作，可能在“挪业绩”）
 *   inactive_statuses  视为不可售的状态（小写匹配），由可售变为这些状态或从报告里消失时进待办
 */
export interface ListingSettings {
  watch_fields: string[];
  price_change_alert: number;
  month_end_days: number;
  inactive_statuses: string[];
}

export const LISTING_FIELDS: Record<string, string> = {
  title: '标题',
  price: '价格',
  status: '状态',
  fulfillment: '配送方式',
  image: '主图',
  description: '描述',
  ship_group: '运费模板',
  asin: '绑定 ASIN',
};

export const DEFAULT_LISTING_SETTINGS: ListingSettings = {
  watch_fields: ['title', 'price', 'status', 'fulfillment', 'image', 'description', 'ship_group', 'asin'],
  price_change_alert: 0.1,
  month_end_days: 5,
  inactive_statuses: ['inactive', 'incomplete', 'closed', 'suppressed'],
};

export function validateListingSettings(raw: unknown): string[] {
  const p = (raw ?? {}) as Partial<ListingSettings>;
  const e: string[] = [];
  if (!Array.isArray(p.watch_fields) || !p.watch_fields.length || p.watch_fields.some((f) => !LISTING_FIELDS[f])) e.push(`watch_fields 只能是这些字段：${Object.keys(LISTING_FIELDS).join('、')}`);
  if (typeof p.price_change_alert !== 'number' || !(p.price_change_alert > 0 && p.price_change_alert < 1)) e.push('price_change_alert 应在 (0, 1)');
  if (!Number.isInteger(p.month_end_days) || p.month_end_days! < 1 || p.month_end_days! > 10) e.push('month_end_days 应为 1–10 的整数');
  if (!Array.isArray(p.inactive_statuses) || p.inactive_statuses.some((x) => typeof x !== 'string' || !x.trim())) e.push('inactive_statuses 应为状态文字列表');
  return e;
}
