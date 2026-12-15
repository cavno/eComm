import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { AuthUser } from '../../platform/identity/permissions';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { round2 } from '../../platform/ingest/normalize';
import { MdmService } from '../../platform/mdm/mdm.service';
import { MetricsService } from '../../platform/metrics/metrics.service';
import { SalesService } from '../sales/sales.service';
import { adsProductImporter } from './ads.api.importer';
import { adDailyImporter } from './ads.importer';

const PERIOD_RE = /^\d{4}-\d{2}$/;
/** 广告日报合计与销售明细（结算口径）广告费的差异容忍度：超过即提示核对（发票跨期、漏导、币种）。 */
export const AD_RECONCILE_TOLERANCE = 0.02;
/** 月末窗口天数（PRD §6.4：月末最后 5 天 vs 前 25 天）。 */
export const MONTH_END_DAYS = 5;

const div = (a: number, b: number): number | null => (b ? a / b : null);
const daysIn = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/**
 * 父 ASIN 解析：广告行自带父 ASIN 时直接用；否则按 Listing 主数据由 MSKU（同店铺优先）或 ASIN 补齐。
 * 解析不到的行计入“未匹配”，不参与按父 ASIN 的汇总。
 */
export const PARENT_SQL = `coalesce(nullif(a.parent_asin, ''),
  (SELECT l.parent_asin FROM platform_mdm.listings l WHERE a.msku <> '' AND l.msku = a.msku ORDER BY (l.shop_code = a.shop) DESC LIMIT 1),
  (SELECT l.parent_asin FROM platform_mdm.listings l WHERE a.asin <> '' AND l.asin = a.asin LIMIT 1), '')`;

export interface DayRow {
  parentAsin: string;
  day: string;
  impressions: number;
  clicks: number;
  spend: number;
  orders: number;
  units: number;
  adSales: number;
}

/**
 * L2 广告日报：登记日粒度广告导入器；提供父 ASIN × 日的花费与效率、与销售明细广告费的对账，
 * 以及激励健康度“月末异常动作”所需的日粒度花费。
 */
