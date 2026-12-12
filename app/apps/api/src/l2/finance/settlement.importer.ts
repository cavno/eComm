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

/** 事实表列（两种报告格式共用）：金额列顺序同 AMOUNT_COLUMNS，末列为币种 */
export const TXN_DB_COLUMNS = ['shop', 'posted_at', 'posted_date', 'settlement_id', 'txn_type', 'order_id', 'msku', 'description', 'quantity', 'marketplace', 'fulfillment', ...AMOUNT_COLUMNS.map((c) => AMOUNT_DB[c]), 'currency'];

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, '0');

/** "Nov 1, 2026 12:13:05 AM PST" / "2026-11-01 00:13:05" / "01.11.2026 00:13:05 UTC" → { day, ts }（按报告所列的当地时间取日期）。 */
export function parseTxnTime(v: Cell | null | undefined): { day: string; ts: string } | null {
  if (v instanceof Date) {
    const iso = v.toISOString();
    return { day: iso.slice(0, 10), ts: iso.slice(0, 19).replace('T', ' ') };
  }
  const s = str(v);
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    // Excel 序列日期（含时间小数）
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v * 86400000));
    const iso = d.toISOString();
    return { day: iso.slice(0, 10), ts: iso.slice(0, 19).replace('T', ' ') };
  }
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
  columns: TXN_DB_COLUMNS,
  columnLabels: ['店铺', ...HEADERS.slice(0, 1), '交易日期', ...HEADERS.slice(1), '币种'],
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
    // 说明行 “All amounts in USD, unless specified” 给出币种
    const currency = aoa.slice(0, hdr).map((x) => /amounts in ([A-Z]{3})/i.exec(str(x?.[0]))?.[1]?.toUpperCase()).find(Boolean) ?? '';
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
        values: [shop, t.ts, t.day, base[2], base[3], base[4], base[5], base[6], q.v, str(get(arr, 'marketplace')), str(get(arr, 'fulfillment')), ...amounts, currency],
      });
    }
    if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个金额单元格无法解析，已按 0 处理`);
    if (issues.badDate.length) issues.warnings.push(`${issues.badDate.length} 行日期无法识别，已跳过`);
    return { rows, issues, periods: [...new Set(rows.map((x) => x.period))].sort(), scopes: [shop] };
  },
};

// ───────────────────────── 结算报告 Flat File V2 ─────────────────────────

type V2 =
  | 'settlement-id' | 'settlement-start-date' | 'settlement-end-date' | 'deposit-date' | 'total-amount' | 'currency' | 'transaction-type' | 'order-id'
  | 'merchant-order-id' | 'adjustment-id' | 'shipment-id' | 'marketplace-name' | 'shipment-fee-type' | 'shipment-fee-amount' | 'order-fee-type'
  | 'order-fee-amount' | 'fulfillment-id' | 'posted-date' | 'order-item-code' | 'merchant-order-item-id' | 'merchant-adjustment-item-id' | 'sku'
  | 'quantity-purchased' | 'price-type' | 'price-amount' | 'item-related-fee-type' | 'item-related-fee-amount' | 'misc-fee-amount' | 'other-fee-amount'
  | 'other-fee-reason-description' | 'promotion-id' | 'promotion-type' | 'promotion-amount' | 'direct-payment-type' | 'direct-payment-amount' | 'other-amount';
const V2_HEADERS: V2[] = [
  'settlement-id', 'settlement-start-date', 'settlement-end-date', 'deposit-date', 'total-amount', 'currency', 'transaction-type', 'order-id',
  'merchant-order-id', 'adjustment-id', 'shipment-id', 'marketplace-name', 'shipment-fee-type', 'shipment-fee-amount', 'order-fee-type',
  'order-fee-amount', 'fulfillment-id', 'posted-date', 'order-item-code', 'merchant-order-item-id', 'merchant-adjustment-item-id', 'sku',
  'quantity-purchased', 'price-type', 'price-amount', 'item-related-fee-type', 'item-related-fee-amount', 'misc-fee-amount', 'other-fee-amount',
  'other-fee-reason-description', 'promotion-id', 'promotion-type', 'promotion-amount', 'direct-payment-type', 'direct-payment-amount', 'other-amount',
];
const V2_SPEC: HeaderSpec<V2> = {
  columns: V2_HEADERS,
  required: ['settlement-id', 'transaction-type', 'posted-date'],
  // 下划线 / 空格写法（部分 ERP 导出）视同连字符
  custom: (k) => {
    const n = k.replace(/[_\s]/g, '-');
    return (V2_HEADERS as string[]).includes(n) ? (n as V2) : null;
  },
};

/** V2 的金额分项（价格 / 商品费用 / 促销 / 运费费用 / 订单费用 / 其他）→ Date Range 报告的金额列，使两种格式共用一套归类规则。 */
export function v2Column(kind: 'price' | 'item-fee' | 'promotion' | 'shipment-fee' | 'order-fee' | 'other', type: string): string {
  const t = type.toLowerCase();
  if (kind === 'price') {
    if (/tax/.test(t)) return /ship/.test(t) ? 'shipping_credits_tax' : /gift/.test(t) ? 'giftwrap_credits_tax' : 'product_sales_tax';
    if (/^shipping/.test(t)) return 'shipping_credits';
    if (/gift/.test(t)) return 'giftwrap_credits';
    if (/^principal$/.test(t)) return 'product_sales';
    return 'other';
  }
  if (kind === 'item-fee') {
    if (/^marketplacefacilitator/.test(t)) return 'withheld_tax';
    if (/commission|closingfee|referral/.test(t)) return 'selling_fees';
    if (/^fba/.test(t)) return 'fba_fees';
    return 'other_txn_fees';
  }
  if (kind === 'promotion') return 'promo_rebates';
  if (kind === 'shipment-fee' || kind === 'order-fee') return /fba/.test(t) ? 'fba_fees' : 'other_txn_fees';
  return 'other';
}

/**
 * 亚马逊结算报告 Flat File V2（Payments → Reports Repository → Settlement，或 SP-API GET_V2_SETTLEMENT_REPORT_DATA_FLAT_FILE_V2）：
 * 每个结算一行表头（结算区间、存款日、存款金额、币种）+ 每个金额分项一行。分项按 v2Column 落到与 Date Range 报告相同的列，
 * 表头行转为一条“Transfer”（存款）记录，结算批次页据此核对分项合计与存款金额。
 */
export const settlementV2Importer: Importer = {
  code: 'settlement_v2',
  name: '结算报告 Flat File V2（亚马逊）',
  module: 'l2_finance',
  table: 'l2_finance.settlement_txns',
  description:
    '亚马逊结算报告 Flat File V2（制表符 .txt / .csv / .xlsx）：每个结算一行表头 + 每个金额分项一行。批次标签填店铺编码；按 posted-date 归期，表头行按存款日记为回款。退款行没有数量时按退款商品行计 1 件',
  expectedHeaders: V2_HEADERS,
  requiredHeaders: ['settlement-id', 'transaction-type', 'posted-date'],
  columns: TXN_DB_COLUMNS,
  columnLabels: ['店铺', '发布时间', '交易日期', '结算编号', '交易类型', '订单号', 'MSKU', '分项', '数量', '商城', '配送', ...AMOUNT_COLUMNS, '币种'],
  labelMeaning: '店铺编码（报告按店铺账号下载，如 玩具店-US）',
  parse(aoa, ctx) {
    const issues = emptyIssues();
    const shop = (ctx.label ?? '').trim();
    if (!shop) return { fatal: '请在批次标签填写店铺编码（结算报告按店铺账号下载）', rows: [], issues, periods: [], scopes: [] };
    if (!aoa.length) return { fatal: '文件为空', rows: [], issues, periods: [], scopes: [] };
    const { row: hdr, map } = locateHeader(V2_SPEC, aoa);
    issues.unknown = map.unknown;
    issues.missing = map.missing;
    if (map.requiredMissing.length) return { fatal: `缺少关键列：${map.requiredMissing.join('、')}`, rows: [], issues, periods: [], scopes: [] };
    const get = (arr: Cell[], c: V2) => (map.index[c] == null ? null : arr[map.index[c]!]);
    const num = (arr: Cell[], c: V2, line: number) => {
      const p = parseNumber(get(arr, c));
      if (p.bad) issues.badNumber.push({ line, column: c, raw: str(get(arr, c)) });
      return p.v;
    };
    const amountIdx = new Map(AMOUNT_COLUMNS.map((c, i) => [AMOUNT_DB[c], i]));
    const currencyOf = new Map<string, string>();
    const rows: ParsedRow[] = [];
    const occ = new Map<string, number>();
    const qtySeen = new Set<string>();
    let noDeposit = 0;
    const push = (line: number, t: { day: string; ts: string }, sid: string, type: string, order: string, sku: string, desc: string, qty: number, market: string, ful: string, col: string | null, amount: number, cur: string) => {
      const amounts = AMOUNT_COLUMNS.map(() => 0);
      if (col) {
        amounts[amountIdx.get(col)!] = amount;
        amounts[amountIdx.get('total')!] = amount;
      }
      const base = ['v2', shop, t.ts, sid, type, order, sku, desc, qty, col ?? '', amount];
      const key = fnv1a64(base);
      const n = (occ.get(key) ?? 0) + 1;
      occ.set(key, n);
      rows.push({
        fp: n === 1 ? key : fnv1a64(['v2', key, n]),
        period: t.day.slice(0, 7),
        scope: shop,
        values: [shop, t.ts, t.day, sid, type, order, sku, desc, qty, market, ful, ...amounts, cur],
      });
      void line;
    };
    for (let r = hdr + 1; r < aoa.length; r++) {
      const arr = aoa[r] ?? [];
      if (arr.every((c) => c == null || String(c).trim() === '')) continue;
      const line = r + 1;
      const sid = str(get(arr, 'settlement-id'));
      const cur = str(get(arr, 'currency')).toUpperCase();
      if (cur) currencyOf.set(sid, cur);
      const type = str(get(arr, 'transaction-type'));
      // 结算表头行：没有交易类型，带存款日与存款金额
      if (!type && str(get(arr, 'total-amount')) !== '') {
        const t = parseTxnTime(get(arr, 'deposit-date')) ?? parseTxnTime(get(arr, 'settlement-end-date'));
        if (!t) {
          noDeposit++;
          continue;
        }
        const total = num(arr, 'total-amount', line);
        push(line, t, sid, 'Transfer', '', '', '存款（结算报告表头）', 0, '', '', 'other', -total, cur || currencyOf.get(sid) || '');
        continue;
      }
      const t = parseTxnTime(get(arr, 'posted-date'));
      if (!t) {
        issues.badDate.push({ line, raw: str(get(arr, 'posted-date')) });
        continue;
      }
      const order = str(get(arr, 'order-id'));
      const sku = str(get(arr, 'sku'));
      const market = str(get(arr, 'marketplace-name')).toLowerCase();
      const ful = str(get(arr, 'fulfillment-id'));
      const c = currencyOf.get(sid) ?? '';
      // 数量：同一商品行（结算 × 类型 × 订单 × 订单商品 / 调整商品）只计一次；退款没有数量时计 1 件
      const itemKey = [sid, type, order, str(get(arr, 'order-item-code')), str(get(arr, 'merchant-adjustment-item-id')), sku].join('|');
      let qty = 0;
      if (!qtySeen.has(itemKey) && (sku || order)) {
        const q = num(arr, 'quantity-purchased', line);
        if (q) qty = q;
        else if (/^refund$/i.test(type) && sku) qty = 1;
        if (qty) qtySeen.add(itemKey);
      }
      const parts: [string, string, number][] = [];
      const add = (kind: Parameters<typeof v2Column>[0], typeCol: V2 | null, amtCol: V2) => {
        if (str(get(arr, amtCol)) === '') return;
        const a = num(arr, amtCol, line);
        const ft = typeCol ? str(get(arr, typeCol)) : '';
        if (a) parts.push([v2Column(kind, ft), ft || (amtCol === 'other-fee-amount' ? str(get(arr, 'other-fee-reason-description')) : ''), a]);
      };
      add('price', 'price-type', 'price-amount');
      add('item-fee', 'item-related-fee-type', 'item-related-fee-amount');
      add('promotion', 'promotion-type', 'promotion-amount');
      add('shipment-fee', 'shipment-fee-type', 'shipment-fee-amount');
      add('order-fee', 'order-fee-type', 'order-fee-amount');
      add('other', null, 'misc-fee-amount');
      add('other', null, 'other-fee-amount');
      add('other', 'direct-payment-type', 'direct-payment-amount');
      add('other', null, 'other-amount');
      const reason = str(get(arr, 'other-fee-reason-description'));
      if (!parts.length) {
        if (qty) push(line, t, sid, type, order, sku, '', qty, market, ful, null, 0, c);
        continue;
      }
      parts.forEach(([col, desc, a], i) => push(line, t, sid, type, order, sku, desc || reason || type, i === 0 ? qty : 0, market, ful, col, a, c));
    }
    if (noDeposit) issues.warnings.push(`${noDeposit} 个结算表头没有存款日（结算未关闭），未记回款`);
    if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个金额单元格无法解析，已按 0 处理`);
    if (issues.badDate.length) issues.warnings.push(`${issues.badDate.length} 行日期无法识别，已跳过`);
    return { rows, issues, periods: [...new Set(rows.map((x) => x.period))].sort(), scopes: [shop] };
  },
};
