import type { PoolClient } from 'pg';
import { Importer } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, parseNumber } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';
import { kebab, parseReportDate, table } from '../cs/cs.importers';

const str = (v: Cell | undefined | null) => (v == null ? '' : v instanceof Date ? v.toISOString() : String(v).trim());

/** 库存规划报告用到的列（官方列名，见 FBA Inventory reports attributes）。 */
const PLAN_COLS = [
  'snapshot-date', 'sku', 'fnsku', 'asin', 'product-name', 'condition', 'available', 'fc-transfer', 'pending-removal-quantity',
  'inv-age-0-to-90-days', 'inv-age-91-to-180-days', 'inv-age-181-to-270-days', 'inv-age-271-to-365-days', 'currency',
  'alert', 'your-price', 'recommended-action', 'sell-through', 'marketplace', 'days-of-supply', 'estimated-excess-quantity',
  'inv-age-0-to-30-days', 'inv-age-31-to-60-days', 'inv-age-61-to-90-days', 'inv-age-181-to-330-days', 'inv-age-331-to-365-days',
  'inv-age-365-plus-days', 'inv-age-366-to-455-days', 'inv-age-456-plus-days', 'estimated-storage-cost-next-month',
  'inbound-quantity', 'inbound-working', 'inbound-shipped', 'inbound-received', 'Total Reserved Quantity', 'unfulfillable-quantity',
  'fba-inventory-level-health-status', 'historical-days-of-supply',
] as const;
type PlanH = (typeof PLAN_COLS)[number];
const PLAN_SPEC: HeaderSpec<PlanH> = {
  columns: PLAN_COLS,
  required: ['snapshot-date', 'sku', 'available'],
  aliases: [['total-reserved-quantity', 'Total Reserved Quantity'], ['reserved-quantity', 'Total Reserved Quantity']],
  custom: kebab(PLAN_COLS),
};

const PLAN_USED: PlanH[] = ['snapshot-date', 'sku', 'fnsku', 'asin', 'available', 'Total Reserved Quantity', 'unfulfillable-quantity', 'inbound-shipped', 'inbound-received', 'inv-age-0-to-30-days', 'inv-age-91-to-180-days', 'inv-age-181-to-270-days', 'estimated-excess-quantity', 'marketplace'];

/** 写入 l2_supply.fba_stock 的列（与领星导出同表；成本、负责人、父 ASIN 写入后按主数据与销售明细补）。 */
const COLS = [
  'snap_date', 'warehouse', 'asin', 'msku', 'fnsku', 'total', 'available', 'sellable', 'reserved', 'inbound', 'unsellable',
  'age_0_30', 'age_31_60', 'age_61_90', 'age_91_180', 'age_181_270', 'age_271_330', 'age_331_365', 'age_365_plus',
  'excess_qty', 'storage_30d', 'sell_through', 'supply_days', 'health', 'alert', 'recommended', 'source', 'shop', 'marketplace', 'currency', 'cost_source',
];

/**
 * FBA 库存规划报告（SP-API GET_FBA_INVENTORY_PLANNING_DATA，Seller Central「库存规划 → 管理库存健康」下载同格式）→ l2_supply.fba_stock（来源 SP）。
 * 一行一个 MSKU × 站点。总库存 = 可售 + 预留 + 不可售（与领星“FBA 总库存”同口径）；在途 = 已发货 + 接收中（不含仍在准备的货件）。
 * 库龄按领星的 8 段落库：181–330 天减去 181–270 天得 271–330 天；365 天以上缺失时用 366–455 与 456 天以上相加。
 * 仓储费（下月预估）保留站点币种。报告不带成本与负责人：写入后按 MSKU 从销售明细最近月份取单位采购 / 头程成本、负责人、分类，
 * 没有时取最近一份领星库存导出；父 ASIN、本地 SKU 取主数据 Listing。批次标签 = 店铺编码。
 */