@Injectable()
export class AdsService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly mdm: MdmService,
    private readonly metrics: MetricsService,
    private readonly sales: SalesService,
  ) {}

  onModuleInit() {
    this.ingest.register(adDailyImporter);
    this.ingest.register(adsProductImporter);
  }

  async periods(): Promise<string[]> {
    const rows = await this.db.query<{ period: string }>(`SELECT DISTINCT period FROM l2_ads.ad_daily WHERE active ORDER BY period DESC`);
    return rows.map((r) => r.period);
  }

  /** 父 ASIN × 日汇总（parentAsin 为空串表示未匹配到父 ASIN）。 */
  async parentDays(period: string): Promise<DayRow[]> {
    return this.db.query<DayRow>(
      `SELECT x.parent AS "parentAsin", x.day::text AS day, sum(x.impressions)::float8 AS impressions, sum(x.clicks)::float8 AS clicks,
              sum(x.spend)::float8 AS spend, sum(x.ad_orders)::float8 AS orders, sum(x.ad_units)::float8 AS units, sum(x.ad_sales)::float8 AS "adSales"
         FROM (SELECT ${PARENT_SQL} AS parent, a.* FROM l2_ads.ad_daily a WHERE a.active AND a.period = $1) x
        GROUP BY 1, 2 ORDER BY 1, 2`,
      [period],
    );
  }

  /** 指定父 ASIN 在日期区间内的逐日广告汇总（新品作战周报按周汇总）。 */
  async parentDaysBetween(parentAsin: string, from: string, to: string): Promise<DayRow[]> {
    return this.db.query<DayRow>(
      `SELECT x.parent AS "parentAsin", x.day::text AS day, sum(x.impressions)::float8 AS impressions, sum(x.clicks)::float8 AS clicks,
              sum(x.spend)::float8 AS spend, sum(x.ad_orders)::float8 AS orders, sum(x.ad_units)::float8 AS units, sum(x.ad_sales)::float8 AS "adSales"
         FROM (SELECT ${PARENT_SQL} AS parent, a.* FROM l2_ads.ad_daily a WHERE a.active AND a.day BETWEEN $2::date AND $3::date) x
        WHERE x.parent = $1
        GROUP BY 1, 2 ORDER BY 2`,
      [parentAsin, from, to],
    );
  }

  /** 父 ASIN × 月的广告花费与点击（预测输入缺广告列时的补充）。 */
  async parentMonths(): Promise<{ parentAsin: string; period: string; spend: number; clicks: number; days: number }[]> {
    return this.db.query(
      `SELECT x.parent AS "parentAsin", x.period, sum(x.spend)::float8 AS spend, sum(x.clicks)::float8 AS clicks, count(DISTINCT x.day)::int AS days
         FROM (SELECT ${PARENT_SQL} AS parent, a.* FROM l2_ads.ad_daily a WHERE a.active) x
        WHERE x.parent <> '' GROUP BY 1, 2 ORDER BY 1, 2`,
    );
  }

  /** 广告日报最新数据日（无数据为 null）。 */
  async maxDay(): Promise<string | null> {
    const [r] = await this.db.query<{ d: string | null }>(`SELECT max(day)::text AS d FROM l2_ads.ad_daily WHERE active`);
    return r?.d ?? null;
  }

  /** 日粒度广告花费（父 ASIN × 日），供激励健康度的月末异常动作检查；无广告日报时返回空。 */
  async dailySpend(period: string) {
    const days = (await this.parentDays(period)).filter((d) => d.parentAsin);
    return days.map((d) => ({ parentAsin: d.parentAsin, day: d.day, ad: d.spend }));
  }

  /** 月末 N 天日均 vs 前期日均（按父 ASIN）。只统计两段都有数据的父 ASIN。 */
  monthEndChange(period: string, days: { parentAsin: string; day: string; ad: number }[]) {
    const cut = `${period}-${String(daysIn(period) - MONTH_END_DAYS + 1).padStart(2, '0')}`;
    const by = new Map<string, { head: number[]; tail: number[] }>();
    for (const d of days) {
      const x = by.get(d.parentAsin) ?? { head: [], tail: [] };
      (d.day >= cut ? x.tail : x.head).push(Math.abs(d.ad));
      by.set(d.parentAsin, x);
    }
    const avg = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
    return [...by.entries()]
      .filter(([, x]) => x.head.length && x.tail.length)
      .map(([parentAsin, x]) => {
        const headAvg = avg(x.head);
        const tailAvg = avg(x.tail);
        return { parentAsin, headDays: x.head.length, tailDays: x.tail.length, headAvg: round2(headAvg), tailAvg: round2(tailAvg), change: headAvg ? tailAvg / headAvg - 1 : 0 };
      });
  }

  /** 当前用户可见的父 ASIN（与指标看板同一数据范围：全部 / 本部门及下级事业部 / 本人当月负责）。 */
  async visibleParents(user: AuthUser, period: string): Promise<Set<string> | null> {
    const scope = await this.mdm.scopeFor(user, 'platform.metrics.view_all');
    if (scope.all) return null;
    const first = `${period}-01`;
    const last = `${period}-${String(daysIn(period)).padStart(2, '0')}`;
    const rows = await this.db.query<{ asin: string }>(
      `SELECT p.asin FROM platform_mdm.parent_asins p
        WHERE p.bu_unit = ANY($1)
           OR EXISTS (SELECT 1 FROM platform_mdm.ownerships o WHERE o.object_type = 'parent_asin' AND o.object_id = p.asin AND o.employee_id = $2
                       AND o.valid_from <= $4::date AND (o.valid_to IS NULL OR o.valid_to >= $3::date))`,
      [scope.units, scope.employeeId, first, last],
    );
    return new Set(rows.map((r) => r.asin));
  }

  /**
   * 广告日报：父 ASIN 月度效率（ACOS、ROAS、CTR、CPC、CVR、TACOS、ASOAS）、逐日花费、
   * 与销售明细（结算口径）广告费对账、月末 5 天 vs 前期日均。
   */
  async report(user: AuthUser, period?: string) {
    const periods = await this.periods();
    const p = period || periods[0];
    if (!p || !PERIOD_RE.test(p)) throw new BadRequestException('期间格式应为 YYYY-MM，或尚未导入广告日报');
    const visible = await this.visibleParents(user, p);
    const all = await this.parentDays(p);
    const unmatched = all.filter((d) => !d.parentAsin);
    const days = all.filter((d) => d.parentAsin && (!visible || visible.has(d.parentAsin)));
    const warnings: string[] = [];
    if (!all.length) warnings.push(`${p} 尚未导入广告日报`);
    if (unmatched.length && !visible) {
      const spend = unmatched.reduce((s, d) => s + d.spend, 0);
      warnings.push(`${round2(spend)} 元花费无法匹配到父 ASIN（MSKU / ASIN 不在 Listing 主数据中），未计入下表`);
    }

    const cal = await this.metrics.factCaliber();
    const facts = await this.sales.parentMonth([p], [cal.sales, cal.ad]);
    const settle = new Map(facts.map((f) => [f.parentAsin, { sales: f.values[cal.sales], ad: Math.abs(f.values[cal.ad]) }]));
    const parents = new Map((await this.mdm.parentList()).map((x) => [x.asin, x]));
    const monthEnd = new Map(this.monthEndChange(p, days.map((d) => ({ parentAsin: d.parentAsin, day: d.day, ad: d.spend }))).map((r) => [r.parentAsin, r]));

    const sum = (rs: DayRow[]) =>
      rs.reduce(
        (a, d) => ({ impressions: a.impressions + d.impressions, clicks: a.clicks + d.clicks, spend: a.spend + d.spend, orders: a.orders + d.orders, units: a.units + d.units, adSales: a.adSales + d.adSales }),
        { impressions: 0, clicks: 0, spend: 0, orders: 0, units: 0, adSales: 0 },
      );
    const block = (t: ReturnType<typeof sum>, s: { sales: number; ad: number } | undefined) => ({
      impressions: Math.round(t.impressions),
      clicks: Math.round(t.clicks),
      spend: round2(t.spend),
      orders: Math.round(t.orders),
      adSales: round2(t.adSales),
      acos: div(t.spend, t.adSales),
      roas: div(t.adSales, t.spend),
      ctr: div(t.clicks, t.impressions),
      cpc: div(t.spend, t.clicks),
      cvr: div(t.orders, t.clicks),
      sales: s ? round2(s.sales) : null,
      tacos: s ? div(t.spend, s.sales) : null,
      asoas: s ? div(t.adSales, s.sales) : null,
      settlementAd: s ? round2(s.ad) : null,
      reconcileDiff: s ? round2(t.spend - s.ad) : null,
      reconcileRate: s ? div(t.spend - s.ad, s.ad) : null,
    });

    const byParent = new Map<string, DayRow[]>();
    for (const d of days) byParent.set(d.parentAsin, [...(byParent.get(d.parentAsin) ?? []), d]);
    const rows = [...byParent.entries()].map(([asin, rs]) => {
      const info = parents.get(asin);
      const b = block(sum(rs), settle.get(asin));
      const me = monthEnd.get(asin) ?? null;
      return {
        parentAsin: asin,
        name: info?.name ?? asin,
        buUnit: info?.buUnit ?? null,
        daysCovered: rs.length,
        ...b,
        reconcileOk: b.reconcileRate == null || Math.abs(b.reconcileRate) <= AD_RECONCILE_TOLERANCE,
        monthEnd: me,
        daily: rs.map((d) => ({ day: d.day, spend: round2(d.spend), adSales: round2(d.adSales) })),
      };
    });
    rows.sort((a, b) => b.spend - a.spend);
    for (const r of rows) {
      if (!r.reconcileOk) warnings.push(`${r.name}（${r.parentAsin}）广告日报合计 ${r.spend} 与销售明细广告费 ${r.settlementAd} 相差 ${((r.reconcileRate ?? 0) * 100).toFixed(1)}%，请核对发票跨期或漏导`);
      if (r.daysCovered < daysIn(p)) warnings.push(`${r.name}（${r.parentAsin}）只有 ${r.daysCovered}/${daysIn(p)} 天的广告数据`);
    }

    // 合计（可见范围内）与逐日合计
    const totalSettle = rows.reduce(
      (a, r) => (r.sales == null ? a : { sales: a.sales + r.sales, ad: a.ad + (r.settlementAd ?? 0) }),
      { sales: 0, ad: 0 },
    );
    const total = block(sum(days), rows.some((r) => r.sales != null) ? totalSettle : undefined);
    const dayMap = new Map<string, { day: string; spend: number; adSales: number }>();
    for (const d of days) {
      const x = dayMap.get(d.day) ?? { day: d.day, spend: 0, adSales: 0 };
      x.spend += d.spend;
      x.adSales += d.adSales;
      dayMap.set(d.day, x);
    }
    const daily = [...dayMap.values()].sort((a, b) => a.day.localeCompare(b.day)).map((d) => ({ day: d.day, spend: round2(d.spend), adSales: round2(d.adSales) }));

    const types = await this.db.query<{ adType: string; spend: number; adSales: number }>(
      `SELECT coalesce(nullif(a.ad_type, ''), '未标注') AS "adType", sum(a.spend)::float8 AS spend, sum(a.ad_sales)::float8 AS "adSales"
         FROM l2_ads.ad_daily a WHERE a.active AND a.period = $1 AND ($2::text[] IS NULL OR ${PARENT_SQL} = ANY($2))
        GROUP BY 1 ORDER BY 2 DESC`,
      [p, visible ? [...visible] : null],
    );

    return {
      period: p,
      periods,
      scope: visible ? 'limited' : 'all',
      tolerance: AD_RECONCILE_TOLERANCE,
      monthEndDays: MONTH_END_DAYS,
      total,
      daily,
      byType: types.map((t) => ({ adType: t.adType, spend: round2(t.spend), adSales: round2(t.adSales), acos: div(t.spend, t.adSales) })),
      parents: rows,
      warnings,
    };
  }
}
