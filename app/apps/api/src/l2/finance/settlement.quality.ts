import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { MdmQualityRegistry } from '../../platform/mdm/quality.registry';

/** 结算交易引用主数据的检查：最近 3 个月结算明细里解析不到父 ASIN 的 MSKU（这部分收支进不了逐父 ASIN 对账）。 */
@Injectable()
export class SettlementQuality implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly registry: MdmQualityRegistry,
  ) {}
  onModuleInit() {
    const db = this.db;
    this.registry.register({
      code: 'settlement_unmatched_msku',
      name: '结算交易的 MSKU 解析不到父 ASIN',
      severity: 'warn',
      module: 'l2.finance',
      description: '这些订单 / 退款的收支只能在店铺层对账，进不了逐父 ASIN 的结算对账',
      async run() {
        const rows = await db.query<{ shop: string; msku: string; known: boolean; sales: number; n: number }>(
          `SELECT t.shop, t.msku, EXISTS (SELECT 1 FROM platform_mdm.listings l WHERE l.shop_code = t.shop AND l.msku = t.msku) AS known,
                  sum(t.product_sales)::float8 AS sales, count(*)::int AS n
             FROM l2_finance.settlement_txns t
            WHERE t.active AND t.msku <> '' AND t.period IN (SELECT DISTINCT period FROM l2_finance.settlement_txns WHERE active ORDER BY period DESC LIMIT 3)
              AND NOT EXISTS (SELECT 1 FROM platform_mdm.listings l WHERE l.msku = t.msku AND l.parent_asin IS NOT NULL AND l.parent_asin <> '')
            GROUP BY 1, 2, 3 ORDER BY sales DESC`,
        );
        return rows.map((r) => ({
          key: `${r.shop}|${r.msku}`,
          title: `${r.shop} · ${r.msku}（最近 3 个月 ${r.n} 笔结算交易，商品销售额 ${Math.round(r.sales)}，原币）`,
          detail: r.known ? 'Listing 已在主数据，但没有挂父 ASIN' : 'Listing 不在主数据：先在店铺同步中补齐',
          parentAsin: null,
          impact: r.sales,
          ...(r.known ? { object: { type: 'listing' as const, key: `${r.shop}|${r.msku}` }, fix: { objectType: 'listing' as const, objectKey: `${r.shop}|${r.msku}`, field: 'parent_asin' } } : {}),
        }));
      },
    });
  }
}
