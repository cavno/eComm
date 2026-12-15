import { emptyIssues, Importer, ParsedRow } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, locateHeader, parseNumber } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';
import { parseTxnTime } from '../finance/settlement.importer';

const str = (v: Cell | undefined | null) => (v == null ? '' : v instanceof Date ? v.toISOString() : String(v).trim());

type C =
  | 'amazon-order-id' | 'purchase-date' | 'last-updated-date' | 'order-status' | 'order-item-id' | 'fulfillment-channel' | 'sales-channel' | 'sku'
  | 'asin' | 'item-status' | 'quantity' | 'currency' | 'item-price' | 'shipping-price' | 'item-promotion-discount' | 'ship-promotion-discount'
  | 'ship-country' | 'promotion-ids' | 'is-business-order';
const USED: C[] = [
  'amazon-order-id', 'purchase-date', 'last-updated-date', 'order-status', 'order-item-id', 'fulfillment-channel', 'sales-channel', 'sku', 'asin',
  'item-status', 'quantity', 'currency', 'item-price', 'shipping-price', 'item-promotion-discount', 'ship-promotion-discount', 'ship-country',
  'promotion-ids', 'is-business-order',
];
/** 报告里有、但不需要入库的列（收货城市 / 州 / 邮编一律丢弃） */
const DROPPED = [
  'merchant-order-id', 'order-channel', 'url', 'ship-service-level', 'product-name', 'item-tax', 'shipping-tax', 'gift-wrap-price', 'gift-wrap-tax',
  'ship-city', 'ship-state', 'ship-postal-code', 'purchase-order-number', 'price-designation', 'signature-confirmation-recommended',
] as const;
type H = C | (typeof DROPPED)[number];
const ALL = [...USED, ...DROPPED] as H[];
const REQUIRED: C[] = ['amazon-order-id', 'purchase-date', 'order-status', 'sku', 'quantity'];
const SPEC: HeaderSpec<H> = {
  columns: ALL,
  required: REQUIRED,
  aliases: [
    ['订单号', 'amazon-order-id'],
    ['亚马逊订单号', 'amazon-order-id'],
    ['下单时间', 'purchase-date'],
    ['订购日期', 'purchase-date'],
    ['订单状态', 'order-status'],
    ['msku', 'sku'],
    ['数量', 'quantity'],
    ['商品价格', 'item-price'],
    ['运费', 'shipping-price'],
    ['币种', 'currency'],
    ['配送方式', 'fulfillment-channel'],
  ],
  custom: (k) => {
    const n = k.replace(/[_\s]/g, '-');
    return (ALL as string[]).includes(n) ? (n as H) : null;
  },
};

/** 配送渠道 → AFN / MFN（报告里写 Amazon / Merchant，也兼容 AFN / MFN、中文） */
export function fulfillmentOf(v: string) {
  const s = v.trim().toLowerCase();
  if (/^(amazon|afn|fba|亚马逊)/.test(s)) return 'AFN';
  if (/^(merchant|mfn|fbm|seller|自发货|卖家)/.test(s)) return 'MFN';
  return v.trim().toUpperCase();
}

/**
 * 亚马逊订单报告（Flat File Orders：按下单日期 GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL，或按最后更新 BY_LAST_UPDATE_GENERAL，列相同）。
 * 一行一个订单商品行；按下单日期归期。报告不含买家身份信息，收货城市 / 州 / 邮编也不入库。
 * 订单状态会变化（Pending → Shipped / Cancelled）：指纹 = 店铺 + 订单号 + 订单商品行，用“替换”模式导入可覆盖旧状态（连接器即如此）。
 */
export const ordersImporter: Importer = {
  code: 'sp_orders',
  name: '订单报告（亚马逊）',
  module: 'l2_sales',
  table: 'l2_sales.orders',
  description:
    '亚马逊 Flat File Orders 报告（按下单日期或按最后更新，制表符 .txt / .csv / .xlsx）：订单号、下单时间、订单 / 商品状态、配送方式（亚马逊 / 自发货）、MSKU、数量、商品价格、运费、促销。批次标签填店铺编码；状态更新请用“替换”模式导入。发货口径重建用它取自发货订单',
  expectedHeaders: USED,
  requiredHeaders: REQUIRED,
  columns: [
    'shop', 'order_id', 'order_item_id', 'purchase_at', 'purchase_date', 'last_updated', 'order_status', 'item_status', 'fulfillment', 'sales_channel',
    'msku', 'asin', 'quantity', 'currency', 'item_price', 'shipping_price', 'promo_discount', 'ship_country', 'is_business', 'promotion_ids',
  ],
  columnLabels: ['店铺', '订单号', '订单商品行', '下单时间', '下单日期', '最后更新', '订单状态', '商品状态', '配送', '销售渠道', 'MSKU', 'ASIN', '数量', '币种', '商品价格', '运费', '促销折扣', '国家', '企业订单', '促销编号'],
  labelMeaning: '店铺编码（报告按店铺账号下载，如 玩具店-US）',
  parse(aoa, ctx) {
    const issues = emptyIssues();
    const shop = (ctx.label ?? '').trim();
    if (!shop) return { fatal: '请在批次标签填写店铺编码（订单报告按店铺账号下载）', rows: [], issues, periods: [], scopes: [] };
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
    const seen = new Map<string, number>();
    for (let r = hdr + 1; r < aoa.length; r++) {
      const arr = aoa[r] ?? [];
      if (arr.every((c) => c == null || String(c).trim() === '')) continue;
      const line = r + 1;
      const order = str(get(arr, 'amazon-order-id'));
      if (!order) continue;
      const t = parseTxnTime(get(arr, 'purchase-date'));
      if (!t) {
        issues.badDate.push({ line, raw: str(get(arr, 'purchase-date')) });
        continue;
      }
      const msku = str(get(arr, 'sku'));
      const itemId = str(get(arr, 'order-item-id'));
      const promo = -Math.abs(num(arr, 'item-promotion-discount', line)) - Math.abs(num(arr, 'ship-promotion-discount', line));
      const vals = [
        shop, order, itemId, t.ts, t.day, parseTxnTime(get(arr, 'last-updated-date'))?.day ?? null, str(get(arr, 'order-status')), str(get(arr, 'item-status')),
        fulfillmentOf(str(get(arr, 'fulfillment-channel'))), str(get(arr, 'sales-channel')), msku, str(get(arr, 'asin')), num(arr, 'quantity', line),
        str(get(arr, 'currency')).toUpperCase(), num(arr, 'item-price', line), num(arr, 'shipping-price', line), promo, str(get(arr, 'ship-country')).toUpperCase(),
        /^(true|yes|1|是)$/i.test(str(get(arr, 'is-business-order'))), str(get(arr, 'promotion-ids')).slice(0, 500),
      ];
      // 订单商品行号唯一且不随状态变化；没有时按 订单号 + MSKU（同一订单同一 MSKU 只有一行）
      const key = fnv1a64(['ord', shop, order, itemId || msku]);
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      if (n > 1) {
        issues.fileDuplicates++;
        continue;
      }
      rows.push({ fp: key, period: t.day.slice(0, 7), scope: shop, values: vals });
    }
    if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个数值单元格无法解析，已按 0 处理`);
    if (issues.badDate.length) issues.warnings.push(`${issues.badDate.length} 行下单时间无法识别，已跳过`);
    if (issues.fileDuplicates) issues.warnings.push(`${issues.fileDuplicates} 行订单商品行重复，只取第一行`);
    return { rows, issues, periods: [...new Set(rows.map((x) => x.period))].sort(), scopes: [shop] };
  },
};
