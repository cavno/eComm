import { emptyIssues, Importer, ParsedRow, ParseResult } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, locateHeader, parseNumber } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';
import { parseTxnTime } from '../finance/settlement.importer';

const str = (v: Cell | undefined | null) => (v == null ? '' : v instanceof Date ? v.toISOString() : String(v).trim());
const pad = (n: number) => String(n).padStart(2, '0');
const fail = (fatal: string, issues = emptyIssues()): ParseResult => ({ fatal, rows: [], issues, periods: [], scopes: [] });

/**
 * 亚马逊报告里的日期：ISO（2026-11-03T08:00:00-08:00）、“Nov 3, 2026”、美国站 Feedback 的 11/03/26 或 11/03/2026（月/日/年）。
 * 欧洲站报告的“日.月.年”由 parseTxnTime 处理。
 */
export function parseReportDate(v: Cell | null | undefined): string | null {
  const s = str(v);
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const mo = Number(m[1]);
    const d = Number(m[2]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return `${y}-${pad(mo)}-${pad(d)}`;
  }
  return parseTxnTime(v ?? null)?.day ?? null;
}

const shopOf = (label: string) => (label ?? '').trim();
const NEED_SHOP = '请在批次标签填写店铺编码（报告按店铺账号下载，如 玩具店-US）';

