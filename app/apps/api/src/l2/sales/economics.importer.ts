import { emptyIssues, Importer, ParsedRow, ParseResult } from '../../platform/ingest/importer';
import { fnv1a64 } from '../../platform/ingest/normalize';
import { Cell, unflattenJson } from '../../platform/ingest/parse';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const s = (v: unknown) => (v == null ? '' : String(v).trim());
const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : Number(s(v));
  return Number.isFinite(n) ? n : 0;
};
const day = (v: unknown) => /^(\d{4}-\d{2}-\d{2})/.exec(s(v))?.[1] ?? null;
const r4 = (x: number) => Math.round(x * 10000) / 10000;
const fail = (fatal: string): ParseResult => ({ fatal, rows: [], issues: emptyIssues(), periods: [], scopes: [] });

/** Amount（{ amount, currencyCode }）→ 金额与币种 */
const amount = (v: unknown) => ({ amount: num(obj(v).amount), currency: s(obj(v).currencyCode) });
/** AggregatedDetail：优先 totalAmount（含税与促销），没有时取 amount */
const detail = (v: unknown) => {
  const d = obj(v);
  return amount(d.totalAmount ?? d.amount);
};

/**
 * Data Kiosk 经济数据（SP-API Analytics_Economics_2024_03_15 的 economics 查询结果，JSON Lines，每行一条 MSKU × 日期段）。
 * 取销售（下单件数、退款件数、下单销售额、退款额）、各类费用（feeTypeName → charges[].aggregatedDetail）与广告（adTypeName → charge）。
 * 用途：重建销售明细时，把结算报告里不带 MSKU 的账户级费用（广告、月仓储等）按这里的 MSKU 金额分摊；不直接作为销售额来源（经济数据按下单日、结算口径按过账日）。
 * 批次标签 = 店铺编码。查询建议 aggregateBy: { productId: MSKU, date: RANGE }、每次查一个自然月内的区间（date: MONTH 会把月中的结束日退到上月末，当月累计查不到）。连接器即如此。
 */