export const spFbaInventoryImporter: Importer = {
  code: 'sp_fba_inventory',
  name: 'FBA 库存与库龄（亚马逊）',
  module: 'l2_supply',
  table: 'l2_supply.fba_stock',
  description:
    '亚马逊库存规划报告（SP-API GET_FBA_INVENTORY_PLANNING_DATA，制表符 .txt / .csv / .xlsx）：快照日、MSKU、可售 / 预留 / 不可售 / 在途、库龄分段、预计冗余、下月仓储费、售出率、供货天数。批次标签填店铺编码；单位成本与负责人按销售明细补，同一快照日有本来源数据时不再使用领星 FBA 库存导出',
  expectedHeaders: ['snapshot-date', 'sku', 'fnsku', 'asin', 'available', 'Total Reserved Quantity', 'unfulfillable-quantity', 'inbound-shipped', 'inbound-received', 'inv-age-0-to-30-days', 'inv-age-181-to-330-days', 'inv-age-365-plus-days', 'estimated-excess-quantity', 'estimated-storage-cost-next-month', 'marketplace'],
  requiredHeaders: ['snapshot-date', 'sku', 'available'],
  columns: COLS,
  columnLabels: ['快照日期', '仓库', 'ASIN', 'MSKU', 'FNSKU', '总库存', '可用', '可售', '预留', '在途', '不可售', '0-30天', '31-60天', '61-90天', '91-180天', '181-270天', '271-330天', '331-365天', '365天以上', '预计冗余', '下月仓储费', '售出率', '供货天数', '健康度', '预警', '推荐操作', '来源', '店铺', '站点', '币种', '成本来源'],
  labelMeaning: '店铺编码（报告按店铺账号下载，如 玩具店-US）',
  parse(aoa, ctx) {
    const shop = (ctx.label ?? '').trim();
    if (!shop) return { fatal: '请在批次标签填写店铺编码（报告按店铺账号下载，如 玩具店-US）', rows: [], issues: { unknown: [], missing: [], badDate: [], badNumber: [], fileDuplicates: 0, merged: 0, warnings: [] }, periods: [], scopes: [] };
    return table(aoa, PLAN_SPEC, PLAN_USED, (get, arr, line, issues) => {
      const snap = parseReportDate(get(arr, 'snapshot-date'));
      if (!snap) {
        issues.badDate.push({ line, raw: str(get(arr, 'snapshot-date')) });
        return null;
      }
      const msku = str(get(arr, 'sku'));
      if (!msku) return null;
      const has = (c: PlanH) => get(arr, c) != null && str(get(arr, c)) !== '';
      const n = (c: PlanH) => {
        const p = parseNumber(get(arr, c));
        if (p.bad) issues.badNumber.push({ line, column: c, raw: str(get(arr, c)) });
        return p.v;
      };
      const opt = (c: PlanH) => (has(c) ? n(c) : null);
      const available = n('available');
      const reserved = n('Total Reserved Quantity');
      const unsellable = n('unfulfillable-quantity');
      const inbound = has('inbound-shipped') || has('inbound-received') ? n('inbound-shipped') + n('inbound-received') : n('inbound-quantity');
      const fine = has('inv-age-0-to-30-days') || has('inv-age-31-to-60-days') || has('inv-age-61-to-90-days');
      const a181_270 = n('inv-age-181-to-270-days');
      const a181_330 = has('inv-age-181-to-330-days') ? n('inv-age-181-to-330-days') : a181_270 + Math.max(0, n('inv-age-271-to-365-days') - n('inv-age-331-to-365-days'));
      const a365 = has('inv-age-365-plus-days') ? n('inv-age-365-plus-days') : n('inv-age-366-to-455-days') + n('inv-age-456-plus-days');
      const marketplace = str(get(arr, 'marketplace')) || shop.replace(/^.*-/, '');
      const fnsku = str(get(arr, 'fnsku'));
      const values = [
        snap, shop, str(get(arr, 'asin')), msku, fnsku,
        available + reserved + unsellable, available, available, reserved, inbound, unsellable,
        fine ? n('inv-age-0-to-30-days') : n('inv-age-0-to-90-days'), fine ? n('inv-age-31-to-60-days') : 0, fine ? n('inv-age-61-to-90-days') : 0,
        n('inv-age-91-to-180-days'), a181_270, Math.max(0, a181_330 - a181_270), n('inv-age-331-to-365-days'), a365,
        n('estimated-excess-quantity'), n('estimated-storage-cost-next-month'), opt('sell-through'), opt('days-of-supply') ?? opt('historical-days-of-supply'),
        str(get(arr, 'fba-inventory-level-health-status')), str(get(arr, 'alert')), str(get(arr, 'recommended-action')),
        'SP', shop, marketplace, str(get(arr, 'currency')), '',
      ];
      return { fp: fnv1a64(['sp_fba', shop, snap, marketplace, msku, fnsku]), period: snap.slice(0, 7), scope: `${shop}@${snap}`, values };
    });
  },
  async afterCommit(c: PoolClient, batchId: number) {
    // 父 ASIN、本地 SKU：主数据 Listing（同店铺优先）
    await c.query(
      `UPDATE l2_supply.fba_stock f SET parent_asin = coalesce(l.parent_asin, ''), sku = coalesce(l.sku, '')
         FROM (SELECT DISTINCT ON (f.id) f.id, x.parent_asin, x.sku FROM l2_supply.fba_stock f JOIN platform_mdm.listings x ON x.msku = f.msku
                WHERE f.batch_id = $1 ORDER BY f.id, (x.shop_code = f.shop) DESC) l
        WHERE f.id = l.id`,
      [batchId],
    );
    // 单位成本、负责人、分类：销售明细中不晚于快照月的最近一行（有销量的优先）；没有时取最近一份领星库存导出
    await c.query(
      `WITH b AS (SELECT id, msku, shop, snap_date FROM l2_supply.fba_stock WHERE batch_id = $1),
       s AS (
         SELECT DISTINCT ON (b.id) b.id, abs(r.unit_purchase_cost) AS uc, abs(r.unit_firstleg_cost) AS fl, r.listing_owner AS owner, r.category, nullif(r.parent_asin, '') AS parent_asin
           FROM b JOIN l2_sales.sales_rows r ON r.active AND r.msku = b.msku AND r.period <= to_char(b.snap_date, 'YYYY-MM') AND r.unit_purchase_cost <> 0
          ORDER BY b.id, r.period DESC, (r.shop = b.shop) DESC, r.units DESC
       ),
       x AS (
         SELECT DISTINCT ON (b.id) b.id, o.unit_cost AS uc, o.unit_firstleg AS fl, o.owner, o.category, nullif(o.parent_asin, '') AS parent_asin
           FROM b JOIN l2_supply.fba_stock o ON o.active AND o.source = 'LX' AND o.msku = b.msku AND o.snap_date <= b.snap_date AND o.unit_cost > 0
          ORDER BY b.id, o.snap_date DESC
       )
       UPDATE l2_supply.fba_stock f
          SET unit_cost = coalesce(s.uc, x.uc, 0), unit_firstleg = coalesce(s.fl, x.fl, 0),
              owner = coalesce(nullif(s.owner, ''), x.owner, ''), category = coalesce(nullif(s.category, ''), x.category, ''),
              parent_asin = coalesce(nullif(f.parent_asin, ''), s.parent_asin, x.parent_asin, ''),
              stock_cost = round(f.total * (coalesce(s.uc, x.uc, 0) + coalesce(s.fl, x.fl, 0)), 2),
              cost_source = CASE WHEN s.id IS NOT NULL THEN 'sales' WHEN x.id IS NOT NULL THEN 'lx_stock' ELSE '' END
         FROM b LEFT JOIN s ON s.id = b.id LEFT JOIN x ON x.id = b.id
        WHERE f.id = b.id`,
      [batchId],
    );
    const { rows } = await c.query<{ n: number; list: string[] }>(
      `SELECT count(*)::int AS n, (array_agg(msku ORDER BY total DESC))[1:5] AS list FROM l2_supply.fba_stock WHERE batch_id = $1 AND cost_source = '' AND total > 0`,
      [batchId],
    );
    return rows[0].n ? [`${rows[0].n} 个 MSKU 在销售明细与领星库存里都找不到单位成本，库存货值按 0 计（如 ${rows[0].list.join('、')}）`] : [];
  },
};
