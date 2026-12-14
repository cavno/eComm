import { NUM_COLUMNS } from '../sales/columns';
import { AMOUNT_COLUMNS, AMOUNT_DB } from './settlement.importer';

export const SETTLEMENT_SETTINGS = 'settlement_settings';
/** 归类结果里的两个特殊项：回款（转账到银行卡，不进费用项）与忽略（代收代缴的税等） */
export const PAYOUT_ITEM = '回款';
export const IGNORE_ITEM = '忽略';
export const UNCLASSIFIED = '未分类';

/** 可参与归类的数值列（事实表列名）：数量 + 15 个金额列（total 是行合计，只做完整性校验） */
export const TXN_COLUMNS = ['quantity', ...AMOUNT_COLUMNS.filter((c) => c !== 'total').map((c) => AMOUNT_DB[c])];
export const TXN_COLUMN_LABEL: Record<string, string> = {
  quantity: 'quantity',
  ...Object.fromEntries(AMOUNT_COLUMNS.map((c) => [AMOUNT_DB[c], c])),
};
const SALES_ITEMS = NUM_COLUMNS.map(([h]) => h as string);
const QTY_ITEMS = new Set(['销量', '退款量', '补（换）货量', '多渠道销量']);

/**
 * 归类规则：交易类型（type）、描述（description）、数值列（column）三者匹配时归入 item。
 * type / desc 是不区分大小写的正则；column 省略表示该行所有未被前面规则认领的数值列。自上而下，第一条命中的规则生效。
 */
export interface SettlementRule {
  type: string;
  desc?: string;
  column?: string;
  item: string;
}

export interface SettlementSettings {
  /** 销售明细（42 列）的记账币种 */
  report_currency: string;
  /** 汇率：1 单位外币 = rate 记账币种；period 省略为默认，按月可覆盖 */
  fx: { currency: string; period?: string; rate: number }[];
  /** 商城 → 币种（报告的 marketplace 列）；店铺未在 shop_currency 指定时按其交易最多的商城判断 */
  marketplace_currency: Record<string, string>;
  shop_currency: Record<string, string>;
  default_currency: string;
  /** 差异容差：|差额| ≤ max(abs, rel × 较大一边的绝对值) 视为一致（汇率与四舍五入误差） */
  tolerance: { abs: number; rel: number };
  /** 不参与归类的列（代收代缴的税） */
  ignore_columns: string[];
  /** 参与对账的 42 列费用项 */
  items: string[];
  rules: SettlementRule[];
  /** 逐单计提台账：发货后超过 overdue_days 天仍未结算算“超期”；未结算订单按近 lookback_days 天同 MSKU 已结算订单的单件净额估计，没有时按发货金额 × default_net_rate */
  accrual?: AccrualSettings;
  /**
   * FBA 赔偿：退款后买家未退货、也没有赔偿的订单，退款满 claim_after_days 天进入“可申请”，超过 claim_until_days 天视为过期；
   * 赔偿与结算交易按 MSKU + 金额匹配，结算过账允许比批准日晚 post_lag_days 天。缺省按美国站 60–120 天（以卖家后台政策为准）。
   */
  reimbursement?: ReimbursementSettings;
}

export interface ReimbursementSettings {
  claim_after_days: number;
  claim_until_days: number;
  post_lag_days: number;
}
export const DEFAULT_REIMBURSEMENT: ReimbursementSettings = { claim_after_days: 60, claim_until_days: 120, post_lag_days: 30 };

export interface AccrualSettings {
  overdue_days: number;
  lookback_days: number;
  default_net_rate: number;
}
export const DEFAULT_ACCRUAL: AccrualSettings = { overdue_days: 14, lookback_days: 60, default_net_rate: 0.6 };

const TAX_COLUMNS = ['product_sales_tax', 'shipping_credits_tax', 'giftwrap_credits_tax', 'regulatory_fee_tax', 'promo_rebates_tax', 'withheld_tax'];

