import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { MdmQualityRegistry } from '../../platform/mdm/quality.registry';

/**
 * 销售明细对主数据的引用检查（登记到主数据治理）：MSKU 不在 Listing 主数据、父 ASIN 不在主数据、
 * 与 Listing 主数据的父 ASIN 不一致（业绩会按销售明细上的父 ASIN 汇总，主数据错配会让广告、预测、认证对不上）。只看最近 3 个月。
 */
@Injectable()
export class SalesQuality implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly registry: MdmQualityRegistry,
  ) {}
  onModuleInit() {
    const db = this.db;
    const recent = `period IN (SELECT DISTINCT period FROM l2_sales.sales_rows WHERE active ORDER BY period DESC LIMIT 3)`;
    this.registry.register(
      {
        code: 'sales_unknown_listing',
        name: '销售明细里的 MSKU 不在 Listing 主数据',
        severity: 'error',
        module: 'l2.sales',
        description: '店铺同步漏掉的 Listing：认证、广告与库存都无法关联到它',
        async run() {
          const rows = await db.query<{ shop: string; msku: string; parent: string; sales: number; n: number }>(
            `SELECT s.shop, s.msku, max(s.parent_asin) AS parent, sum(s.sales)::float8 AS sales, count(*)::int AS n FROM l2_sales.sales_rows s
              WHERE s.active AND ${recent} AND s.msku <> '' AND NOT EXISTS (SELECT 1 FROM platform_mdm.listings l WHERE l.shop_code = s.shop AND l.msku = s.msku)
              GROUP BY 1, 2 ORDER BY sales DESC`,
          );
          return rows.map((r) => ({ key: `${r.shop}|${r.msku}`, title: `${r.shop} · ${r.msku}（${r.n} 行，销售额 ${Math.round(r.sales)}）`, detail: '在店铺同步中补齐该 Listing', parentAsin: r.parent || null, impact: r.sales }));
        },
      },
      {
        code: 'sales_parent_mismatch',
        name: '销售明细与 Listing 主数据的父 ASIN 不一致',
        severity: 'error',
        module: 'l2.sales',
        description: '业绩按销售明细的父 ASIN 汇总，广告 / 预测 / 认证按主数据：两边不一致会错配',
        async run() {
          const rows = await db.query<{ shop: string; msku: string; rowParent: string; mdmParent: string | null; sales: number }>(
            `SELECT s.shop, s.msku, s.parent_asin AS "rowParent", l.parent_asin AS "mdmParent", sum(s.sales)::float8 AS sales
               FROM l2_sales.sales_rows s JOIN platform_mdm.listings l ON l.shop_code = s.shop AND l.msku = s.msku
              WHERE s.active AND ${recent} AND s.parent_asin <> '' AND l.parent_asin IS DISTINCT FROM s.parent_asin
              GROUP BY 1, 2, 3, 4 ORDER BY sales DESC`,
          );
          return rows.map((r) => ({
            key: `${r.shop}|${r.msku}|${r.rowParent}`,
            title: `${r.shop} · ${r.msku}：销售明细 ${r.rowParent}，主数据 ${r.mdmParent ?? '空'}`,
            parentAsin: r.rowParent,
            impact: r.sales,
            object: { type: 'listing' as const, key: `${r.shop}|${r.msku}` },
            fix: { objectType: 'listing' as const, objectKey: `${r.shop}|${r.msku}`, field: 'parent_asin', suggested: r.rowParent },
          }));
        },
      },
      {
        code: 'sales_unknown_parent',
        name: '销售明细里的父 ASIN 不在主数据',
        severity: 'error',
        module: 'l2.sales',
        description: '不在主数据的父 ASIN 没有事业部与负责人，业绩无法归属',
        async run() {
          const rows = await db.query<{ parent: string; name: string; sales: number }>(
            `SELECT parent_asin AS parent, max(parent_name) AS name, sum(sales)::float8 AS sales FROM l2_sales.sales_rows s
              WHERE active AND ${recent} AND parent_asin <> '' AND NOT EXISTS (SELECT 1 FROM platform_mdm.parent_asins p WHERE p.asin = s.parent_asin)
              GROUP BY 1 ORDER BY sales DESC`,
          );
          return rows.map((r) => ({ key: r.parent, title: `${r.parent}（${r.name}，销售额 ${Math.round(r.sales)}）不在父 ASIN 主数据`, parentAsin: null, impact: r.sales }));
        },
      },
    );
  }
}
