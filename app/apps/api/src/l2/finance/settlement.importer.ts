import { emptyIssues, Importer, ParsedRow } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, locateHeader, parseNumber } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';

const str = (v: Cell | undefined | null) => (v == null ? '' : v instanceof Date ? v.toISOString() : String(v).trim());

/** 亚马逊 Date Range Transaction Report（Payments → Reports Repository → Transaction）的列，按美国站英文表头；中文为别名。 */
export const AMOUNT_COLUMNS = [
  'product sales',
  'product sales tax',
  'shipping credits',
  'shipping credits tax',
  'gift wrap credits',
  'giftwrap credits tax',
  'regulatory fee',
  'tax on regulatory fee',
  'promotional rebates',
  'promotional rebates tax',
  'marketplace withheld tax',
  'selling fees',
  'fba fees',
  'other transaction fees',
  'other',
  'total',
] as const;
export type AmountColumn = (typeof AMOUNT_COLUMNS)[number];
/** 金额列 → 事实表列 */
export const AMOUNT_DB: Record<AmountColumn, string> = {
  'product sales': 'product_sales',
  'product sales tax': 'product_sales_tax',
  'shipping credits': 'shipping_credits',
  'shipping credits tax': 'shipping_credits_tax',
  'gift wrap credits': 'giftwrap_credits',
  'giftwrap credits tax': 'giftwrap_credits_tax',
  'regulatory fee': 'regulatory_fee',
  'tax on regulatory fee': 'regulatory_fee_tax',
  'promotional rebates': 'promo_rebates',
  'promotional rebates tax': 'promo_rebates_tax',
  'marketplace withheld tax': 'withheld_tax',
  'selling fees': 'selling_fees',
  'fba fees': 'fba_fees',
  'other transaction fees': 'other_txn_fees',
  other: 'other',
  total: 'total',
};

/** 报告里有、但对账用不到的列（识别后不入库，也不报“未识别列”） */
const IGNORED = ['account type', 'order city', 'order state', 'order postal', 'tax collection model'] as const;
type H = 'date/time' | 'settlement id' | 'type' | 'order id' | 'sku' | 'description' | 'quantity' | 'marketplace' | 'fulfillment' | AmountColumn | (typeof IGNORED)[number];
const HEADERS: H[] = ['date/time', 'settlement id', 'type', 'order id', 'sku', 'description', 'quantity', 'marketplace', 'fulfillment', ...AMOUNT_COLUMNS];
const SPEC: HeaderSpec<H> = {
  columns: [...HEADERS, ...IGNORED],
  required: ['date/time', 'settlement id', 'type', 'total'],
  aliases: [
    ['日期/时间', 'date/time'],
    ['日期时间', 'date/time'],
    ['结算编号', 'settlement id'],
    ['类型', 'type'],
    ['订单编号', 'order id'],
    ['订单号', 'order id'],
    ['msku', 'sku'],
    ['描述', 'description'],
    ['数量', 'quantity'],
    ['商城', 'marketplace'],
    ['配送方式', 'fulfillment'],
    ['商品销售额', 'product sales'],
    ['商品销售税', 'product sales tax'],
    ['运费积分', 'shipping credits'],
    ['促销返点', 'promotional rebates'],
    ['销售佣金', 'selling fees'],
    ['亚马逊物流费用', 'fba fees'],
    ['其他交易费用', 'other transaction fees'],
    ['其他', 'other'],
    ['总计', 'total'],
    ['giftwrap credits', 'gift wrap credits'],
    ['gift wrap credits tax', 'giftwrap credits tax'],
  ],
};

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, '0');

/** "Nov 1, 2026 12:13:05 AM PST" / "2026-11-01 00:13:05" / "01.11.2026 00:13:05 UTC" → { day, ts }（按报告所列的当地时间取日期）。 */
export function parseTxnTime(v: Cell | null | undefined): { day: string; ts: string } | null {
  if (v instanceof Date) {
    const iso = v.toISOString();
    return { day: iso.slice(0, 10), ts: iso.slice(0, 19).replace('T', ' ') };
  }
  const s = str(v);
  let m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})(?:\s+(\d{1,2}):(\d{2}):(\d{2})\s*(AM|PM)?)?/i.exec(s);
  if (m) {
    const mo = MONTHS[m[1].toLowerCase()];
    if (!mo) return null;
    let h = Number(m[4] ?? 0);
    if (m[7]?.toUpperCase() === 'PM' && h < 12) h += 12;
    if (m[7]?.toUpperCase() === 'AM' && h === 12) h = 0;
    const day = `${m[3]}-${pad(mo)}-${pad(Number(m[2]))}`;
    return { day, ts: `${day} ${pad(h)}:${m[5] ?? '00'}:${m[6] ?? '00'}` };
  }
  m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) {
    const day = `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`;
    return { day, ts: `${day} ${pad(Number(m[4] ?? 0))}:${m[5] ?? '00'}:${m[6] ?? '00'}` };
  }
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) {
    const day = `${m[3]}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`;
    return { day, ts: `${day} ${pad(Number(m[4] ?? 0))}:${m[5] ?? '00'}:${m[6] ?? '00'}` };
  }
  return null;
}