export const DEFAULT_SETTLEMENT_SETTINGS: SettlementSettings = {
  report_currency: 'CNY',
  fx: [
    { currency: 'USD', rate: 7.1 },
    { currency: 'CAD', rate: 5.1 },
    { currency: 'GBP', rate: 9.0 },
    { currency: 'EUR', rate: 7.7 },
    { currency: 'JPY', rate: 0.047 },
  ],
  marketplace_currency: { 'amazon.com': 'USD', 'amazon.ca': 'CAD', 'amazon.co.uk': 'GBP', 'amazon.de': 'EUR', 'amazon.fr': 'EUR', 'amazon.it': 'EUR', 'amazon.es': 'EUR', 'amazon.co.jp': 'JPY' },
  shop_currency: {},
  default_currency: 'USD',
  tolerance: { abs: 20, rel: 0.003 },
  ignore_columns: TAX_COLUMNS,
  items: ['销量', '销售额', '买家运费', '促销折扣', '退款金额', '退款量', '其它收入', 'FBA库存赔偿', '平台费', 'FBA发货费', '其他订单费用', '月仓储', '长期仓储', 'FBA销毁费', 'FBA移除费', '其他仓储费', '广告费', '推广费', '调整费', '平台其他费', '入库配置费'],
  accrual: DEFAULT_ACCRUAL,
  reimbursement: DEFAULT_REIMBURSEMENT,
  rules: [
    { type: '^transfer$', item: PAYOUT_ITEM },
    { type: '^order$', column: 'quantity', item: '销量' },
    { type: '^order$', column: 'product_sales', item: '销售额' },
    { type: '^order$', column: 'shipping_credits', item: '买家运费' },
    { type: '^order$', column: 'promo_rebates', item: '促销折扣' },
    { type: '^order$', column: 'selling_fees', item: '平台费' },
    { type: '^order$', column: 'fba_fees', item: 'FBA发货费' },
    { type: '^order$', column: 'other_txn_fees', item: '其他订单费用' },
    { type: '^order$', column: 'regulatory_fee', item: '平台其他费' },
    { type: '^order$', item: '其它收入' },
    { type: '^refund$', column: 'quantity', item: '退款量' },
    { type: '^refund$', column: 'selling_fees', item: '平台费' },
    { type: '^refund$', column: 'fba_fees', item: 'FBA发货费' },
    { type: '^refund$', column: 'other_txn_fees', item: '其他订单费用' },
    { type: '^refund$', item: '退款金额' },
    { type: 'fba inventory fee', desc: 'long[- ]?term', item: '长期仓储' },
    { type: 'fba inventory fee', desc: 'storage', item: '月仓储' },
    { type: 'fba inventory fee', desc: 'disposal', item: 'FBA销毁费' },
    { type: 'fba inventory fee', desc: 'removal', item: 'FBA移除费' },
    { type: 'fba inventory fee', desc: 'placement', item: '入库配置费' },
    { type: 'fba inventory fee', item: '其他仓储费' },
    { type: 'service ?fee|amazon fees', desc: 'advertis', item: '广告费' },
    { type: 'service ?fee|amazon fees|deal fee|coupon', desc: 'coupon|deal|vine|promotion', item: '推广费' },
    { type: 'service ?fee|amazon fees', item: '平台其他费' },
    { type: '^adjustment$', desc: 'reimburse', item: 'FBA库存赔偿' },
    { type: '^adjustment$|chargeback|a-to-z|safe-t|fee adjustment', item: '调整费' },
    // 结算报告 Flat File V2：费用名直接写在交易类型（或分项 / other-fee-reason-description）里
    { type: 'reserve', item: IGNORE_ITEM },
    { type: 'advertis', item: '广告费' },
    { type: 'coupon|lightning ?deal|deal ?fee|vine|promotion ?fee', item: '推广费' },
    { type: 'long[- ]?term', item: '长期仓储' },
    { type: 'storage', item: '月仓储' },
    { type: 'disposal', item: 'FBA销毁费' },
    { type: 'removal', item: 'FBA移除费' },
    { type: 'placement|inbound', item: '入库配置费' },
    { type: 'reimburse', item: 'FBA库存赔偿' },
    { type: '.', desc: 'reimburse|warehouse_(lost|damage)|missing_from_inbound|customer_return|compensated', item: 'FBA库存赔偿' },
    { type: 'subscription', item: '平台其他费' },
  ],
};

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const reOk = (s: unknown) => {
  if (typeof s !== 'string' || !s) return false;
  try {
    new RegExp(s, 'i');
    return true;
  } catch {
    return false;
  }
};

