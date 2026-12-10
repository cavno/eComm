import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { MetricsRegistry, ParentMonthTarget } from '../../platform/metrics/metrics.registry';
import { targetsImporter } from './targets.importer';

/**
 * L3 经营计划：登记年度目标导入器，并向指标中心提供父 ASIN × 月目标。
 * 目标行按父 ASIN 匹配；未填父 ASIN 时按父体名称匹配主数据（沿用现有工具的关联优先级）。
 */
@Injectable()
export class PlanningService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly metrics: MetricsRegistry,
  ) {}

  onModuleInit() {
    this.ingest.register(targetsImporter);
    this.metrics.setTargets({
      versions: () => this.versions(),
      parentMonth: (periods, version) => this.parentMonth(periods, version),
    });
  }

  /** 规划版本（最近导入的在前）。 */
  async versions(): Promise<string[]> {
    const rows = await this.db.query<{ scope: string }>(
      `SELECT t.scope FROM l3_planning.targets t WHERE t.active GROUP BY t.scope ORDER BY max(t.batch_id) DESC`,
    );
    return rows.map((r) => r.scope);
  }

  async parentMonth(periods: string[], version: string): Promise<ParentMonthTarget[]> {
    return this.db.query<ParentMonthTarget>(
      `SELECT coalesce(nullif(t.parent_asin, ''), p.asin) AS "parentAsin", t.period,
              sum(t.sales)::float8 AS sales, sum(t.gross)::float8 AS gross, sum(t.units)::float8 AS units, sum(t.ad_spend)::float8 AS "adSpend"
         FROM l3_planning.targets t
         LEFT JOIN platform_mdm.parent_asins p ON t.parent_asin = '' AND p.name = t.parent_name
        WHERE t.active AND t.scope = $1 AND t.period = ANY($2)
        GROUP BY 1, 2
        ORDER BY 1, 2`,
      [version, periods],
    );
  }

  async targets(version: string | undefined, period?: string) {
    const v = version ?? (await this.versions())[0];
    if (!v) return { version: null, versions: [], rows: [] };
    const rows = await this.db.query(
      `SELECT period, country, parent_asin AS "parentAsin", parent_name AS "parentName", owner_name AS owner,
              units::float8, sales::float8, gross::float8, ad_spend::float8 AS "adSpend", batch_id::int AS "batchId"
         FROM l3_planning.targets WHERE active AND scope = $1 AND ($2::text IS NULL OR period = $2) ORDER BY period, parent_asin`,
      [v, period ?? null],
    );
    return { version: v, versions: await this.versions(), rows };
  }
}
