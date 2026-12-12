import { emptyIssues, Importer, ParsedRow } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, locateHeader, parseNumber } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';
import { parseTxnTime } from './settlement.importer';

const str = (v: Cell | undefined | null) => (v == null ? '' : v instanceof Date ? v.toISOString() : String(v).trim());

type C =
  | 'amazon-order-id' | 'shipment-id' | 'shipment-item-id' | 'amazon-order-item-id' | 'purchase-date' | 'shipment-date' | 'sku'
  | 'quantity-shipped' | 'currency' | 'item-price' | 'shipping-price' | 'item-promotion-discount' | 'ship-promotion-discount'
  | 'fulfillment-center-id' | 'sales-channel';
const USED: C[] = [
  'amazon-order-id', 'shipment-id', 'shipment-item-id', 'amazon-order-item-id', 'purchase-date', 'shipment-date', 'sku', 'quantity-shipped',
  'currency', 'item-price', 'shipping-price', 'item-promotion-discount', 'ship-promotion-discount', 'fulfillment-center-id', 'sales-channel',
];
/** 报告里有、但不需要或不允许入库的列：买家与收件人个人信息一律丢弃 */
const DROPPED = [
  'merchant-order-id', 'merchant-order-item-id', 'payments-date', 'reporting-date', 'buyer-email', 'buyer-name', 'buyer-phone-number', 'product-name',
  'item-tax', 'shipping-tax', 'gift-wrap-price', 'gift-wrap-tax', 'ship-service-level', 'recipient-name', 'ship-address-1', 'ship-address-2',
  'ship-address-3', 'ship-city', 'ship-state', 'ship-postal-code', 'ship-country', 'ship-phone-number', 'bill-address-1', 'bill-address-2',
  'bill-address-3', 'bill-city', 'bill-state', 'bill-postal-code', 'bill-country', 'carrier', 'tracking-number', 'estimated-arrival-date',
  'fulfillment-channel',
] as const;
type H = C | (typeof DROPPED)[number];
const ALL = [...USED, ...DROPPED] as H[];
const SPEC: HeaderSpec<H> = {
  columns: ALL,
  required: ['amazon-order-id', 'shipment-date', 'sku', 'quantity-shipped'],
  aliases: [
    ['订单号', 'amazon-order-id'],
    ['亚马逊订单号', 'amazon-order-id'],
    ['发货时间', 'shipment-date'],
    ['发货日期', 'shipment-date'],
    ['下单时间', 'purchase-date'],
    ['msku', 'sku'],
    ['发货数量', 'quantity-shipped'],
    ['商品价格', 'item-price'],
    ['运费', 'shipping-price'],
    ['币种', 'currency'],
    ['销售渠道', 'sales-channel'],
    ['仓库', 'fulfillment-center-id'],
  ],
  custom: (k) => {
    const n = k.replace(/[_\s]/g, '-');
    return (ALL as string[]).includes(n) ? (n as H) : null;
  },
};

/**
 * 亚马逊 FBA 发货报告（Reports → Fulfillment → Amazon Fulfilled Shipments，SP-API GET_AMAZON_FULFILLED_SHIPMENTS_DATA_GENERAL）：
 * 一行一个发货商品行。只保留订单号、发货单、MSKU、日期、数量与价格；买家与收件人的姓名、邮箱、电话、地址在解析时丢弃，不入库。
 * 批次标签填店铺编码；按发货日期归期（发货口径）。
 */