export function validateSettlementSettings(raw: unknown): string[] {
  const p = (raw ?? {}) as Partial<SettlementSettings>;
  const e: string[] = [];
  if (typeof p.report_currency !== 'string' || !/^[A-Z]{3}$/.test(p.report_currency)) e.push('report_currency 应为 3 位币种代码（如 CNY）');
  if (typeof p.default_currency !== 'string' || !/^[A-Z]{3}$/.test(p.default_currency)) e.push('default_currency 应为 3 位币种代码（如 USD）');
  if (!Array.isArray(p.fx) || !p.fx.length) e.push('fx 至少要有一条汇率');
  else
    p.fx.forEach((f, i) => {
      if (!f || typeof f.currency !== 'string' || !/^[A-Z]{3}$/.test(f.currency)) e.push(`fx[${i}].currency 应为 3 位币种代码`);
      if (!isNum(f?.rate) || f.rate <= 0) e.push(`fx[${i}].rate 应大于 0`);
      if (f?.period != null && !/^\d{4}-\d{2}$/.test(f.period)) e.push(`fx[${i}].period 应为 YYYY-MM`);
    });
  if (p.fx && p.default_currency && p.report_currency !== p.default_currency && !p.fx.some((f) => f.currency === p.default_currency && f.period == null))
    e.push(`fx 缺少默认币种 ${p.default_currency} 的默认汇率（不带 period）`);
  for (const k of ['marketplace_currency', 'shop_currency'] as const) {
    const m = p[k];
    if (m == null || typeof m !== 'object' || Array.isArray(m)) e.push(`${k} 应为对象`);
    else for (const [a, c] of Object.entries(m)) if (typeof c !== 'string' || !/^[A-Z]{3}$/.test(c)) e.push(`${k}.${a} 应为 3 位币种代码`);
  }
  const t = p.tolerance;
  if (!t || !isNum(t.abs) || t.abs < 0 || !isNum(t.rel) || t.rel < 0 || t.rel > 0.05) e.push('tolerance 应为 { abs ≥ 0, rel ∈ [0, 0.05] }');
  if (!Array.isArray(p.ignore_columns) || p.ignore_columns.some((c) => !TXN_COLUMNS.includes(c))) e.push(`ignore_columns 只能是这些列：${TXN_COLUMNS.join('、')}`);
  if (!Array.isArray(p.items) || !p.items.length || p.items.some((x) => !SALES_ITEMS.includes(x))) e.push('items 应为 42 列销售明细里的数值列名');
  if (p.accrual != null) {
    const a = p.accrual;
    if (!Number.isInteger(a.overdue_days) || a.overdue_days < 1 || a.overdue_days > 90) e.push('accrual.overdue_days 应为 1–90 的整数');
    if (!Number.isInteger(a.lookback_days) || a.lookback_days < 7 || a.lookback_days > 365) e.push('accrual.lookback_days 应为 7–365 的整数');
    if (!isNum(a.default_net_rate) || a.default_net_rate <= 0 || a.default_net_rate > 1) e.push('accrual.default_net_rate 应在 (0, 1]');
  }
  if (p.reimbursement != null) {
    const r = p.reimbursement;
    if (!Number.isInteger(r.claim_after_days) || r.claim_after_days < 1 || r.claim_after_days > 365) e.push('reimbursement.claim_after_days 应为 1–365 的整数');
    if (!Number.isInteger(r.claim_until_days) || r.claim_until_days <= r.claim_after_days || r.claim_until_days > 730) e.push('reimbursement.claim_until_days 应大于 claim_after_days、不超过 730');
    if (!Number.isInteger(r.post_lag_days) || r.post_lag_days < 0 || r.post_lag_days > 90) e.push('reimbursement.post_lag_days 应为 0–90 的整数');
  }
  if (!Array.isArray(p.rules) || !p.rules.length) e.push('rules 至少要有一条');
  else
    p.rules.forEach((r, i) => {
      if (!r || !reOk(r.type)) e.push(`rules[${i}].type 应为有效的正则`);
      if (r?.desc != null && !reOk(r.desc)) e.push(`rules[${i}].desc 应为有效的正则`);
      if (r?.column != null && !TXN_COLUMNS.includes(r.column)) e.push(`rules[${i}].column 不是交易明细的数值列：${r.column}`);
      const items = [...SALES_ITEMS, PAYOUT_ITEM, IGNORE_ITEM];
      if (!r || !items.includes(r.item)) e.push(`rules[${i}].item 应为 42 列数值列名、${PAYOUT_ITEM} 或 ${IGNORE_ITEM}`);
      else if (r.column === 'quantity' && !QTY_ITEMS.has(r.item) && r.item !== IGNORE_ITEM) e.push(`rules[${i}]：quantity 只能归入数量列（销量 / 退款量等）`);
      else if (r.column && r.column !== 'quantity' && TXN_COLUMNS.includes(r.column) && QTY_ITEMS.has(r.item)) e.push(`rules[${i}]：金额列不能归入数量列 ${r.item}`);
    });
  return e;
}

