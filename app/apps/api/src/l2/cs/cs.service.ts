import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigRegistry } from '../../platform/config/config.registry';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { CS_IMPORTERS } from './cs.importers';
import { CS_SETTINGS, CsSettings, DEFAULT_CS_SETTINGS, reasonGroup, validateCsSettings } from './cs.config';

const TZ = 'Asia/Shanghai';
const PERIOD_RE = /^\d{4}-\d{2}$/;
const lastDay = (p: string) => new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5, 7)), 0)).toISOString().slice(0, 10);
const r4 = (x: number | null) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);
const ratio = (a: number, b: number) => (b > 0 ? r4(a / b) : null);
const checkPeriod = (p?: string) => {
  if (p && !PERIOD_RE.test(p)) throw new BadRequestException('月份应为 YYYY-MM');
};

export const CS_KPI_TYPE = '客服';

/** 一个店铺一个快照日的账户健康要点（多站点时计数相加、比率按订单数加权）。 */
export interface HealthSummary {
  shop: string;
  snapDate: string | null;
  marketplaces: string[];
  /** 指标来源：V2 = SP-API 卖家绩效 V2；LX = 领星店铺绩效导出（无订单数与计数） */
  source: string | null;
  accountStatus: string | null;
  ahrStatus: string | null;
  ahrScore: number | null;
  odr: { afn: number | null; mfn: number | null; all: number | null; orders: number; defects: number; status: string | null; target: number | null };
  claims: number;
  chargebacks: number;
  negativeFeedback: number;
  negativeRate: number | null;
  lateShipmentRate: number | null;
  cancelRate: number | null;
  validTrackingRate: number | null;
  policyDefects: number;
  contact: { avgHours: number | null; under: number; over: number; noResponse: number; replyRate: number | null; snapDate: string | null };
}

interface MetricRow {
  shop: string;
  marketplace: string;
  source: string;
  snapDate: string;
  metric: string;
  num: number | null;
  text: string;
}

/**
 * L2 客服与账户健康（阶段 3 ③，D10）：SP-API 报告原格式导入（Feedback、FBA / 自发货退货、账户健康 V2 / V1）。
 * 看板按店铺 × 月：Feedback 差评 / 中评与回复率、退货率与原因、ODR / A-to-Z / 拒付、买家消息 24 小时回复率；
 * 退货按父 ASIN 对照销量；客服岗位的专项指标“客服”经 KpiInputRegistry 进考核（按 cs_settings.shop_agents 负责店铺取数）。
 * 亚马逊不开放买家消息原文与单条 Review，这里不涉及。
 */