export const economicsImporter: Importer = {
  code: 'sp_economics',
  name: 'Data Kiosk 经济数据（亚马逊）',
  module: 'l2_sales',
  table: 'l2_sales.economics',
  description:
    'SP-API Data Kiosk Analytics_Economics_2024_03_15 查询结果（.jsonl，每行一条 MSKU × 日期段；也接受 .json 数组）：下单 / 退款件数与金额、各类费用、广告花费、净收入。批次标签填店铺编码。重建销售明细时作为广告、仓储等账户级费用分摊到 MSKU 的依据',
  expectedHeaders: ['path', 'value'],
  requiredHeaders: ['path', 'value'],
  columns: [
    'shop', 'marketplace_id', 'start_date', 'end_date', 'msku', 'child_asin', 'parent_asin', 'fnsku', 'currency', 'units_ordered', 'units_refunded',
    'ordered_sales', 'refunded_sales', 'net_sales', 'fees', 'ads', 'fee_total', 'ad_total', 'net_proceeds',
  ],
  columnLabels: ['店铺', '站点 ID', '起', '止', 'MSKU', '子 ASIN', '父 ASIN', 'FNSKU', '币种', '下单件数', '退款件数', '下单销售额', '退款额', '净销售额', '费用', '广告', '费用合计', '广告合计', '净收入'],
  labelMeaning: '店铺编码（如 玩具店-US）',
  parse(aoa: Cell[][], ctx) {
    const shop = (ctx.label ?? '').trim();
    if (!shop) return fail('请在批次标签填写店铺编码（如 玩具店-US）');
    if (!aoa.some((r) => typeof r?.[0] === 'string' && (r[0] as string).startsWith('$'))) return fail('请上传 Data Kiosk 查询结果的 .jsonl 原文件');
    const root = unflattenJson(aoa);
    // 兼容：JSON Lines（数组）、单条、以及带 data.analytics_economics_2024_03_15.economics 外壳的 GraphQL 响应
    const unwrap = (x: unknown): unknown[] => {
      const o = obj(x);
      const inner = obj(obj(o.data).analytics_economics_2024_03_15).economics ?? obj(o.analytics_economics_2024_03_15).economics ?? o.economics;
      return inner != null ? arr(inner) : [x];
    };
    const list = (Array.isArray(root) ? root : [root]).flatMap(unwrap).map(obj);
    const issues = emptyIssues();
    const rows: ParsedRow[] = [];
    const seen = new Set<string>();
    let noMsku = 0;
    for (const [i, e] of list.entries()) {
      const from = day(e.startDate);
      const to = day(e.endDate);
      if (!from || !to) {
        issues.badDate.push({ line: i + 1, raw: `${s(e.startDate)} ~ ${s(e.endDate)}` });
        continue;
      }
      const msku = s(e.msku);
      if (!msku) noMsku++;
      const sales = obj(e.sales);
      const ordered = amount(sales.orderedProductSales);
      const refunded = amount(sales.refundedProductSales);
      const net = amount(sales.netProductSales);
      const fees = new Map<string, number>();
      let currency = ordered.currency || net.currency;
      for (const f of arr(e.fees).map(obj)) {
        const type = s(f.feeTypeName) || '未命名费用';
        // charges（当前字段）或已弃用的 charge
        const charges = f.charges != null ? arr(f.charges) : f.charge != null ? [f.charge] : [];
        for (const c of charges.map(obj)) {
          const a = detail(c.aggregatedDetail);
          if (!currency) currency = a.currency;
          fees.set(type, (fees.get(type) ?? 0) + a.amount);
        }
      }
      const ads = new Map<string, number>();
      for (const a of arr(e.ads).map(obj)) {
        const type = s(a.adTypeName) || '广告';
        const d = detail(obj(a.charge).aggregatedDetail ?? a.charge);
        ads.set(type, (ads.get(type) ?? 0) + d.amount);
      }
      const feeList = [...fees].map(([type, v]) => ({ type, amount: r4(v) }));
      const adList = [...ads].map(([type, v]) => ({ type, amount: r4(v) }));
      const mk = s(e.marketplaceId);
      const fp = fnv1a64(['econ', shop, mk, msku, s(e.childAsin), s(e.parentAsin), from, to]);
      if (seen.has(fp)) {
        issues.fileDuplicates++;
        continue;
      }
      seen.add(fp);
      const np = obj(e.netProceeds).total;
      rows.push({
        fp,
        period: from.slice(0, 7),
        scope: shop,
        values: [
          shop, mk, from, to, msku, s(e.childAsin), s(e.parentAsin), s(e.fnsku), currency, num(sales.unitsOrdered), num(sales.unitsRefunded),
          ordered.amount, refunded.amount, net.amount || ordered.amount - refunded.amount, JSON.stringify(feeList), JSON.stringify(adList),
          r4(feeList.reduce((t, x) => t + x.amount, 0)), r4(adList.reduce((t, x) => t + x.amount, 0)), np == null ? null : amount(np).amount,
        ],
      });
    }
    if (!rows.length && !issues.badDate.length) return fail('文件里没有 economics 记录，请确认是 Analytics_Economics_2024_03_15 的查询结果');
    if (noMsku) issues.warnings.push(`${noMsku} 条没有 MSKU（查询的 productId 聚合不是 MSKU），这些记录不能用于按 MSKU 分摊`);
    const cross = rows.filter((r) => String(r.values[2]).slice(0, 7) !== String(r.values[3]).slice(0, 7)).length;
    if (cross) issues.warnings.push(`${cross} 条日期段跨月，按起始日归月；分摊依据建议每次查一个自然月内的区间（date: RANGE）`);
    return { rows, issues, periods: [...new Set(rows.map((r) => r.period))].sort(), scopes: [shop] };
  },
};
