import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { MdmQualityRegistry } from '../../platform/mdm/quality.registry';
import { PARENT_SQL } from './ads.service';

/** 广告日报对主数据的引用检查：最近一个月里解析不到父 ASIN 的广告行（花费不进入任何父 ASIN 的 ACOS / TACOS）。 */
@Injectable()
export class AdsQuality implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly registry: MdmQualityRegistry,
  ) {}
  onModuleInit() {
    const db = this.db;
    this.registry.register({
      code: 'ads_unmatched',
      name: '广告日报的 MSKU / ASIN 解析不到父 ASIN',
      severity: 'warn',
      module: 'l2.ads',
      description: '这些花费不进入任何父 ASIN 的广告效率与三本账',
      async run() {
        const rows = await db.query<{ shop: string; msku: string; asin: string; spend: number }>(
          `SELECT a.shop, a.msku, a.asin, sum(a.spend)::float8 AS spend FROM l2_ads.ad_daily a
            WHERE a.active AND a.period = (SELECT max(period) FROM l2_ads.ad_daily WHERE active) AND ${PARENT_SQL} = ''
            GROUP BY 1, 2, 3 ORDER BY spend DESC`,
        );
        return rows.map((r) => ({ key: `${r.shop}|${r.msku}|${r.asin}`, title: `${r.shop} · ${r.msku || r.asin}（最近一月花费 ${Math.round(r.spend)}）`, parentAsin: null, impact: r.spend }));
      },
    });
  }
}
