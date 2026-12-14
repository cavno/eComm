import { Importer } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, parseNumber } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';
import { kebab, table } from '../cs/cs.importers';
import { parseTxnTime } from './settlement.importer';

const str = (v: Cell | undefined | null) => (v == null ? '' : v instanceof Date ? v.toISOString() : String(v).trim());

const COLS = [
  'approval-date', 'reimbursement-id', 'case-id', 'amazon-order-id', 'reason', 'sku', 'fnsku', 'asin', 'product-name', 'condition', 'currency-unit',
  'amount-per-unit', 'amount-total', 'quantity-reimbursed-cash', 'quantity-reimbursed-inventory', 'quantity-reimbursed-total',
  'original-reimbursement-id', 'original-reimbursement-type',
] as const;
type H = (typeof COLS)[number];
const USED = COLS.filter((c) => c !== 'product-name');
const SPEC: HeaderSpec<H> = {
  columns: COLS,
  required: ['approval-date', 'reimbursement-id', 'amount-total'],
  aliases: [['批准日期', 'approval-date'], ['赔偿编号', 'reimbursement-id'], ['原因', 'reason'], ['总金额', 'amount-total'], ['msku', 'sku']],
  custom: kebab(COLS),
};

/**
 * FBA 赔偿报告（SP-API GET_FBA_REIMBURSEMENTS_DATA，Seller Central「付款 → 赔偿」下载同格式，制表符）→ l2_finance.reimbursements。
 * 一行一笔赔偿：原因（Lost_Warehouse / Damaged_Warehouse / CustomerReturn …）、现金金额与件数、库存赔偿件数、关联订单与案例号。
 * 冲回（Reimbursement_Reversal）金额为负，带原赔偿编号。批次标签 = 店铺编码；期间 = 批准月。
 */
export const reimbursementImporter: Importer = {
  code: 'sp_reimbursements',
  name: 'FBA 赔偿报告（亚马逊）',
  module: 'l2_finance',
  table: 'l2_finance.reimbursements',
  description:
    '亚马逊 FBA 赔偿报告（SP-API GET_FBA_REIMBURSEMENTS_DATA，制表符 .txt / .csv / .xlsx）：批准日期、赔偿编号、案例号、订单号、原因、MSKU、现金金额与件数、库存赔偿件数、冲回的原赔偿编号。批次标签填店铺编码；重复下载的时间窗靠行指纹去重',
  expectedHeaders: [...COLS],
  requiredHeaders: ['approval-date', 'reimbursement-id', 'amount-total'],
  columns: [
    'shop', 'approval_at', 'approval_date', 'reimbursement_id', 'case_id', 'order_id', 'reason', 'msku', 'fnsku', 'asin', 'condition', 'currency',
    'amount_per_unit', 'amount_total', 'qty_cash', 'qty_inventory', 'qty_total', 'original_id', 'original_type',
  ],
  columnLabels: ['店铺', '批准时间', '批准日', '赔偿编号', '案例号', '订单号', '原因', 'MSKU', 'FNSKU', 'ASIN', '状况', '币种', '单件金额', '总金额', '现金件数', '库存件数', '合计件数', '原赔偿编号', '原赔偿类型'],
  labelMeaning: '店铺编码（报告按店铺账号下载，如 玩具店-US）',
  parse(aoa, ctx) {
    const shop = (ctx.label ?? '').trim();
    if (!shop) return { fatal: '请在批次标签填写店铺编码（报告按店铺账号下载，如 玩具店-US）', rows: [], issues: { unknown: [], missing: [], badDate: [], badNumber: [], fileDuplicates: 0, merged: 0, warnings: [] }, periods: [], scopes: [] };
    return table(aoa, SPEC, USED, (get, arr, line, issues) => {
      const t = parseTxnTime(get(arr, 'approval-date'));
      if (!t) {
        issues.badDate.push({ line, raw: str(get(arr, 'approval-date')) });
        return null;
      }
      const id = str(get(arr, 'reimbursement-id'));
      if (!id) return null;
      const n = (c: H) => {
        const p = parseNumber(get(arr, c));
        if (p.bad) issues.badNumber.push({ line, column: c, raw: str(get(arr, c)) });
        return p.v;
      };
      const msku = str(get(arr, 'sku'));
      const fnsku = str(get(arr, 'fnsku'));
      const amount = n('amount-total');
      const cash = Math.round(n('quantity-reimbursed-cash'));
      const inv = Math.round(n('quantity-reimbursed-inventory'));
      const total = get(arr, 'quantity-reimbursed-total') != null && str(get(arr, 'quantity-reimbursed-total')) !== '' ? Math.round(n('quantity-reimbursed-total')) : cash + inv;
      return {
        fp: fnv1a64(['reimb', shop, id, msku, fnsku, String(amount), String(total)]),
        period: t.day.slice(0, 7),
        scope: shop,
        values: [
          shop, t.ts, t.day, id, str(get(arr, 'case-id')), str(get(arr, 'amazon-order-id')), str(get(arr, 'reason')), msku, fnsku, str(get(arr, 'asin')),
          str(get(arr, 'condition')), str(get(arr, 'currency-unit')), n('amount-per-unit'), amount, cash, inv, total,
          str(get(arr, 'original-reimbursement-id')), str(get(arr, 'original-reimbursement-type')),
        ],
      };
    });
  },
};
