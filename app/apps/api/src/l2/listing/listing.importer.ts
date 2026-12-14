import { Importer } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, parseNumber } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';
import { kebab, table } from '../cs/cs.importers';

const str = (v: Cell | undefined | null) => (v == null ? '' : v instanceof Date ? v.toISOString() : String(v).trim());

const COLS = [
  'item-name', 'item-description', 'listing-id', 'seller-sku', 'price', 'quantity', 'open-date', 'image-url', 'item-is-marketplace', 'product-id-type',
  'zshop-shipping-fee', 'item-note', 'item-condition', 'zshop-category1', 'zshop-browse-path', 'zshop-storefront-feature', 'asin1', 'asin2', 'asin3',
  'will-ship-internationally', 'expedited-shipping', 'zshop-boldface', 'product-id', 'bid-for-featured-placement', 'add-delete', 'pending-quantity',
  'fulfillment-channel', 'merchant-shipping-group', 'status',
] as const;
type H = (typeof COLS)[number];
const USED: H[] = ['item-name', 'item-description', 'listing-id', 'seller-sku', 'price', 'quantity', 'open-date', 'image-url', 'item-condition', 'asin1', 'fulfillment-channel', 'merchant-shipping-group', 'status'];
const SPEC: HeaderSpec<H> = {
  columns: COLS,
  required: ['seller-sku', 'price'],
  aliases: [['sku', 'seller-sku'], ['msku', 'seller-sku'], ['title', 'item-name'], ['asin', 'asin1']],
  custom: kebab(COLS),
};

/** 批次标签：店铺@YYYY-MM-DD（报告本身不带快照日期）。 */
export function parseShopDate(label: string): { shop: string; date: string } | null {
  const m = /^(.+)@(\d{4}-\d{2}-\d{2})$/.exec((label ?? '').trim());
  return m ? { shop: m[1].trim(), date: m[2] } : null;
}

/**
 * 全部 Listing 报告（SP-API GET_MERCHANT_LISTINGS_ALL_DATA，Seller Central「库存 → 库存报告 → 所有商品」同格式，制表符）→ l2_listing.snapshots。
 * 一份 = 一个店铺某天的 Listing 快照；描述只存哈希（判断是否改过），数量照存但不记入变更日志。
 * 批次标签 = 店铺@快照日（如 玩具店-US@2026-12-07）；连接器按请求日补快照日。
 */
export const listingsAllImporter: Importer = {
  code: 'sp_listings_all',
  name: '全部 Listing 报告（亚马逊）',
  module: 'l2_listing',
  table: 'l2_listing.snapshots',
  description:
    '亚马逊全部 Listing 报告（SP-API GET_MERCHANT_LISTINGS_ALL_DATA，制表符 .txt / .csv / .xlsx）：MSKU、ASIN、标题、价格、数量、状态、配送方式、主图、运费模板。批次标签填“店铺@快照日”；相邻两份快照逐字段比较生成 Listing 变更日志',
  expectedHeaders: [...USED],
  requiredHeaders: ['seller-sku', 'price'],
  columns: ['shop', 'snap_date', 'msku', 'asin', 'listing_id', 'title', 'desc_hash', 'price', 'quantity', 'open_date', 'image_url', 'item_condition', 'fulfillment', 'ship_group', 'status'],
  columnLabels: ['店铺', '快照日', 'MSKU', 'ASIN', 'Listing ID', '标题', '描述哈希', '价格', '数量', '上架时间', '主图', '状况', '配送方式', '运费模板', '状态'],
  labelMeaning: '店铺@快照日（如 玩具店-US@2026-12-07，报告不带日期）',
  parse(aoa, ctx) {
    const sd = parseShopDate(ctx.label);
    if (!sd) return { fatal: '请在批次标签填写“店铺@快照日”（如 玩具店-US@2026-12-07），报告本身不带日期', rows: [], issues: { unknown: [], missing: [], badDate: [], badNumber: [], fileDuplicates: 0, merged: 0, warnings: [] }, periods: [], scopes: [] };
    return table(aoa, SPEC, USED, (get, arr, line, issues) => {
      const msku = str(get(arr, 'seller-sku'));
      if (!msku) return null;
      const num = (c: H) => {
        const raw = get(arr, c);
        if (raw == null || str(raw) === '') return null;
        const p = parseNumber(raw);
        if (p.bad) issues.badNumber.push({ line, column: c, raw: str(raw) });
        return p.bad ? null : p.v;
      };
      const desc = str(get(arr, 'item-description'));
      const fc = str(get(arr, 'fulfillment-channel'));
      const qty = num('quantity');
      return {
        fp: fnv1a64(['listing', sd.shop, sd.date, msku]),
        period: sd.date.slice(0, 7),
        scope: `${sd.shop}@${sd.date}`,
        values: [
          sd.shop, sd.date, msku, str(get(arr, 'asin1')), str(get(arr, 'listing-id')), str(get(arr, 'item-name')), desc ? fnv1a64([desc]) : '',
          num('price'), qty == null ? null : Math.round(qty), str(get(arr, 'open-date')), str(get(arr, 'image-url')), str(get(arr, 'item-condition')),
          /^amazon_/i.test(fc) ? 'AFN' : fc === '' || /^default$/i.test(fc) ? 'MFN' : fc, str(get(arr, 'merchant-shipping-group')), str(get(arr, 'status')),
        ],
      };
    });
  },
};
