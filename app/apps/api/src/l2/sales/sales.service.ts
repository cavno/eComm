import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { FactRow, MetricsRegistry, ParentMonthFacts } from '../../platform/metrics/metrics.registry';
import { DIM_COLUMNS, NUM_COLUMNS, numericColumn } from './columns';
import { salesImporter } from './sales.importer';

/**
 * L2 销售事实：登记 42 列导入器，并作为指标中心的事实数据源（父 ASIN × 月汇总、逐行明细）。
 * 只读取生效行（active）；被覆盖、隔离或回滚的行不参与任何计算。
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
    this.metrics.setFacts({
      periods: () => this.periods(),
      parentMonth: (periods, measures) => this.parentMonth(periods, measures),
      rows: (periods, sales, gross) => this.rows(periods, sales, gross),
    });
  }

  async periods(): Promise<string[]> {
    const rows = await this.db.query<{ period: string }>(`SELECT DISTINCT period FROM l2_sales.sales_rows WHERE active ORDER BY period DESC`);
    return rows.map((r) => r.period);
  }

  /** 先聚合后相除：返回父 ASIN × 月的各列合计，比率由指标中心计算。 */
  async parentMonth(periods: string[], measures: string[]): Promise<ParentMonthFacts[]> {
    const cols = [...new Set(measures)];
    const select = cols.map((h, i) => `sum(${numericColumn(h)})::float8 AS m${i}`).join(', ');
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT parent_asin, period, ${select} FROM l2_sales.sales_rows
        WHERE active AND period = ANY($1) AND parent_asin <> '' GROUP BY parent_asin, period ORDER BY parent_asin, period`,
      [periods],
    );
    return rows.map((r) => ({
      parentAsin: String(r.parent_asin),
      period: String(r.period),
      values: Object.fromEntries(cols.map((h, i) => [h, Number(r[`m${i}`])])),
    }));
  }

  /** 明细行（含行号、MSKU、日期区间），供业绩归属逐行落库。 */
  async rowDetails(period: string, grossColumn: string) {
    return this.db.query<{ id: number; parentAsin: string; parentName: string; msku: string; dateRaw: string; dateFrom: string; gross: number; sales: number }>(
      `SELECT id::int, parent_asin AS "parentAsin", parent_name AS "parentName", msku, date_raw AS "dateRaw", date_from::text AS "dateFrom",
              ${numericColumn(grossColumn)}::float8 AS gross, sales::float8 AS sales
         FROM l2_sales.sales_rows WHERE active AND period = $1 AND parent_asin <> '' ORDER BY id`,
      [period],
    );
  }

  /**
   * 日粒度广告费（只取单日行：date_from = date_to），供激励健康度的“月末异常动作”检查。
   * totalRows 为当月全部有效行数，日粒度行为 0 时说明数据是区间汇总，无法判断月末动作。
   */
  async dailyAd(period: string, adColumn: string) {
    const [{ total }] = await this.db.query<{ total: number }>(`SELECT count(*)::int AS total FROM l2_sales.sales_rows WHERE active AND period = $1`, [period]);
    const days = await this.db.query<{ parentAsin: string; day: string; ad: number }>(
      `SELECT parent_asin AS "parentAsin", date_from::text AS day, sum(${numericColumn(adColumn)})::float8 AS ad
         FROM l2_sales.sales_rows WHERE active AND period = $1 AND date_from = date_to AND parent_asin <> ''
        GROUP BY 1, 2 ORDER BY 1, 2`,
      [period],
    );
    return { totalRows: total, days };
  }

  /** 单行销售明细（42 列，按中文列名返回），供提成明细下钻到费用项。 */
  async rowById(id: number) {
    const cols = [...DIM_COLUMNS, ...NUM_COLUMNS].map(([h, c], i) => `${c}${NUM_COLUMNS.some(([, n]) => n === c) ? '::float8' : ''} AS c${i}`);
    const [r] = await this.db.query<Record<string, unknown>>(
      `SELECT id::int, period, active, ${cols.join(', ')} FROM l2_sales.sales_rows WHERE id = $1`,
      [id],
    );
    if (!r) return null;
    const all = [...DIM_COLUMNS, ...NUM_COLUMNS];
    return {
      id: r.id as number,
      period: r.period as string,
      active: r.active as boolean,
      dims: Object.fromEntries(DIM_COLUMNS.map(([h], i) => [h, r[`c${i}`]])),
      values: Object.fromEntries(NUM_COLUMNS.map(([h], i) => [h, r[`c${i + DIM_COLUMNS.length}`]])),
      columns: all.map(([h]) => h),
    };
  }

  async rows(periods: string[], sales: string, gross: string): Promise<FactRow[]> {
    const rows = await this.db.query<{ parent_asin: string; period: string; date_from: string; sales: number; gross: number }>(
      `SELECT parent_asin, period, date_from::text, ${numericColumn(sales)}::float8 AS sales, ${numericColumn(gross)}::float8 AS gross
         FROM l2_sales.sales_rows WHERE active AND period = ANY($1) AND parent_asin <> '' ORDER BY id`,
      [periods],
    );
    return rows.map((r) => ({ parentAsin: r.parent_asin, period: r.period, dateFrom: r.date_from, sales: r.sales, gross: r.gross }));
  }
}