export const shipmentsImporter: Importer = {
  code: 'fba_shipments',
  name: 'FBA 发货报告（亚马逊）',
  module: 'l2_finance',
  table: 'l2_finance.shipments',
  description:
    '亚马逊 Amazon Fulfilled Shipments 报告（制表符 .txt / .csv / .xlsx）：订单号、发货单、MSKU、发货日期、数量、商品价格与运费。批次标签填店铺编码；买家姓名、邮箱、电话、地址不入库。与结算交易逐单对上，形成逐单计提台账',
  expectedHeaders: USED,
  requiredHeaders: ['amazon-order-id', 'shipment-date', 'sku', 'quantity-shipped'],
  columns: ['shop', 'order_id', 'shipment_id', 'shipment_item_id', 'msku', 'purchase_date', 'ship_at', 'ship_date', 'quantity', 'item_price', 'shipping_price', 'promo_discount', 'currency', 'fulfillment_center', 'sales_channel'],
  columnLabels: ['店铺', '订单号', '发货单', '发货商品行', 'MSKU', '下单日期', '发货时间', '发货日期', '数量', '商品价格', '运费', '促销折扣', '币种', '仓库', '销售渠道'],
  labelMeaning: '店铺编码（报告按店铺账号下载，如 玩具店-US）',
  parse(aoa, ctx) {
    const issues = emptyIssues();
    const shop = (ctx.label ?? '').trim();
    if (!shop) return { fatal: '请在批次标签填写店铺编码（发货报告按店铺账号下载）', rows: [], issues, periods: [], scopes: [] };
    if (!aoa.length) return { fatal: '文件为空', rows: [], issues, periods: [], scopes: [] };
    const { row: hdr, map } = locateHeader(SPEC, aoa);
    issues.unknown = map.unknown;
    issues.missing = map.missing.filter((c) => (USED as string[]).includes(c));
    if (map.requiredMissing.length) return { fatal: `缺少关键列：${map.requiredMissing.join('、')}`, rows: [], issues, periods: [], scopes: [] };
    const get = (arr: Cell[], c: H) => (map.index[c] == null ? null : arr[map.index[c]!]);
    const num = (arr: Cell[], c: C, line: number) => {
      const p = parseNumber(get(arr, c));
      if (p.bad) issues.badNumber.push({ line, column: c, raw: str(get(arr, c)) });
      return p.v;
    };
    const rows: ParsedRow[] = [];
    const occ = new Map<string, number>();
    for (let r = hdr + 1; r < aoa.length; r++) {
      const arr = aoa[r] ?? [];
      if (arr.every((c) => c == null || String(c).trim() === '')) continue;
      const line = r + 1;
      const t = parseTxnTime(get(arr, 'shipment-date'));
      if (!t) {
        issues.badDate.push({ line, raw: str(get(arr, 'shipment-date')) });
        continue;
      }
      const order = str(get(arr, 'amazon-order-id'));
      if (!order) continue;
      const pd = parseTxnTime(get(arr, 'purchase-date'));
      const promo = -Math.abs(num(arr, 'item-promotion-discount', line)) - Math.abs(num(arr, 'ship-promotion-discount', line));
      const vals = [
        shop, order, str(get(arr, 'shipment-id')), str(get(arr, 'shipment-item-id')), str(get(arr, 'sku')), pd?.day ?? null, t.ts, t.day,
        num(arr, 'quantity-shipped', line), num(arr, 'item-price', line), num(arr, 'shipping-price', line), promo,
        str(get(arr, 'currency')).toUpperCase(), str(get(arr, 'fulfillment-center-id')), str(get(arr, 'sales-channel')),
      ];
      // 发货商品行号唯一；没有时退回整行指纹 + 出现次序
      const sid = vals[3] as string;
      const key = sid ? fnv1a64(['shp', shop, order, sid]) : fnv1a64(['shp', ...vals]);
      const n = (occ.get(key) ?? 0) + 1;
      occ.set(key, n);
      rows.push({ fp: n === 1 ? key : fnv1a64(['shp', key, n]), period: t.day.slice(0, 7), scope: shop, values: vals });
    }
    if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个数值单元格无法解析，已按 0 处理`);
    if (issues.badDate.length) issues.warnings.push(`${issues.badDate.length} 行发货日期无法识别，已跳过`);
    return { rows, issues, periods: [...new Set(rows.map((x) => x.period))].sort(), scopes: [shop] };
  },
};