@Injectable()
export class CsService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly configTypes: ConfigRegistry,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    for (const i of CS_IMPORTERS) this.ingest.register(i);
    this.configTypes.register({
      code: CS_SETTINGS,
      name: '客服参数',
      module: 'l2.cs',
      description: '店铺负责客服、及时回复时限、差评待办天数、差评星级线、父 ASIN 退货率警戒线、退货原因归类',
      lockByPeriod: false,
      validate: validateCsSettings,
    });
  }

  async today() {
    return (await this.db.query<{ d: string }>(`SELECT (now() AT TIME ZONE '${TZ}')::date::text AS d`))[0].d;
  }

  async settings(): Promise<{ params: CsSettings; source: string }> {
    const [v] = await this.config.resolveAll<CsSettings>(CS_SETTINGS, await this.today());
    if (v) return { params: { ...DEFAULT_CS_SETTINGS, ...v.params }, source: `${v.schemeCode} v${v.versionNo}` };
    return { params: DEFAULT_CS_SETTINGS, source: '内置默认' };
  }

  /** 有数据的月份（Feedback、退货、账户健康任一）。 */
  async periods(): Promise<string[]> {
    const rows = await this.db.query<{ period: string }>(
      `SELECT period FROM l2_cs.feedback WHERE active UNION SELECT period FROM l2_cs.returns WHERE active
       UNION SELECT period FROM l2_cs.health_metrics WHERE active ORDER BY 1 DESC`,
    );
    return rows.map((r) => r.period);
  }

  async shops(): Promise<string[]> {
    const rows = await this.db.query<{ shop: string }>(
      `SELECT shop FROM l2_cs.feedback WHERE active UNION SELECT shop FROM l2_cs.returns WHERE active
       UNION SELECT shop FROM l2_cs.health_metrics WHERE active ORDER BY 1`,
    );
    return rows.map((r) => r.shop);
  }

  // ───────────── 账户健康 ─────────────

  private async metricRows(shops: string[] | null, snapDates?: Map<string, string>): Promise<MetricRow[]> {
    return this.db.query<MetricRow>(
      `SELECT shop, marketplace, source, snap_date::text AS "snapDate", metric, num_value::float8 AS num, text_value AS text
         FROM l2_cs.health_metrics WHERE active AND ($1::text[] IS NULL OR shop = ANY($1))
          AND ($2::text[] IS NULL OR (shop || '|' || source || '|' || snap_date::text) = ANY($2)) ORDER BY id`,
      [shops, snapDates ? [...snapDates.entries()].map(([k, d]) => `${k}|${d}`) : null],
    );
  }

  /** 每个店铺、每种报告（V1 / V2）截至某日的最新快照日。 */
  private async latestSnaps(asOf: string, shops: string[] | null, from?: string): Promise<Map<string, string>> {
    const rows = await this.db.query<{ shop: string; source: string; d: string }>(
      `SELECT shop, source, max(snap_date)::text AS d FROM l2_cs.health_metrics
        WHERE active AND snap_date <= $1::date AND ($2::date IS NULL OR snap_date >= $2::date) AND ($3::text[] IS NULL OR shop = ANY($3))
        GROUP BY shop, source`,
      [asOf, from ?? null, shops],
    );
    return new Map(rows.map((r) => [`${r.shop}|${r.source}`, r.d]));
  }

  /** 把一个店铺的快照指标行汇成要点。 */
  summarize(shop: string, rows: MetricRow[]): HealthSummary {
    // 同一快照日 SP-API V2 优先；没有时用领星店铺绩效（同一套指标路径）
    const v2 = rows.some((r) => r.source === 'V2') ? rows.filter((r) => r.source === 'V2') : rows.filter((r) => r.source === 'LX');
    const v1 = rows.filter((r) => r.source === 'V1');
    const sum = (re: RegExp, rs = v2) => rs.filter((r) => re.test(r.metric) && r.num != null).reduce((s, r) => s + r.num!, 0);
    const first = (re: RegExp, rs = v2) => rs.find((r) => re.test(r.metric));
    const weighted = (group: string, countKey: string) => {
      // 比率按各站点订单数加权；没有订单数时取简单平均
      const byMk = new Map<string, { rate: number | null; n: number }>();
      for (const r of v2) {
        if (r.metric === `${group}.rate` && r.num != null) byMk.set(r.marketplace, { ...(byMk.get(r.marketplace) ?? { n: 0 }), rate: r.num });
        if (r.metric === `${group}.${countKey}` && r.num != null) byMk.set(r.marketplace, { rate: byMk.get(r.marketplace)?.rate ?? null, n: r.num });
      }
      const xs = [...byMk.values()].filter((x) => x.rate != null);
      if (!xs.length) return null;
      const n = xs.reduce((s, x) => s + x.n, 0);
      return r4(n > 0 ? xs.reduce((s, x) => s + x.rate! * x.n, 0) / n : xs.reduce((s, x) => s + x.rate!, 0) / xs.length);
    };
    const orders = sum(/^orderDefectRate\.(afn|mfn)\.orderCount$/);
    const defects = sum(/^orderDefectRate\.(afn|mfn)\.orderWithDefects\.count$/);
    const negativeFeedback = sum(/^orderDefectRate\.(afn|mfn)\.negativeFeedback\.count$/);
    const afnRate = weighted('orderDefectRate.afn', 'orderCount');
    const mfnRate = weighted('orderDefectRate.mfn', 'orderCount');
    const statuses = v2.filter((r) => /^orderDefectRate\.(afn|mfn)\.status$/.test(r.metric)).map((r) => r.text);
    // 领星导出没有状态列：任一渠道超过 1% 记为 BAD
    if (!statuses.length && (afnRate != null || mfnRate != null)) statuses.push(Math.max(afnRate ?? 0, mfnRate ?? 0) > 0.01 ? 'BAD' : 'GOOD');
    const target = first(/^orderDefectRate\.(afn|mfn)\.targetValue$/)?.num ?? null;
    // V1：买家消息回复时效（报告里可能有多个时间窗，取第一个）
    const c = (name: string) => v1.find((r) => /contactresponsetime/i.test(r.metric) && r.metric.endsWith(name) && r.num != null)?.num ?? null;
    const cAll = (name: string) => v1.filter((r) => /contactresponsetime/i.test(r.metric) && r.metric.endsWith(name) && r.num != null);
    // 多站点：同名叶子按站点各取第一个后相加
    const perMk = (name: string) => {
      const seen = new Map<string, number>();
      for (const r of cAll(name)) if (!seen.has(r.marketplace)) seen.set(r.marketplace, r.num!);
      return [...seen.values()].reduce((s, x) => s + x, 0);
    };
    const under = perMk('responseUnder24Hours');
    const over = perMk('responseTimeGreaterThan24Hours');
    const none = perMk('noResponseForContactsOlderThan24Hours');
    return {
      shop,
      snapDate: v2[0]?.snapDate ?? null,
      source: v2[0]?.source ?? null,
      marketplaces: [...new Set(rows.map((r) => r.marketplace).filter(Boolean))],
      accountStatus: first(/^accountStatus\.status$/)?.text ?? null,
      ahrStatus: first(/^accountHealthRating\.(accountHealthRatingStatus|ahrStatus)$/)?.text ?? null,
      ahrScore: first(/^accountHealthRating\.ahrScore$/)?.num ?? null,
      odr: {
        afn: afnRate,
        mfn: mfnRate,
        // 有订单数按缺陷单 ÷ 订单；领星导出没有订单数，取两个渠道中较高的一个
        all: orders > 0 ? ratio(defects, orders) : afnRate != null || mfnRate != null ? Math.max(afnRate ?? 0, mfnRate ?? 0) : null,
        orders,
        defects,
        status: statuses.includes('BAD') ? 'BAD' : statuses.includes('GOOD') ? 'GOOD' : (statuses[0] ?? null),
        target,
      },
      claims: sum(/^orderDefectRate\.(afn|mfn)\.claims\.count$/),
      chargebacks: sum(/^orderDefectRate\.(afn|mfn)\.chargebacks\.count$/),
      negativeFeedback,
      negativeRate: ratio(negativeFeedback, orders),
      lateShipmentRate: weighted('lateShipmentRate', 'orderCount'),
      cancelRate: weighted('preFulfillmentCancellationRate', 'orderCount'),
      validTrackingRate: weighted('validTrackingRate', 'shipmentCount'),
      policyDefects: sum(/\.defectsCount$/),
      contact: {
        avgHours: c('averageResponseTimeInHours'),
        under,
        over,
        noResponse: none,
        replyRate: ratio(under, under + over + none),
        snapDate: v1[0]?.snapDate ?? null,
      },
    };
  }

  /** 各店铺截至月末的最新账户健康（V2 与 V1 各取最新快照）。 */
  async healthAsOf(asOf: string, shops: string[] | null = null, from?: string): Promise<HealthSummary[]> {
    const snaps = await this.latestSnaps(asOf, shops, from);
    if (!snaps.size) return [];
    const rows = await this.metricRows(shops, snaps);
    const names = [...new Set([...snaps.keys()].map((k) => k.split('|')[0]))].sort();
    return names.map((s) => this.summarize(s, rows.filter((r) => r.shop === s)));
  }

  /** 账户健康趋势：每个快照一行（ODR、A-to-Z、差评、回复率）。 */
  async healthHistory(shop?: string) {
    const rows = await this.metricRows(shop ? [shop] : null);
    const keys = [...new Set(rows.map((r) => `${r.shop}|${r.snapDate}`))].sort();
    return keys.map((k) => {
      const [s, d] = k.split('|');
      const h = this.summarize(s, rows.filter((r) => r.shop === s && r.snapDate === d));
      return { ...h, snapDate: d };
    });
  }

  /** 某个快照的全部指标（原始路径，便于核对）。 */
  async healthDetail(shop: string, snapDate: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(snapDate)) throw new BadRequestException('快照日应为 YYYY-MM-DD');
    return this.db.query(
      `SELECT marketplace, source, metric, num_value::float8 AS num, text_value AS text, range_from::text AS "rangeFrom", range_to::text AS "rangeTo"
         FROM l2_cs.health_metrics WHERE active AND shop = $1 AND snap_date = $2::date ORDER BY source DESC, id`,
      [shop, snapDate],
    );
  }

  // ───────────── Feedback ─────────────

  /** 每个订单取一行：有回复的版本优先，其次最新批次。 */
  private readonly FB = `(SELECT DISTINCT ON (shop, CASE WHEN order_id <> '' THEN order_id ELSE id::text END) *
                             FROM l2_cs.feedback WHERE active
                            ORDER BY shop, CASE WHEN order_id <> '' THEN order_id ELSE id::text END, (response <> '') DESC, batch_id DESC, id DESC)`;

  async feedbackStats(period: string, shops: string[] | null = null) {
    const { params } = await this.settings();
    return this.db.query<{ shop: string; total: number; negative: number; neutral: number; responded: number; negResponded: number }>(
      `SELECT shop, count(*)::int AS total, count(*) FILTER (WHERE rating <= $2)::int AS negative, count(*) FILTER (WHERE rating > $2 AND rating <= 3)::int AS neutral,
              count(*) FILTER (WHERE response <> '')::int AS responded, count(*) FILTER (WHERE rating <= $2 AND response <> '')::int AS "negResponded"
         FROM ${this.FB} f WHERE period = $1 AND ($3::text[] IS NULL OR shop = ANY($3)) GROUP BY shop ORDER BY shop`,
      [period, params.negative_max_rating, shops],
    );
  }

  /** 待回复的差评 / 中评：每个店铺以该店铺最新一条 Feedback 的日期为基准，feedback_open_days 天内、没有回复的。 */
  async openFeedback(shop?: string) {
    const { params } = await this.settings();
    return this.db.query<{ shop: string; orderId: string; date: string; rating: number; comments: string; ageDays: number }>(
      `WITH f AS ${this.FB}, ref AS (SELECT shop, max(fb_date) AS d FROM f GROUP BY shop)
       SELECT f.shop, f.order_id AS "orderId", f.fb_date::text AS date, f.rating, f.comments, (ref.d - f.fb_date)::int AS "ageDays"
         FROM f JOIN ref USING (shop)
        WHERE f.response = '' AND f.rating <= 3 AND f.fb_date > ref.d - $1::int AND ($2::text IS NULL OR f.shop = $2)
        ORDER BY f.rating, f.fb_date`,
      [params.feedback_open_days, shop ?? null],
    );
  }

  async feedbackList(q: { shop?: string; period?: string; status?: string; limit?: string; offset?: string }) {
    checkPeriod(q.period);
    const limit = Math.min(500, Math.max(1, Number(q.limit) || 100));
    const offset = Math.max(0, Number(q.offset) || 0);
    if (q.status === 'open') {
      const rows = await this.openFeedback(q.shop || undefined);
      return { total: rows.length, rows: rows.slice(offset, offset + limit) };
    }
    const where = `WHERE ($1::text IS NULL OR shop = $1) AND ($2::text IS NULL OR period = $2) AND ($3::text IS NULL OR ($3 = 'responded') = (response <> ''))`;
    const args = [q.shop || null, q.period || null, q.status === 'responded' || q.status === 'unresponded' ? q.status : null];
    const [{ n }] = await this.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${this.FB} f ${where}`, args);
    const rows = await this.db.query(
      `SELECT shop, order_id AS "orderId", fb_date::text AS date, rating, comments, response FROM ${this.FB} f ${where}
        ORDER BY fb_date DESC, shop LIMIT $4 OFFSET $5`,
      [...args, limit, offset],
    );
    return { total: n, rows };
  }

  // ───────────── 退货 ─────────────

  /** 退货按 店铺 × MSKU 汇总后挂父 ASIN（主数据 Listing，退回销售明细里的映射）。 */
  private async returnLines(period: string, shops: string[] | null) {
    return this.db.query<{
      shop: string; channel: string; msku: string; parentAsin: string; parentName: string | null; reason: string; units: number; aToZ: number; refunded: number;
    }>(
      `WITH m AS (
         SELECT DISTINCT ON (shop, msku) shop, msku, parent_asin FROM (
           SELECT shop_code AS shop, msku, parent_asin, 0 AS pri FROM platform_mdm.listings WHERE parent_asin IS NOT NULL AND parent_asin <> ''
           UNION ALL SELECT shop, msku, parent_asin, 1 FROM l2_sales.sales_rows WHERE active AND parent_asin <> '' AND msku <> ''
         ) x ORDER BY shop, msku, pri)
       SELECT r.shop, r.channel, r.msku, coalesce(m.parent_asin, '') AS "parentAsin", p.name AS "parentName", r.reason,
              sum(r.quantity)::float8 AS units, count(*) FILTER (WHERE r.a_to_z)::int AS "aToZ", coalesce(sum(r.refunded_amount), 0)::float8 AS refunded
         FROM l2_cs.returns r LEFT JOIN m ON m.shop = r.shop AND m.msku = r.msku LEFT JOIN platform_mdm.parent_asins p ON p.asin = m.parent_asin
        WHERE r.active AND r.period = $1 AND ($2::text[] IS NULL OR r.shop = ANY($2))
        GROUP BY 1, 2, 3, 4, 5, 6`,
      [period, shops],
    );
  }

  private async salesUnits(period: string, shops: string[] | null) {
    return this.db.query<{ shop: string; parentAsin: string; units: number }>(
      `SELECT shop, parent_asin AS "parentAsin", sum(units)::float8 AS units FROM l2_sales.sales_rows
        WHERE active AND scope = '' AND period = $1 AND ($2::text[] IS NULL OR shop = ANY($2)) GROUP BY 1, 2`,
      [period, shops],
    );
  }

  /** 退货按父 ASIN：退货量、销量、退货率（≥ 警戒线标红）、原因归类、质量类占比、A-to-Z。 */
  async returnsByParent(period: string, shop?: string) {
    checkPeriod(period);
    const { params } = await this.settings();
    const shops = shop ? [shop] : null;
    const lines = await this.returnLines(period, shops);
    const sales = await this.salesUnits(period, shops);
    const by = new Map<string, { parentAsin: string; parentName: string | null; returned: number; afn: number; mfn: number; quality: number; aToZ: number; refunded: number; reasons: Map<string, number>; groups: Map<string, number> }>();
    for (const l of lines) {
      const k = l.parentAsin || `（未挂父 ASIN）${l.shop}|${l.msku}`;
      const g = by.get(k) ?? { parentAsin: l.parentAsin, parentName: l.parentName, returned: 0, afn: 0, mfn: 0, quality: 0, aToZ: 0, refunded: 0, reasons: new Map(), groups: new Map() };
      const rg = reasonGroup(l.reason, params.reason_groups);
      g.returned += l.units;
      if (l.channel === 'AFN') g.afn += l.units;
      else g.mfn += l.units;
      if (rg.quality) g.quality += l.units;
      g.aToZ += l.aToZ;
      g.refunded += l.refunded;
      g.reasons.set(l.reason || '（未填）', (g.reasons.get(l.reason || '（未填）') ?? 0) + l.units);
      g.groups.set(rg.group, (g.groups.get(rg.group) ?? 0) + l.units);
      by.set(k, g);
    }
    const sold = new Map<string, number>();
    for (const s of sales) sold.set(s.parentAsin, (sold.get(s.parentAsin) ?? 0) + s.units);
    const rows = [...by.entries()].map(([key, g]) => {
      const units = g.parentAsin ? (sold.get(g.parentAsin) ?? 0) : 0;
      const rate = ratio(g.returned, units);
      return {
        key,
        parentAsin: g.parentAsin || null,
        parentName: g.parentName,
        returned: g.returned,
        afn: g.afn,
        mfn: g.mfn,
        sold: units,
        returnRate: rate,
        alert: rate != null && rate >= params.return_rate_alert,
        qualityShare: ratio(g.quality, g.returned),
        aToZ: g.aToZ,
        refunded: Math.round(g.refunded * 100) / 100,
        groups: Object.fromEntries([...g.groups.entries()].sort((a, b) => b[1] - a[1])),
        topReasons: [...g.reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([reason, units]) => ({ reason, units })),
      };
    });
    rows.sort((a, b) => Number(b.alert) - Number(a.alert) || (b.returnRate ?? -1) - (a.returnRate ?? -1) || b.returned - a.returned);
    return { period, alertLine: params.return_rate_alert, rows };
  }

  /** 退货原因分布：归类 → 原因代码。 */
  async returnReasons(period: string, shop?: string) {
    checkPeriod(period);
    const { params } = await this.settings();
    const lines = await this.returnLines(period, shop ? [shop] : null);
    const total = lines.reduce((s, l) => s + l.units, 0);
    const groups = new Map<string, { group: string; quality: boolean; units: number; reasons: Map<string, number> }>();
    for (const l of lines) {
      const rg = reasonGroup(l.reason, params.reason_groups);
      const g = groups.get(rg.group) ?? { group: rg.group, quality: rg.quality, units: 0, reasons: new Map() };
      g.units += l.units;
      g.reasons.set(l.reason || '（未填）', (g.reasons.get(l.reason || '（未填）') ?? 0) + l.units);
      groups.set(rg.group, g);
    }
    return {
      period,
      total,
      groups: [...groups.values()]
        .sort((a, b) => b.units - a.units)
        .map((g) => ({ group: g.group, quality: g.quality, units: g.units, share: ratio(g.units, total), reasons: [...g.reasons.entries()].sort((a, b) => b[1] - a[1]).map(([reason, units]) => ({ reason, units })) })),
    };
  }

  async returnList(q: { shop?: string; period?: string; parent?: string; aToZ?: string; limit?: string; offset?: string }) {
    checkPeriod(q.period);
    const limit = Math.min(500, Math.max(1, Number(q.limit) || 100));
    const offset = Math.max(0, Number(q.offset) || 0);
    const args = [q.shop || null, q.period || null, q.parent || null, q.aToZ === '1'];
    const where = `WHERE r.active AND ($1::text IS NULL OR r.shop = $1) AND ($2::text IS NULL OR r.period = $2) AND (NOT $4 OR r.a_to_z)
                     AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM platform_mdm.listings l WHERE l.shop_code = r.shop AND l.msku = r.msku AND l.parent_asin = $3))`;
    const [{ n }] = await this.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM l2_cs.returns r ${where}`, args);
    const rows = await this.db.query(
      `SELECT r.shop, r.channel, r.return_date::text AS date, r.order_id AS "orderId", r.msku, r.asin, r.quantity::float8 AS quantity, r.reason,
              r.disposition, r.status, r.customer_comment AS comment, r.a_to_z AS "aToZ", r.refunded_amount::float8 AS refunded, r.currency, r.resolution
         FROM l2_cs.returns r ${where} ORDER BY r.return_date DESC, r.id DESC LIMIT $5 OFFSET $6`,
      [...args, limit, offset],
    );
    return { total: n, rows };
  }

  // ───────────── 店铺总览 ─────────────

  /** 店铺 × 月总览：Feedback、退货、账户健康要点。 */
  async overview(period: string) {
    checkPeriod(period);
    const { params, source } = await this.settings();
    const [fb, health, lines, sales, open] = await Promise.all([
      this.feedbackStats(period),
      this.healthAsOf(lastDay(period)),
      this.returnLines(period, null),
      this.salesUnits(period, null),
      this.openFeedback(),
    ]);
    const shops = [...new Set([...fb.map((x) => x.shop), ...health.map((x) => x.shop), ...lines.map((x) => x.shop)])].sort();
    const rows = shops.map((shop) => {
      const f = fb.find((x) => x.shop === shop);
      const h = health.find((x) => x.shop === shop) ?? null;
      const ls = lines.filter((x) => x.shop === shop);
      const returned = ls.reduce((s, l) => s + l.units, 0);
      const quality = ls.filter((l) => reasonGroup(l.reason, params.reason_groups).quality).reduce((s, l) => s + l.units, 0);
      const sold = sales.filter((x) => x.shop === shop).reduce((s, x) => s + x.units, 0);
      return {
        shop,
        agents: params.shop_agents[shop] ?? [],
        feedback: { total: f?.total ?? 0, negative: f?.negative ?? 0, neutral: f?.neutral ?? 0, responded: f?.responded ?? 0, responseRate: ratio(f?.responded ?? 0, f?.total ?? 0), open: open.filter((o) => o.shop === shop).length },
        returns: { units: returned, sold, rate: ratio(returned, sold), qualityShare: ratio(quality, returned), aToZ: ls.reduce((s, l) => s + l.aToZ, 0), refunded: Math.round(ls.reduce((s, l) => s + l.refunded, 0) * 100) / 100 },
        health: h,
      };
    });
    return { period, settings: { source, replyHours: params.reply_hours, negativeMaxRating: params.negative_max_rating, returnRateAlert: params.return_rate_alert }, rows };
  }

  // ───────────── 考核取数 ─────────────

  /** 期内任职岗位带某角色的在职员工。 */
  private async holders(role: string, period: string): Promise<string[]> {
    const rows = await this.db.query<{ empNo: string }>(
      `SELECT DISTINCT e.emp_no AS "empNo" FROM platform_org.employees e
         JOIN platform_org.assignments a ON a.employee_id = e.id AND a.valid_from <= $2::date AND (a.valid_to IS NULL OR a.valid_to >= $1::date)
         JOIN platform_org.position_roles r ON r.position_code = a.position_code AND r.role_code = $3
        WHERE e.status = 'active' ORDER BY 1`,
      [`${period}-01`, lastDay(period), role],
    );
    return rows.map((r) => r.empNo);
  }

  /**
   * 「客服」专项指标（按人按月）：客服岗位人员（角色 customer_service）按 cs_settings.shop_agents 负责的店铺取数，没有登记店铺的按全部店铺（团队口径）。
   * 指标键：消息24小时回复率、平均回复小时、Feedback回复率、差评回复率、差评数、负面反馈率、订单缺陷率、A-to-Z索赔数、拒付数、退货率、质量类退货占比。
   * 账户健康取当月内最新快照（ODR、负面反馈率是亚马逊的滚动窗口口径）；Feedback、退货按发生月。
   */
  async kpiInputs(period: string): Promise<{ type: string; subject: string; metrics: Record<string, number> }[]> {
    if (!PERIOD_RE.test(period)) return [];
    const [hasAny] = await this.db.query<{ n: number }>(
      `SELECT (SELECT count(*) FROM l2_cs.feedback WHERE active AND period = $1) + (SELECT count(*) FROM l2_cs.returns WHERE active AND period = $1)
            + (SELECT count(*) FROM l2_cs.health_metrics WHERE active AND period = $1) AS n`,
      [period],
    );
    if (!Number(hasAny.n)) return [];
    const { params } = await this.settings();
    const staff = await this.holders('customer_service', period);
    if (!staff.length) return [];
    const [fb, health, lines, sales] = await Promise.all([
      this.feedbackStats(period),
      this.healthAsOf(lastDay(period), null, `${period}-01`),
      this.returnLines(period, null),
      this.salesUnits(period, null),
    ]);
    const all = [...new Set([...fb.map((x) => x.shop), ...health.map((x) => x.shop), ...lines.map((x) => x.shop)])];
    const out: { type: string; subject: string; metrics: Record<string, number> }[] = [];
    for (const emp of staff) {
      const mine = Object.entries(params.shop_agents).filter(([, list]) => list.includes(emp)).map(([s]) => s);
      const shops = new Set(mine.length ? mine : all);
      const m: Record<string, number> = { 负责店铺数: shops.size };
      const put = (k: string, v: number | null) => {
        if (v != null && Number.isFinite(v)) m[k] = v;
      };
      const h = health.filter((x) => shops.has(x.shop));
      const under = h.reduce((s, x) => s + x.contact.under, 0);
      const contacts = under + h.reduce((s, x) => s + x.contact.over + x.contact.noResponse, 0);
      put('消息24小时回复率', ratio(under, contacts));
      const hrs = h.filter((x) => x.contact.avgHours != null);
      const w = hrs.reduce((s, x) => s + x.contact.under + x.contact.over, 0);
      put('平均回复小时', hrs.length ? r4(w > 0 ? hrs.reduce((s, x) => s + x.contact.avgHours! * (x.contact.under + x.contact.over), 0) / w : hrs.reduce((s, x) => s + x.contact.avgHours!, 0) / hrs.length) : null);
      const orders = h.reduce((s, x) => s + x.odr.orders, 0);
      if (h.length) {
        // 订单缺陷率：有订单数（SP-API）按缺陷单合计 ÷ 订单合计；否则（领星导出）取各店铺 ODR 的简单平均
        const rated = h.filter((x) => x.odr.all != null);
        put('订单缺陷率', orders > 0 ? ratio(h.reduce((s, x) => s + x.odr.defects, 0), orders) : rated.length ? r4(rated.reduce((s, x) => s + x.odr.all!, 0) / rated.length) : null);
        put('负面反馈率', ratio(h.reduce((s, x) => s + x.negativeFeedback, 0), orders));
        put('A-to-Z索赔数', h.reduce((s, x) => s + x.claims, 0));
        put('拒付数', h.reduce((s, x) => s + x.chargebacks, 0));
      }
      const f = fb.filter((x) => shops.has(x.shop));
      const total = f.reduce((s, x) => s + x.total, 0);
      const neg = f.reduce((s, x) => s + x.negative, 0);
      if (total) {
        put('Feedback回复率', ratio(f.reduce((s, x) => s + x.responded, 0), total));
        put('差评回复率', ratio(f.reduce((s, x) => s + x.negResponded, 0), neg));
      }
      put('差评数', neg);
      const ls = lines.filter((x) => shops.has(x.shop));
      const returned = ls.reduce((s, l) => s + l.units, 0);
      const sold = sales.filter((x) => shops.has(x.shop)).reduce((s, x) => s + x.units, 0);
      if (sold > 0) put('退货率', ratio(returned, sold));
      if (returned > 0) put('质量类退货占比', ratio(ls.filter((l) => reasonGroup(l.reason, params.reason_groups).quality).reduce((s, l) => s + l.units, 0), returned));
      if (Object.keys(m).length > 1) out.push({ type: CS_KPI_TYPE, subject: emp, metrics: m });
    }
    return out;
  }

  async kpiPreview(period: string) {
    checkPeriod(period);
    const rows = await this.kpiInputs(period);
    const { params } = await this.settings();
    const emps = await this.db.query<{ empNo: string; name: string; position: string | null }>(
      `SELECT DISTINCT ON (e.emp_no) e.emp_no AS "empNo", e.name, p.name AS position FROM platform_org.employees e
         LEFT JOIN platform_org.assignments a ON a.employee_id = e.id AND a.is_primary AND a.valid_from <= $2::date AND (a.valid_to IS NULL OR a.valid_to >= $1::date)
         LEFT JOIN platform_org.positions p ON p.code = a.position_code
        WHERE e.emp_no = ANY($3) ORDER BY e.emp_no, a.valid_from DESC`,
      [`${period}-01`, lastDay(period), rows.map((r) => r.subject)],
    );
    const by = new Map(emps.map((e) => [e.empNo, e]));
    return rows.map((r) => {
      const mine = Object.entries(params.shop_agents).filter(([, list]) => list.includes(r.subject)).map(([s]) => s);
      return { empNo: r.subject, name: by.get(r.subject)?.name ?? r.subject, position: by.get(r.subject)?.position ?? null, shops: mine.length ? mine : '全部店铺', metrics: r.metrics };
    });
  }
}