/**
 * 结算交易明细（亚马逊 Date Range Transaction Report）：一行一笔交易（订单、退款、服务费、库存费、调整、转账），
 * 金额为站点币种原值。批次标签填店铺编码（报告按店铺账号下载），作为隔离范围；期间按交易发布日期（结算口径）。
 */
export const settlementImporter: Importer = {
  code: 'settlement_txn',
  name: '结算交易明细（亚马逊）',
  module: 'l2_finance',
  table: 'l2_finance.settlement_txns',
  description:
    '亚马逊 Date Range Transaction Report：日期时间、结算编号、类型、订单号、MSKU、描述、数量与 16 个金额列（站点币种）。批次标签填店铺编码；按交易发布日期归期（结算口径），在结算中心与 42 列销售明细逐父 ASIN × 月对账',
  expectedHeaders: HEADERS,
  requiredHeaders: ['date/time', 'settlement id', 'type', 'total'],
  columns: ['shop', 'posted_at', 'posted_date', 'settlement_id', 'txn_type', 'order_id', 'msku', 'description', 'quantity', 'marketplace', 'fulfillment', ...AMOUNT_COLUMNS.map((c) => AMOUNT_DB[c])],
  columnLabels: ['店铺', ...HEADERS.slice(0, 1), '交易日期', ...HEADERS.slice(1)],
  labelMeaning: '店铺编码（报告按店铺账号下载，如 玩具店-US）',
  parse(aoa, ctx) {
    const issues = emptyIssues();
    const shop = (ctx.label ?? '').trim();
    if (!shop) return { fatal: '请在批次标签填写店铺编码（结算报告按店铺账号下载）', rows: [], issues, periods: [], scopes: [] };
    if (!aoa.length) return { fatal: '文件为空', rows: [], issues, periods: [], scopes: [] };
    const { row: hdr, map } = locateHeader(SPEC, aoa);
    issues.unknown = map.unknown;
    issues.missing = map.missing.filter((c) => !(IGNORED as readonly string[]).includes(c));
    if (map.requiredMissing.length) return { fatal: `缺少关键列：${map.requiredMissing.join('、')}`, rows: [], issues, periods: [], scopes: [] };
    const get = (arr: Cell[], c: H) => (map.index[c] == null ? null : arr[map.index[c]!]);
    const rows: ParsedRow[] = [];
    const occ = new Map<string, number>();
    for (let r = hdr + 1; r < aoa.length; r++) {
      const arr = aoa[r] ?? [];
      if (arr.every((c) => c == null || String(c).trim() === '')) continue;
      const line = r + 1;
      const t = parseTxnTime(get(arr, 'date/time'));
      if (!t) {
        issues.badDate.push({ line, raw: str(get(arr, 'date/time')) });
        continue;
      }
      const amounts = AMOUNT_COLUMNS.map((c) => {
        const p = parseNumber(get(arr, c));
        if (p.bad) issues.badNumber.push({ line, column: c, raw: str(get(arr, c)) });
        return p.v;
      });
      const q = parseNumber(get(arr, 'quantity'));
      const base = [shop, t.ts, str(get(arr, 'settlement id')), str(get(arr, 'type')), str(get(arr, 'order id')), str(get(arr, 'sku')), str(get(arr, 'description')), q.v, ...amounts];
      // 交易明细没有行号：同一文件里完全相同的行按出现次序区分，重复下载同一区间时指纹一致
      const key = fnv1a64(['stl', ...base]);
      const n = (occ.get(key) ?? 0) + 1;
      occ.set(key, n);
      rows.push({
        fp: n === 1 ? key : fnv1a64(['stl', key, n]),
        period: t.day.slice(0, 7),
        scope: shop,
        values: [shop, t.ts, t.day, base[2], base[3], base[4], base[5], base[6], q.v, str(get(arr, 'marketplace')), str(get(arr, 'fulfillment')), ...amounts],
      });
    }
    if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个金额单元格无法解析，已按 0 处理`);
    if (issues.badDate.length) issues.warnings.push(`${issues.badDate.length} 行日期无法识别，已跳过`);
    return { rows, issues, periods: [...new Set(rows.map((x) => x.period))].sort(), scopes: [shop] };
  },
};
