import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { RuleSubject, RuleSubjectRegistry } from '../../platform/rules/rules.registry';
import { PARENT_SQL } from './ads.service';

const div = (a: number, b: number): number | null => (b ? a / b : null);

export const AD_MSKU_METRICS: Record<string, string> = {
  days: '有数据天数',
  impressions: '曝光',
  clicks: '点击',
  spend: '花费',
  orders: '广告订单',
  sales: '广告销售额',
  ctr: 'CTR',
  cvr: 'CVR',
  cpc: 'CPC',
  acos: 'ACOS',
  roas: 'ROAS',
  parent_cvr: '父 ASIN 基准 CVR',
};

/**
 * 规则对象：广告活动 × MSKU（店铺内），窗口内按日汇总。
 * parent_cvr = 同父 ASIN 全部广告在窗口内的 CVR，作为熔断规则的基准（HYP-ADS-BREAKER）。
 */
@Injectable()
export class AdsRuleSubjects implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly registry: RuleSubjectRegistry,
  ) {}

  onModuleInit() {
    this.registry.register({
      code: 'ad_msku',
      name: '广告活动 × MSKU',
      module: 'l2.ads',
      metrics: AD_MSKU_METRICS,
      fetch: (from, to) => this.fetch(from, to),
      maxDay: async () => (await this.db.query<{ d: string | null }>(`SELECT max(day)::text AS d FROM l2_ads.ad_daily WHERE active`))[0]?.d ?? null,
    });
  }

  async fetch(from: string, to: string): Promise<RuleSubject[]> {
    const rows = await this.db.query<{ shop: string; campaign: string; msku: string; parentAsin: string; days: number; impressions: string; clicks: string; spend: string; orders: string; sales: string }>(
      `SELECT a.shop, a.campaign, a.msku, ${PARENT_SQL} AS "parentAsin", count(DISTINCT a.day)::int AS days,
              sum(a.impressions)::text AS impressions, sum(a.clicks)::text AS clicks, sum(a.spend)::text AS spend, sum(a.ad_orders)::text AS orders, sum(a.ad_sales)::text AS sales
         FROM l2_ads.ad_daily a
        WHERE a.active AND a.day BETWEEN $1 AND $2
        GROUP BY a.shop, a.campaign, a.msku, 4`,
      [from, to],
    );
    const parent = new Map<string, { clicks: number; orders: number }>();
    for (const r of rows) {
      const p = parent.get(r.parentAsin) ?? { clicks: 0, orders: 0 };
      p.clicks += Number(r.clicks);
      p.orders += Number(r.orders);
      parent.set(r.parentAsin, p);
    }
    return rows.map((r) => {
      const [impressions, clicks, spend, orders, sales] = [r.impressions, r.clicks, r.spend, r.orders, r.sales].map(Number);
      const p = parent.get(r.parentAsin)!;
      return {
        key: `${r.shop}|${r.campaign}|${r.msku}`,
        label: `${r.campaign} · ${r.msku}`,
        parentAsin: r.parentAsin || null,
        metrics: {
          days: r.days,
          impressions,
          clicks,
          spend,
          orders,
          sales,
          ctr: div(clicks, impressions),
          cvr: div(orders, clicks),
          cpc: div(spend, clicks),
          acos: div(spend, sales),
          roas: div(sales, spend),
          parent_cvr: r.parentAsin ? div(p.orders, p.clicks) : null,
        },
      };
    });
  }
}