/** 通用表格报告解析：表头定位、逐行回调、问题汇总。 */
export function table<H extends string>(
  aoa: Cell[][],
  spec: HeaderSpec<H>,
  used: readonly H[],
  each: (get: (arr: Cell[], c: H) => Cell | null, arr: Cell[], line: number, issues: ReturnType<typeof emptyIssues>) => ParsedRow | null,
): ParseResult {
  const issues = emptyIssues();
  if (!aoa.length) return fail('文件为空', issues);
  const { row: hdr, map } = locateHeader(spec, aoa);
  issues.unknown = map.unknown;
  issues.missing = map.missing.filter((c) => (used as readonly string[]).includes(c));
  if (map.requiredMissing.length) return fail(`缺少关键列：${map.requiredMissing.join('、')}`, issues);
  const get = (arr: Cell[], c: H) => (map.index[c] == null ? null : (arr[map.index[c]!] ?? null));
  const rows: ParsedRow[] = [];
  const occ = new Map<string, number>();
  for (let r = hdr + 1; r < aoa.length; r++) {
    const arr = aoa[r] ?? [];
    if (arr.every((c) => c == null || String(c).trim() === '')) continue;
    const row = each(get, arr, r + 1, issues);
    if (!row) continue;
    const n = (occ.get(row.fp) ?? 0) + 1;
    occ.set(row.fp, n);
    if (n > 1) issues.fileDuplicates++;
    else rows.push(row);
  }
  if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个数值单元格无法解析，已按 0 处理`);
  if (issues.badDate.length) issues.warnings.push(`${issues.badDate.length} 行日期无法识别，已跳过`);
  return { rows, issues, periods: [...new Set(rows.map((x) => x.period))].sort(), scopes: [...new Set(rows.map((x) => x.scope))] };
}

export const kebab = <H extends string>(all: readonly H[]) => (k: string) => {
  const n = k.replace(/[_\s]/g, '-');
  return (all as readonly string[]).includes(n) ? (n as H) : null;
};

// ───────────────────────── Feedback ─────────────────────────

type FbH = 'date' | 'rating' | 'comments' | 'your response' | 'order id' | 'rater email';
const FB_USED: FbH[] = ['date', 'rating', 'comments', 'your response', 'order id'];
const FB_SPEC: HeaderSpec<FbH> = {
  columns: [...FB_USED, 'rater email'],
  required: ['date', 'rating'],
  aliases: [
    ['日期', 'date'], ['评分', 'rating'], ['星级', 'rating'], ['评论', 'comments'], ['您的回复', 'your response'], ['回复', 'your response'],
    ['订单编号', 'order id'], ['订单号', 'order id'], ['Rater Email', 'rater email'], ['Your Response', 'your response'], ['Order ID', 'order id'],
  ],
};

/**
 * 店铺 Feedback 报告（SP-API GET_SELLER_FEEDBACK_DATA，Seller Central「绩效 → 反馈」下载同格式）：Date、Rating、Comments、Your Response、Order ID。
 * 亚马逊只给 1–3 星；Rater Email 已停用，丢弃不入库。批次标签 = 店铺编码。
 */
export const feedbackImporter: Importer = {
  code: 'sp_feedback',
  name: '店铺 Feedback（亚马逊）',
  module: 'l2_cs',
  table: 'l2_cs.feedback',
  description:
    '亚马逊 Seller Feedback 报告（SP-API GET_SELLER_FEEDBACK_DATA，制表符 .txt / .csv / .xlsx）：日期、星级（1–3 星）、评论、你的回复、订单号。批次标签填店铺编码；Rater Email 不入库。后续报告补上回复时直接再导入（合并模式即可）',
  expectedHeaders: ['Date', 'Rating', 'Comments', 'Your Response', 'Order ID'],
  requiredHeaders: ['Date', 'Rating'],
  columns: ['shop', 'fb_date', 'rating', 'comments', 'response', 'order_id'],
  columnLabels: ['店铺', '日期', '星级', '评论', '你的回复', '订单号'],
  labelMeaning: '店铺编码（报告按店铺账号下载，如 玩具店-US）',
  parse(aoa, ctx) {
    const shop = shopOf(ctx.label);
    if (!shop) return fail(NEED_SHOP);
    return table(aoa, FB_SPEC, FB_USED, (get, arr, line, issues) => {
      const day = parseReportDate(get(arr, 'date'));
      if (!day) {
        issues.badDate.push({ line, raw: str(get(arr, 'date')) });
        return null;
      }
      const rating = Math.round(parseNumber(get(arr, 'rating')).v);
      if (rating < 1 || rating > 5) {
        issues.badNumber.push({ line, column: 'Rating', raw: str(get(arr, 'rating')) });
        return null;
      }
      const order = str(get(arr, 'order id'));
      const response = str(get(arr, 'your response'));
      const comments = str(get(arr, 'comments'));
      // 有回复的版本与无回复的版本各是一行（回复在后续报告里补上），查询时取有回复的最新一行
      const fp = fnv1a64(['fb', shop, order || `${day}|${rating}|${comments}`, response ? fnv1a64([response]) : '']);
      return { fp, period: day.slice(0, 7), scope: shop, values: [shop, day, rating, comments, response, order] };
    });
  },
};

// ───────────────────────── 退货（FBA） ─────────────────────────

type FrH =
  | 'return-date' | 'order-id' | 'sku' | 'asin' | 'fnsku' | 'product-name' | 'quantity' | 'fulfillment-center-id' | 'detailed-disposition'
  | 'reason' | 'status' | 'license-plate-number' | 'customer-comments';
const FR_ALL: FrH[] = [
  'return-date', 'order-id', 'sku', 'asin', 'fnsku', 'product-name', 'quantity', 'fulfillment-center-id', 'detailed-disposition', 'reason', 'status',
  'license-plate-number', 'customer-comments',
];
const FR_USED = FR_ALL.filter((c) => c !== 'product-name');
const FR_SPEC: HeaderSpec<FrH> = {
  columns: FR_ALL,
  required: ['return-date', 'order-id', 'sku', 'quantity'],
  aliases: [['退货日期', 'return-date'], ['订单号', 'order-id'], ['msku', 'sku'], ['数量', 'quantity'], ['退货原因', 'reason'], ['处置', 'detailed-disposition'], ['买家备注', 'customer-comments']],
  custom: kebab(FR_ALL),
};

/** 退货表列（与 l2_cs.returns 一致） */
const RET_COLS = [
  'shop', 'channel', 'return_date', 'order_id', 'order_item_id', 'msku', 'asin', 'fnsku', 'quantity', 'reason', 'disposition', 'status', 'customer_comment',
  'fc', 'lpn', 'rma', 'order_date', 'in_policy', 'return_type', 'resolution', 'a_to_z', 'refunded_amount', 'order_amount', 'label_cost', 'currency',
  'safet_claim_id', 'safet_state', 'safet_amount',
];
const RET_LABELS = [
  '店铺', '渠道', '退货日期', '订单号', '订单商品行', 'MSKU', 'ASIN', 'FNSKU', '数量', '退货原因', '处置', '状态', '买家留言', '仓库', 'LPN', 'RMA', '下单日期',
  '是否符合政策', '退货类型', '处理结果', 'A-to-Z', '退款金额', '订单金额', '退货标签费', '币种', 'SafeT 索赔号', 'SafeT 状态', 'SafeT 赔付',
];

/**
 * FBA 买家退货报告（SP-API GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA）：一行一个退货商品（LPN）。
 * 退货原因是亚马逊的原因代码（DEFECTIVE、NOT_AS_DESCRIBED、UNWANTED_ITEM 等），归类规则在“客服参数”配置。批次标签 = 店铺编码。
 */
export const fbaReturnsImporter: Importer = {
  code: 'sp_fba_returns',
  name: 'FBA 退货报告（亚马逊）',
  module: 'l2_cs',
  table: 'l2_cs.returns',
  description:
    '亚马逊 FBA Customer Returns 报告（SP-API GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA，制表符 .txt / .csv / .xlsx）：退货日期、订单号、MSKU、ASIN、数量、仓库、处置、原因、状态、LPN、买家留言。批次标签填店铺编码',
  expectedHeaders: FR_USED,
  requiredHeaders: ['return-date', 'order-id', 'sku', 'quantity'],
  columns: RET_COLS,
  columnLabels: RET_LABELS,
  labelMeaning: '店铺编码（报告按店铺账号下载，如 玩具店-US）',
  parse(aoa, ctx) {
    const shop = shopOf(ctx.label);
    if (!shop) return fail(NEED_SHOP);
    return table(aoa, FR_SPEC, FR_USED, (get, arr, line, issues) => {
      const day = parseReportDate(get(arr, 'return-date'));
      if (!day) {
        issues.badDate.push({ line, raw: str(get(arr, 'return-date')) });
        return null;
      }
      const q = parseNumber(get(arr, 'quantity'));
      if (q.bad) issues.badNumber.push({ line, column: 'quantity', raw: str(get(arr, 'quantity')) });
      const order = str(get(arr, 'order-id'));
      const msku = str(get(arr, 'sku'));
      const lpn = str(get(arr, 'license-plate-number'));
      const vals = [
        shop, 'AFN', day, order, '', msku, str(get(arr, 'asin')), str(get(arr, 'fnsku')), q.v, str(get(arr, 'reason')).toUpperCase(),
        str(get(arr, 'detailed-disposition')).toUpperCase(), str(get(arr, 'status')), str(get(arr, 'customer-comments')),
        str(get(arr, 'fulfillment-center-id')), lpn, '', null, '', '', '', false, null, null, null, '', '', '', null,
      ];
      const fp = lpn ? fnv1a64(['ret', 'AFN', shop, order, msku, lpn]) : fnv1a64(['ret', 'AFN', shop, ...vals.map(String)]);
      return { fp, period: day.slice(0, 7), scope: shop, values: vals };
    });
  },
};

// ───────────────────────── 退货（自发货，含 A-to-Z 标记） ─────────────────────────

type MrH =
  | 'order id' | 'order date' | 'return request date' | 'return request status' | 'amazon rma id' | 'merchant rma id' | 'label type' | 'label cost'
  | 'currency code' | 'return carrier' | 'tracking id' | 'label to be paid by' | 'a-to-z claim' | 'is prime' | 'asin' | 'merchant sku' | 'item name'
  | 'return quantity' | 'return reason' | 'in policy' | 'return type' | 'resolution' | 'invoice number' | 'return delivery date' | 'order amount'
  | 'order quantity' | 'safet action reason' | 'safet claim id' | 'safet claim state' | 'safet claim creation time' | 'safet claim reimbursement amount'
  | 'refunded amount' | 'order item id';
const MR_ALL: MrH[] = [
  'order id', 'order date', 'return request date', 'return request status', 'amazon rma id', 'merchant rma id', 'label type', 'label cost', 'currency code',
  'return carrier', 'tracking id', 'label to be paid by', 'a-to-z claim', 'is prime', 'asin', 'merchant sku', 'item name', 'return quantity', 'return reason',
  'in policy', 'return type', 'resolution', 'invoice number', 'return delivery date', 'order amount', 'order quantity', 'safet action reason',
  'safet claim id', 'safet claim state', 'safet claim creation time', 'safet claim reimbursement amount', 'refunded amount', 'order item id',
];
const MR_USED: MrH[] = [
  'order id', 'order date', 'return request date', 'return request status', 'amazon rma id', 'label cost', 'currency code', 'a-to-z claim', 'asin',
  'merchant sku', 'return quantity', 'return reason', 'in policy', 'return type', 'resolution', 'order amount', 'safet claim id', 'safet claim state',
  'safet claim reimbursement amount', 'refunded amount', 'order item id',
];
const MR_SPEC: HeaderSpec<MrH> = {
  columns: MR_ALL,
  required: ['order id', 'return request date', 'merchant sku', 'return quantity'],
  aliases: [['订单号', 'order id'], ['退货申请日期', 'return request date'], ['msku', 'merchant sku'], ['退货数量', 'return quantity'], ['退货原因', 'return reason']],
  custom: (k) => {
    const n = k.replace(/[_]/g, ' ');
    const hit = MR_ALL.find((c) => c.replace(/[\s-]/g, '') === n.replace(/[\s-]/g, ''));
    return hit ?? null;
  },
};
const yes = (v: Cell | null) => /^(y|yes|true|1|是)$/i.test(str(v));

/**
 * 自发货退货报告（SP-API GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE，Seller Central「退货报告」同格式，33 列）：
 * 不含 FBA 退货；“A-to-Z Claim” 标记该退货是否走了 A-to-Z 索赔，SafeT 列记录卖家索赔。批次标签 = 店铺编码。
 */
export const mfnReturnsImporter: Importer = {
  code: 'sp_mfn_returns',
  name: '自发货退货报告（亚马逊）',
  module: 'l2_cs',
  table: 'l2_cs.returns',
  description:
    '亚马逊自发货退货报告（SP-API GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE，33 列制表符 .txt / .csv / .xlsx）：订单号、退货申请日期、MSKU、数量、原因、A-to-Z 标记、退款金额、SafeT 索赔。批次标签填店铺编码；不含 FBA 退货',
  expectedHeaders: ['Order ID', 'Return request date', 'Merchant SKU', 'Return quantity', 'Return Reason', 'A-to-Z Claim', 'Refunded Amount'],
  requiredHeaders: ['Order ID', 'Return request date', 'Merchant SKU', 'Return quantity'],
  columns: RET_COLS,
  columnLabels: RET_LABELS,
  labelMeaning: '店铺编码（报告按店铺账号下载，如 玩具店-US）',
  parse(aoa, ctx) {
    const shop = shopOf(ctx.label);
    if (!shop) return fail(NEED_SHOP);
    return table(aoa, MR_SPEC, MR_USED, (get, arr, line, issues) => {
      const day = parseReportDate(get(arr, 'return request date'));
      if (!day) {
        issues.badDate.push({ line, raw: str(get(arr, 'return request date')) });
        return null;
      }
      const num = (c: MrH) => {
        const raw = get(arr, c);
        if (raw == null || str(raw) === '') return null;
        const p = parseNumber(raw);
        if (p.bad) issues.badNumber.push({ line, column: c, raw: str(raw) });
        return p.v;
      };
      const order = str(get(arr, 'order id'));
      const item = str(get(arr, 'order item id'));
      const msku = str(get(arr, 'merchant sku'));
      const rma = str(get(arr, 'amazon rma id'));
      const vals = [
        shop, 'MFN', day, order, item, msku, str(get(arr, 'asin')), '', num('return quantity') ?? 0, str(get(arr, 'return reason')), '',
        str(get(arr, 'return request status')), '', '', '', rma, parseReportDate(get(arr, 'order date')), str(get(arr, 'in policy')),
        str(get(arr, 'return type')), str(get(arr, 'resolution')), yes(get(arr, 'a-to-z claim')), num('refunded amount'), num('order amount'),
        num('label cost'), str(get(arr, 'currency code')).toUpperCase(), str(get(arr, 'safet claim id')), str(get(arr, 'safet claim state')),
        num('safet claim reimbursement amount'),
      ];
      return { fp: fnv1a64(['ret', 'MFN', shop, order, item || msku, rma]), period: day.slice(0, 7), scope: shop, values: vals };
    });
  },
};

// ───────────────────────── 账户健康（V2 JSON / V1 XML） ─────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

/**
 * 账户健康 / 卖家绩效报告：
 *   V2 = SP-API GET_V2_SELLER_PERFORMANCE_REPORT（JSON，accountHealthReport-2020-11-18）：ODR（AFN / MFN，含 A-to-Z、拒付、差评计数）、迟发率、
 *        配送前取消率、有效追踪率、准时送达率、政策违规计数、账户状态；
 *   V1 = GET_V1_SELLER_PERFORMANCE_REPORT（XML）：买家消息回复时效 buyerSellerContactResponseTimeMetrics（平均小时、24 小时内、超 24 小时、未回复）。
 * 导入中心把文件展开为“路径, 值”两列；这里按站点拆分并去掉数组序号，一份报告一个快照日（各指标报告期截止日的最大值）。
 * 批次标签 = 店铺编码；报告里没有日期时写成 店铺@YYYY-MM-DD 指定快照日。
 */
export const accountHealthImporter: Importer = {
  code: 'sp_account_health',
  name: '账户健康 / 卖家绩效报告（亚马逊）',
  module: 'l2_cs',
  table: 'l2_cs.health_metrics',
  description:
    '亚马逊卖家绩效报告：V2 为 JSON（SP-API GET_V2_SELLER_PERFORMANCE_REPORT：ODR、A-to-Z、拒付、差评、迟发、取消、有效追踪、政策违规），V1 为 XML（GET_V1_SELLER_PERFORMANCE_REPORT：买家消息回复时效）。直接上传 .json / .xml 原文件；批次标签填店铺编码（报告里没有日期时写 店铺@YYYY-MM-DD）',
  expectedHeaders: ['path', 'value'],
  requiredHeaders: ['path', 'value'],
  columns: ['shop', 'marketplace', 'source', 'snap_date', 'metric', 'num_value', 'text_value', 'range_from', 'range_to'],
  columnLabels: ['店铺', '站点', '报告', '快照日', '指标路径', '数值', '文本', '报告期起', '报告期止'],
  labelMeaning: '店铺编码（如 玩具店-US；报告无日期时写 玩具店-US@2026-11-30）',
  parse(aoa, ctx) {
    const issues = emptyIssues();
    const [labelShop, labelDate] = (ctx.label ?? '').split('@').map((s) => s.trim());
    if (!labelShop) return fail(NEED_SHOP, issues);
    if (labelDate && !DATE_RE.test(labelDate)) return fail('批次标签里的快照日应为 YYYY-MM-DD（如 玩具店-US@2026-11-30）', issues);
    const head = (aoa[0] ?? []).map((c) => str(c).toLowerCase());
    if (head[0] !== 'path' || head[1] !== 'value') return fail('请直接上传亚马逊原始的 .json（V2）或 .xml（V1）报告文件', issues);
    const leaves = aoa.slice(1).map((r) => [str(r[0]), r[1] == null ? '' : r[1]] as [string, Cell]).filter(([p]) => p);
    if (!leaves.length) return fail('报告里没有数据', issues);
    const source = leaves[0][0].startsWith('$') ? 'V2' : 'V1';

    // 站点：V2 按 performanceMetrics[i] / accountStatuses[i] 分组；V1 取任意 marketplaceId / marketplace 叶子（没有则为空）
    const groupRe = /^\$\.(performanceMetrics|accountStatuses)\[(\d+)\]\.(.+)$/;
    const market = new Map<string, string>();
    for (const [p, v] of leaves) {
      const m = groupRe.exec(p);
      if (m && m[3] === 'marketplaceId') market.set(`${m[1]}[${m[2]}]`, str(v));
    }
    const v1Market = source === 'V1' ? str(leaves.find(([p]) => /\/(marketplaceId|marketplace)$/i.test(p))?.[1]) : '';

    // 报告期：每个指标组的 reportingDateRange；快照日取所有截止日的最大值
    const ranges = new Map<string, { from: string | null; to: string | null }>();
    let snap = labelDate || '';
    for (const [p, v] of leaves) {
      const m = /^(.*)[./]reportingDateRange[./](reportingDateFrom|reportingDateTo)$/.exec(p);
      const d = parseReportDate(v);
      if (m && d) {
        const r = ranges.get(m[1]) ?? { from: null, to: null };
        if (m[2] === 'reportingDateFrom') r.from = d;
        else r.to = d;
        ranges.set(m[1], r);
        if (!labelDate && m[2] === 'reportingDateTo' && d > snap) snap = d;
      } else if (!labelDate && source === 'V1' && /date$/i.test(p) && d && DATE_RE.test(str(v)) && d > snap) snap = d;
    }
    if (!snap) return fail('报告里找不到报告期截止日：请在批次标签写成 店铺@YYYY-MM-DD 指定快照日', issues);

    const rows: ParsedRow[] = [];
    const seen = new Set<string>();
    for (const [p, v] of leaves) {
      if (/reportingDateRange/.test(p)) continue;
      let marketplace = v1Market;
      let metric = p.replace(/^\/[^/]+\//, '');
      const m = groupRe.exec(p);
      if (m) {
        if (m[3] === 'marketplaceId') continue;
        marketplace = market.get(`${m[1]}[${m[2]}]`) ?? '';
        metric = m[1] === 'accountStatuses' ? `accountStatus.${m[3]}` : m[3];
      } else if (source === 'V2') metric = p.replace(/^\$\./, '');
      // 最近的上级指标组的报告期
      let range: { from: string | null; to: string | null } | undefined;
      for (let k = p; !range && k.length; k = k.replace(/[./][^./]*$/, '')) {
        range = ranges.get(k);
        if (!/[./]/.test(k)) break;
      }
      const raw = str(v);
      const n = typeof v === 'number' ? v : /^-?\d+(\.\d+)?([eE]-?\d+)?$/.test(raw) ? Number(raw) : null;
      const fp = fnv1a64(['ah', labelShop, marketplace, source, snap, metric]);
      if (seen.has(fp)) {
        issues.fileDuplicates++;
        continue;
      }
      seen.add(fp);
      rows.push({
        fp,
        period: snap.slice(0, 7),
        scope: labelShop,
        values: [labelShop, marketplace, source, snap, metric, n, n == null ? raw : '', range?.from ?? null, range?.to ?? null],
      });
    }
    return { rows, issues, periods: [snap.slice(0, 7)], scopes: [labelShop] };
  },
};

// ───────────────────────── 账户健康（领星店铺绩效导出，过渡来源） ─────────────────────────

type LxH = '店铺' | '账户状况评级' | '账户状况分数' | 'FBM订单缺陷率' | 'FBA订单缺陷率' | '发票缺陷率' | '政策合规性' | '迟发率' | '预配送取消率' | '有效追踪率' | '准时交货率' | '报表日期' | '更新时间';
const LX_ALL: LxH[] = ['店铺', '账户状况评级', '账户状况分数', 'FBM订单缺陷率', 'FBA订单缺陷率', '发票缺陷率', '政策合规性', '迟发率', '预配送取消率', '有效追踪率', '准时交货率', '报表日期', '更新时间'];
const LX_SPEC: HeaderSpec<LxH> = {
  columns: LX_ALL,
  required: ['店铺', '报表日期'],
  aliases: [['店铺名称', '店铺'], ['账户状况评级（AHR）', '账户状况评级'], ['AHR', '账户状况评级'], ['日期', '报表日期']],
};
/** 领星列 → 与 SP-API V2 报告一致的指标路径（看板与考核只认指标路径，来源可互换） */
const LX_METRIC: [LxH, string, 'text' | 'num'][] = [
  ['账户状况评级', 'accountHealthRating.accountHealthRatingStatus', 'text'],
  ['账户状况分数', 'accountHealthRating.ahrScore', 'num'],
  ['FBM订单缺陷率', 'orderDefectRate.mfn.rate', 'num'],
  ['FBA订单缺陷率', 'orderDefectRate.afn.rate', 'num'],
  ['发票缺陷率', 'invoiceDefectRate.rate', 'num'],
  ['政策合规性', 'policyCompliance.defectsCount', 'num'],
  ['迟发率', 'lateShipmentRate.rate', 'num'],
  ['预配送取消率', 'preFulfillmentCancellationRate.rate', 'num'],
  ['有效追踪率', 'validTrackingRate.rate', 'num'],
  ['准时交货率', 'onTimeDeliveryRate.rate', 'num'],
];

/**
 * 领星「店铺绩效」导出（过渡来源，SP-API 连接器上线前使用）：一行一个店铺 × 站点，账户状况评级与分数、FBA / FBM 订单缺陷率、发票缺陷率、
 * 政策合规（违规数）、迟发、预配送取消、有效追踪、准时交货、报表日期。“-” 表示该站点不适用，不入库。
 * 写入与 SP-API 账户健康同一张表（来源 LX），指标路径与 V2 一致；领星导出没有订单数、A-to-Z / 差评计数和消息回复时效，这几项仍需 SP-API 报告。
 * 店铺取文件里的店铺列，站点取店铺名末尾的站点代码（如 -US）。
 */
export const lxShopHealthImporter: Importer = {
  code: 'lx_shop_health',
  name: '店铺绩效（领星导出）',
  module: 'l2_cs',
  table: 'l2_cs.health_metrics',
  description:
    '领星「店铺绩效」导出（.xlsx / .csv）：店铺、账户状况评级 / 分数、FBM / FBA 订单缺陷率、发票缺陷率、政策合规性、迟发率、预配送取消率、有效追踪率、准时交货率、报表日期。一行一个店铺 × 站点，不需要批次标签；与 SP-API 账户健康同表，订单数、A-to-Z、差评计数与回复时效需 SP-API 报告补充',
  expectedHeaders: LX_ALL.filter((c) => c !== '更新时间'),
  requiredHeaders: ['店铺', '报表日期'],
  columns: ['shop', 'marketplace', 'source', 'snap_date', 'metric', 'num_value', 'text_value', 'range_from', 'range_to'],
  columnLabels: ['店铺', '站点', '报告', '快照日', '指标路径', '数值', '文本', '报告期起', '报告期止'],
  labelMeaning: '不需要（店铺取文件中的“店铺”列）',
  parse(aoa) {
    const issues = emptyIssues();
    if (!aoa.length) return fail('文件为空', issues);
    const { row: hdr, map } = locateHeader(LX_SPEC, aoa);
    issues.unknown = map.unknown;
    issues.missing = map.missing.filter((c) => c !== '更新时间');
    if (map.requiredMissing.length) return fail(`缺少关键列：${map.requiredMissing.join('、')}`, issues);
    const get = (arr: Cell[], c: LxH) => (map.index[c] == null ? null : (arr[map.index[c]!] ?? null));
    const rows: ParsedRow[] = [];
    const seen = new Set<string>();
    for (let r = hdr + 1; r < aoa.length; r++) {
      const arr = aoa[r] ?? [];
      if (arr.every((c) => c == null || String(c).trim() === '')) continue;
      const line = r + 1;
      const shop = str(get(arr, '店铺'));
      if (!shop) continue;
      const day = parseReportDate(get(arr, '报表日期'));
      if (!day) {
        issues.badDate.push({ line, raw: str(get(arr, '报表日期')) });
        continue;
      }
      const market = /-([A-Z]{2})$/.exec(shop)?.[1] ?? '';
      for (const [col, metric, kind] of LX_METRIC) {
        const raw = get(arr, col);
        const t = str(raw);
        if (!t || t === '-' || t === '—' || t === '--') continue;
        let num: number | null = null;
        if (kind === 'num') {
          const p = parseNumber(raw);
          if (p.bad) {
            issues.badNumber.push({ line, column: col, raw: t });
            continue;
          }
          num = Math.round(p.v * 1e8) / 1e8; // 百分比 ÷ 100 的浮点误差
        }
        const fp = fnv1a64(['ah', shop, market, 'LX', day, metric]);
        if (seen.has(fp)) {
          issues.fileDuplicates++;
          continue;
        }
        seen.add(fp);
        rows.push({ fp, period: day.slice(0, 7), scope: shop, values: [shop, market, 'LX', day, metric, num, kind === 'text' ? t : '', null, null] });
      }
    }
    if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个数值单元格无法解析，已跳过`);
    if (issues.badDate.length) issues.warnings.push(`${issues.badDate.length} 行报表日期无法识别，已跳过`);
    return { rows, issues, periods: [...new Set(rows.map((x) => x.period))].sort(), scopes: [...new Set(rows.map((x) => x.scope))] };
  },
};

export const CS_IMPORTERS = [feedbackImporter, fbaReturnsImporter, mfnReturnsImporter, accountHealthImporter, lxShopHealthImporter];
