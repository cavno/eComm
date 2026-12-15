import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { Caliber, DEFAULT_CALIBER } from '../../platform/metrics/caliber';
import { FactRow, MetricsRegistry, ParentMonthFacts } from '../../platform/metrics/metrics.registry';
import { CALIBER_SCOPE, DIM_COLUMNS, NUM_COLUMNS, numericColumn } from './columns';
import { economicsImporter } from './economics.importer';
import { ordersImporter } from './orders.importer';
import { salesImporter, shippingSalesImporter } from './sales.importer';

const scopeOf = (c: Caliber = DEFAULT_CALIBER) => CALIBER_SCOPE[c];

/**
 * L2 销售事实：登记 42 列导入器（结算口径 / 发货口径），并作为指标中心的事实数据源（父 ASIN × 月汇总、逐行明细）。
 * 只读取生效行（active）；被覆盖、隔离或回滚的行不参与任何计算。各查询按口径取数，省略时为结算口径。
 */
@Injectable()
export class SalesService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly metrics: MetricsRegistry,
  ) {}

  onModuleInit() {
    this.ingest.register(salesImporter);
    this.ingest.register(shippingSalesImporter);
    this.ingest.register(economicsImporter);
    this.ingest.register(ordersImporter);
    this.metrics.setFacts({
      periods: (caliber) => this.periods(caliber),
      parentMonth: (periods, measures, caliber) => this.parentMonth(periods, measures, caliber),
      rows: (periods, sales, gross, caliber) => this.rows(periods, sales, gross, caliber),
    });
  }

  async periods(caliber?: Caliber): Promise<string[]> {
    const rows = await this.db.query<{ period: string }>(`SELECT DISTINCT period FROM l2_sales.sales_rows WHERE active AND scope = $1 ORDER BY period DESC`, [scopeOf(caliber)]);
    return rows.map((r) => r.period);
  }

  /** 先聚合后相除：返回父 ASIN × 月的各列合计，比率由指标中心计算。 */
  async parentMonth(periods: string[], measures: string[], caliber?: Caliber): Promise<ParentMonthFacts[]> {
    const cols = [...new Set(measures)];
    const select = cols.map((h, i) => `sum(${numericColumn(h)})::float8 AS m${i}`).join(', ');
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT parent_asin, period, ${select} FROM l2_sales.sales_rows
        WHERE active AND scope = $2 AND period = ANY($1) AND parent_asin <> '' GROUP BY parent_asin, period ORDER BY parent_asin, period`,
      [periods, scopeOf(caliber)],
    );
    return rows.map((r) => ({
      parentAsin: String(r.parent_asin),
      period: String(r.period),
      values: Object.fromEntries(cols.map((h, i) => [h, Number(r[`m${i}`])])),
    }));
  }

  /** 明细行（含行号、MSKU、日期区间），供业绩归属逐行落库。 */
  async rowDetails(period: string, grossColumn: string, caliber?: Caliber) {
    return this.db.query<{ id: number; parentAsin: string; parentName: string; msku: string; dateRaw: string; dateFrom: string; gross: number; sales: number }>(
      `SELECT id::int, parent_asin AS "parentAsin", parent_name AS "parentName", msku, date_raw AS "dateRaw", date_from::text AS "dateFrom",
              ${numericColumn(grossColumn)}::float8 AS gross, sales::float8 AS sales
         FROM l2_sales.sales_rows WHERE active AND scope = $2 AND period = $1 AND parent_asin <> '' ORDER BY id`,
      [period, scopeOf(caliber)],
    );
  }

  /**
   * 自助分析取数：期间范围内的生效明细行，带维度列与按度量分组求和的数值（中文列名白名单校验）。
   */
  async analysisRows(from: string, to: string, measures: Record<string, readonly string[]>, caliber?: Caliber, limit = 200000) {
    const names = Object.keys(measures);
    const select = names.map((g, i) => `(${measures[g].map((h) => numericColumn(h)).join(' + ')})::float8 AS m${i}`).join(', ');
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT id::int AS id, period, date_from::text AS date_from, date_raw, country, shop, msku, sku, asin, parent_asin, parent_name, ${select}
         FROM l2_sales.sales_rows WHERE active AND scope = $3 AND period BETWEEN $1 AND $2 ORDER BY id LIMIT $4`,
      [from, to, scopeOf(caliber), limit],
    );
    return rows.map((r) => ({
      id: r.id as number,
      period: r.period as string,
      dateFrom: r.date_from as string,
      dateRaw: r.date_raw as string,
      country: r.country as string,
      shop: r.shop as string,
      msku: r.msku as string,
      sku: r.sku as string,
      asin: r.asin as string,
      parentAsin: r.parent_asin as string,
      parentName: r.parent_name as string,
      values: Object.fromEntries(names.map((g, i) => [g, Number(r[`m${i}`]) || 0])) as Record<string, number>,
    }));
  }

  /**
   * 明细行按列组求和（口径差异对账用）：每行返回父 ASIN、起始日与各组合计。
   * groups：组名 → 中文数值列名（白名单校验）。
   */
  async rowGroups(period: string, groups: Record<string, readonly string[]>, caliber?: Caliber) {
    const names = Object.keys(groups);
    const select = names.map((g, i) => `(${groups[g].map((h) => numericColumn(h)).join(' + ')})::float8 AS g${i}`).join(', ');
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT parent_asin, date_from::text AS date_from, ${select} FROM l2_sales.sales_rows
        WHERE active AND scope = $2 AND period = $1 AND parent_asin <> '' ORDER BY id`,
      [period, scopeOf(caliber)],
    );
    return rows.map((r) => ({
      parentAsin: String(r.parent_asin),
      dateFrom: String(r.date_from),
      values: Object.fromEntries(names.map((g, i) => [g, Number(r[`g${i}`])])) as Record<string, number>,
    }));
  }

  /**
   * 店铺 × 父 ASIN 的列合计（结算中心对账用，数据库内聚合）：items 为中文数值列名（白名单校验）。
   */
  async shopParentSums(period: string, items: readonly string[], caliber?: Caliber) {
    const select = items.map((h, i) => `sum(${numericColumn(h)})::float8 AS m${i}`).join(', ');
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT shop, parent_asin, max(parent_name) AS parent_name, count(*)::int AS n, ${select} FROM l2_sales.sales_rows
        WHERE active AND scope = $2 AND period = $1 GROUP BY shop, parent_asin ORDER BY shop, parent_asin`,
      [period, scopeOf(caliber)],
    );
    return rows.map((r) => ({
      shop: String(r.shop ?? ''),
      parentAsin: String(r.parent_asin ?? ''),
      parentName: String(r.parent_name ?? ''),
      rows: Number(r.n),
      values: Object.fromEntries(items.map((h, i) => [h, Number(r[`m${i}`]) || 0])) as Record<string, number>,
    }));
  }

  /**
   * 日粒度广告费（只取单日行：date_from = date_to），供激励健康度的“月末异常动作”检查。
   * totalRows 为当月全部有效行数，日粒度行为 0 时说明数据是区间汇总，无法判断月末动作。
   */
  async dailyAd(period: string, adColumn: string) {
    const [{ total }] = await this.db.query<{ total: number }>(`SELECT count(*)::int AS total FROM l2_sales.sales_rows WHERE active AND scope = '' AND period = $1`, [period]);
    const days = await this.db.query<{ parentAsin: string; day: string; ad: number }>(
      `SELECT parent_asin AS "parentAsin", date_from::text AS day, sum(${numericColumn(adColumn)})::float8 AS ad
         FROM l2_sales.sales_rows WHERE active AND scope = '' AND period = $1 AND date_from = date_to AND parent_asin <> ''
        GROUP BY 1, 2 ORDER BY 1, 2`,
      [period],
    );
    return { totalRows: total, days };
  }

  /** 单行销售明细（42 列，按中文列名返回），供提成明细下钻到费用项。 */
  async rowById(id: number) {
    const cols = [...DIM_COLUMNS, ...NUM_COLUMNS].map(([h, c], i) => `${c}${NUM_COLUMNS.some(([, n]) => n === c) ? '::float8' : ''} AS c${i}`);
    const [r] = await this.db.query<Record<string, unknown>>(
      `SELECT id::int, period, active, scope, ${cols.join(', ')} FROM l2_sales.sales_rows WHERE id = $1`,
      [id],
    );
    if (!r) return null;
    const all = [...DIM_COLUMNS, ...NUM_COLUMNS];
    return {
      id: r.id as number,
      period: r.period as string,
      active: r.active as boolean,
      caliber: (r.scope === CALIBER_SCOPE.shipping ? 'shipping' : 'settlement') as Caliber,
      dims: Object.fromEntries(DIM_COLUMNS.map(([h], i) => [h, r[`c${i}`]])),
      values: Object.fromEntries(NUM_COLUMNS.map(([h], i) => [h, r[`c${i + DIM_COLUMNS.length}`]])),
      columns: all.map(([h]) => h),
    };
  }

  async rows(periods: string[], sales: string, gross: string, caliber?: Caliber): Promise<FactRow[]> {
    const rows = await this.db.query<{ parent_asin: string; period: string; date_from: string; sales: number; gross: number }>(
      `SELECT parent_asin, period, date_from::text, ${numericColumn(sales)}::float8 AS sales, ${numericColumn(gross)}::float8 AS gross
         FROM l2_sales.sales_rows WHERE active AND scope = $2 AND period = ANY($1) AND parent_asin <> '' ORDER BY id`,
      [periods, scopeOf(caliber)],
    );
    return rows.map((r) => ({ parentAsin: r.parent_asin, period: r.period, dateFrom: r.date_from, sales: r.sales, gross: r.gross }));
  }
}