/** 编译后的规则：对 (type, description, column) 给出费用项；数量列只归入数量项，金额列只归入金额项。 */
export function compileRules(s: SettlementSettings) {
  const rules = s.rules.map((r) => ({ type: new RegExp(r.type, 'i'), desc: r.desc ? new RegExp(r.desc, 'i') : null, column: r.column ?? null, item: r.item }));
  const ignore = new Set(s.ignore_columns);
  const cache = new Map<string, string | null>();
  return (type: string, desc: string, column: string): string | null => {
    if (ignore.has(column)) return IGNORE_ITEM;
    const k = `${type}\u0001${desc}\u0001${column}`;
    if (cache.has(k)) return cache.get(k)!;
    let hit: string | null = null;
    for (const r of rules) {
      if (r.column && r.column !== column) continue;
      if (!r.type.test(type) || (r.desc && !r.desc.test(desc))) continue;
      // 不带列的兜底规则：数量列只能落到数量项（或回款 / 忽略），金额列不能落到数量项
      if (!r.column && column === 'quantity' && !QTY_ITEMS.has(r.item) && r.item !== PAYOUT_ITEM) continue;
      if (!r.column && column !== 'quantity' && QTY_ITEMS.has(r.item)) continue;
      hit = column === 'quantity' && r.item === PAYOUT_ITEM ? IGNORE_ITEM : r.item;
      break;
    }
    // 非订单 / 退款行的数量（如库存费行的件数）没有对应项，不算未分类
    if (hit == null && column === 'quantity') hit = IGNORE_ITEM;
    cache.set(k, hit);
    return hit;
  };
}

/** 汇率：先找币种 + 月份，再找币种默认；记账币种为 1。 */
export function fxRate(s: SettlementSettings, currency: string, period: string): number | null {
  if (currency === s.report_currency) return 1;
  return s.fx.find((f) => f.currency === currency && f.period === period)?.rate ?? s.fx.find((f) => f.currency === currency && f.period == null)?.rate ?? null;
}

export function withinTolerance(s: SettlementSettings, a: number, b: number) {
  return Math.abs(a - b) <= Math.max(s.tolerance.abs, s.tolerance.rel * Math.max(Math.abs(a), Math.abs(b))) + 1e-9;
}

export const isQtyItem = (item: string) => QTY_ITEMS.has(item);
