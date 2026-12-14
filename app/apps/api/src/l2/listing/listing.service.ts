import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigRegistry } from '../../platform/config/config.registry';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser } from '../../platform/identity/permissions';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { MdmService } from '../../platform/mdm/mdm.service';
import { DEFAULT_LISTING_SETTINGS, LISTING_FIELDS, LISTING_SETTINGS, ListingSettings, validateListingSettings } from './listing.config';
import { listingsAllImporter } from './listing.importer';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TZ = 'Asia/Shanghai';
const r4 = (x: number) => Math.round(x * 10000) / 10000;
const lastDay = (d: string) => new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0)).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

interface Pair {
  shop: string;
  day: string;
  prev: string;
  msku: string;
  asin: string | null;
  pAsin: string | null;
  title: string | null;
  pTitle: string | null;
  price: number | null;
  pPrice: number | null;
  status: string | null;
  pStatus: string | null;
  fulfillment: string | null;
  pFulfillment: string | null;
  image: string | null;
  pImage: string | null;
  descHash: string | null;
  pDescHash: string | null;
  shipGroup: string | null;
  pShipGroup: string | null;
  added: boolean;
  removed: boolean;
  parentAsin: string | null;
  parentName: string | null;
}

export interface ListingChange {
  shop: string;
  day: string;
  prev: string;
  msku: string;
  asin: string;
  parentAsin: string | null;
  parentName: string | null;
  field: string;
  fieldName: string;
  before: string | number | null;
  after: string | number | null;
  /** 价格变动幅度（新 ÷ 旧 − 1） */
  pct: number | null;
  flags: string[];
}

/**
 * L2 Listing 变更日志（SP-API S3）：每天一份全部 Listing 报告作为快照，相邻两份逐字段比较得出变更（标题、价格、状态、配送方式、主图、描述、运费模板、绑定 ASIN、上架 / 消失）。
 * 系统外在亚马逊后台或领星里做的改动由此可见（PRD §6.5 系统外动作可见化）：大幅调价、月末调价（§6.4 月末异常动作）、变为不可售单独标出。
 */
@Injectable()
export class ListingService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly configTypes: ConfigRegistry,
    private readonly config: ConfigService,
    private readonly mdm: MdmService,
  ) {}

  onModuleInit() {
    this.ingest.register(listingsAllImporter);
    this.configTypes.register({
      code: LISTING_SETTINGS,
      name: 'Listing 变更日志参数',
      module: 'l2.listing',
      description: '记入变更日志的字段、大幅调价阈值、月末调价天数、视为不可售的状态',
      validate: validateListingSettings,
      lockByPeriod: false,
    });
  }

  async today() {
    return (await this.db.query<{ d: string }>(`SELECT (now() AT TIME ZONE '${TZ}')::date::text AS d`))[0].d;
  }

  async settings(): Promise<{ params: ListingSettings; source: string }> {
    const [v] = await this.config.resolveAll<ListingSettings>(LISTING_SETTINGS, await this.today());
    if (v) return { params: v.params, source: `${v.schemeCode} v${v.versionNo}` };
    return { params: DEFAULT_LISTING_SETTINGS, source: '内置默认' };
  }

  async snapshots() {
    return this.db.query<{ shop: string; snapDate: string; listings: number }>(
      `SELECT shop, snap_date::text AS "snapDate", count(*)::int AS listings FROM l2_listing.snapshots WHERE active GROUP BY 1, 2 ORDER BY 2 DESC, 1`,
    );
  }

  /** 区间内（按快照日）每对相邻快照的差异行。 */
  private async pairs(from: string, to: string, shop: string | null): Promise<Pair[]> {
    const side = (dayCol: string) =>
      `SELECT w.shop, w.snap_date AS day, w.prev, s.msku, s.asin, s.title, s.price::float8 AS price, s.status, s.fulfillment, s.image_url AS image, s.desc_hash, s.ship_group
         FROM w JOIN l2_listing.snapshots s ON s.active AND s.shop = w.shop AND s.snap_date = w.${dayCol}`;
    return this.db.query<Pair>(
      `WITH days AS (SELECT DISTINCT shop, snap_date FROM l2_listing.snapshots WHERE active AND ($3::text IS NULL OR shop = $3)),
       d AS (SELECT shop, snap_date, lag(snap_date) OVER (PARTITION BY shop ORDER BY snap_date) AS prev FROM days),
       w AS (SELECT * FROM d WHERE prev IS NOT NULL AND snap_date BETWEEN $1::date AND $2::date),
       c AS (${side('snap_date')}),
       p AS (${side('prev')}),
       j AS (
         SELECT coalesce(c.shop, p.shop) AS shop, coalesce(c.day, p.day) AS day, coalesce(c.prev, p.prev) AS prev, coalesce(c.msku, p.msku) AS msku,
                c.asin, p.asin AS "pAsin", c.title, p.title AS "pTitle", c.price, p.price AS "pPrice", c.status, p.status AS "pStatus",
                c.fulfillment, p.fulfillment AS "pFulfillment", c.image, p.image AS "pImage", c.desc_hash AS "descHash", p.desc_hash AS "pDescHash",
                c.ship_group AS "shipGroup", p.ship_group AS "pShipGroup", p.msku IS NULL AS added, c.msku IS NULL AS removed
           FROM c FULL JOIN p ON p.shop = c.shop AND p.day = c.day AND p.msku = c.msku
          WHERE c.msku IS NULL OR p.msku IS NULL OR c.title IS DISTINCT FROM p.title OR c.price IS DISTINCT FROM p.price OR c.status IS DISTINCT FROM p.status
             OR c.fulfillment IS DISTINCT FROM p.fulfillment OR c.image IS DISTINCT FROM p.image OR c.desc_hash IS DISTINCT FROM p.desc_hash
             OR c.ship_group IS DISTINCT FROM p.ship_group OR c.asin IS DISTINCT FROM p.asin)
       SELECT j.shop, j.day::text AS day, j.prev::text AS prev, j.msku, j.asin, j."pAsin", j.title, j."pTitle", j.price, j."pPrice", j.status, j."pStatus",
              j.fulfillment, j."pFulfillment", j.image, j."pImage", j."descHash", j."pDescHash", j."shipGroup", j."pShipGroup", j.added, j.removed,
              l.parent_asin AS "parentAsin", pa.name AS "parentName"
         FROM j
         LEFT JOIN LATERAL (SELECT m.parent_asin FROM platform_mdm.listings m WHERE m.msku = j.msku ORDER BY (m.shop_code = j.shop) DESC LIMIT 1) l ON true
         LEFT JOIN platform_mdm.parent_asins pa ON pa.asin = l.parent_asin
        ORDER BY j.day, j.shop, j.msku`,
      [from, to, shop],
    );
  }

  /** 差异行 → 逐字段变更记录（按参数过滤字段、打标记）。 */
  private expand(rows: Pair[], s: ListingSettings): ListingChange[] {
    const watch = new Set(s.watch_fields);
    const inactive = new Set(s.inactive_statuses.map((x) => x.toLowerCase()));
    const out: ListingChange[] = [];
    for (const r of rows) {
      const base = { shop: r.shop, day: r.day, prev: r.prev, msku: r.msku, asin: r.asin ?? r.pAsin ?? '', parentAsin: r.parentAsin, parentName: r.parentName };
      const push = (field: string, before: string | number | null, after: string | number | null, flags: string[] = [], pct: number | null = null) =>
        out.push({ ...base, field, fieldName: field === 'listing' ? 'Listing' : LISTING_FIELDS[field], before, after, pct, flags });
      if (r.added) {
        push('listing', null, '新上架', inactive.has((r.status ?? '').toLowerCase()) ? ['inactive'] : []);
        continue;
      }
      if (r.removed) {
        push('listing', r.pStatus || '在售', '从报告中消失', inactive.has((r.pStatus ?? '').toLowerCase()) ? [] : ['inactive']);
        continue;
      }
      if (watch.has('price') && r.price !== r.pPrice) {
        const pct = r.price != null && r.pPrice ? r4(r.price / r.pPrice - 1) : null;
        const flags: string[] = [];
        if (pct != null && Math.abs(pct) >= s.price_change_alert) flags.push('big_price');
        if (r.day > addDays(lastDay(r.day), -s.month_end_days)) flags.push('month_end');
        push('price', r.pPrice, r.price, flags, pct);
      }
      if (watch.has('status') && (r.status ?? '') !== (r.pStatus ?? '')) {
        const now = inactive.has((r.status ?? '').toLowerCase());
        const was = inactive.has((r.pStatus ?? '').toLowerCase());
        push('status', r.pStatus, r.status, now && !was ? ['inactive'] : !now && was ? ['reactivated'] : []);
      }
      if (watch.has('title') && (r.title ?? '') !== (r.pTitle ?? '')) push('title', r.pTitle, r.title);
      if (watch.has('fulfillment') && (r.fulfillment ?? '') !== (r.pFulfillment ?? '')) push('fulfillment', r.pFulfillment, r.fulfillment);
      if (watch.has('image') && (r.image ?? '') !== (r.pImage ?? '')) push('image', r.pImage, r.image);
      if (watch.has('description') && (r.descHash ?? '') !== (r.pDescHash ?? '')) push('description', r.pDescHash ? '（旧描述）' : '（无）', r.descHash ? '（新描述）' : '（无）');
      if (watch.has('ship_group') && (r.shipGroup ?? '') !== (r.pShipGroup ?? '')) push('ship_group', r.pShipGroup, r.shipGroup);
      if (watch.has('asin') && (r.asin ?? '') !== (r.pAsin ?? '')) push('asin', r.pAsin, r.asin, ['asin_changed']);
    }
    return out;
  }

  private async range(from?: string, to?: string) {
    for (const d of [from, to])
      if (d && (!DATE_RE.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`)) || new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d))
        throw new BadRequestException('日期应为 YYYY-MM-DD');
    if (from && to && from > to) throw new BadRequestException('开始日期不能晚于结束日期');
    const [{ max }] = await this.db.query<{ max: string | null }>(`SELECT max(snap_date)::text AS max FROM l2_listing.snapshots WHERE active`);
    const end = to ?? max ?? (await this.today());
    return { from: from ?? addDays(end, -29), to: end };
  }

  /**
   * 变更日志（数据范围内）：区间默认最近 30 天；可按店铺、父 ASIN、字段、标记（big_price / month_end / inactive）筛选。
   * 汇总：按字段、按父 ASIN 计数，调价里月末天数内的占比。
   */
  async changes(user: AuthUser, q: { from?: string; to?: string; shop?: string; parent?: string; field?: string; flag?: string } = {}) {
    const { from, to } = await this.range(q.from, q.to);
    const { params: s, source } = await this.settings();
    const visible = await this.mdm.parentsInScope(user);
    let rows = this.expand(await this.pairs(from, to, q.shop || null), s).filter((c) => !visible || (c.parentAsin != null && visible.has(c.parentAsin)));
    const byField = new Map<string, number>();
    const byParent = new Map<string, { parentAsin: string | null; parentName: string | null; changes: number; price: number; inactive: number }>();
    let price = 0;
    let monthEnd = 0;
    for (const c of rows) {
      byField.set(c.field, (byField.get(c.field) ?? 0) + 1);
      const k = c.parentAsin ?? '';
      const p = byParent.get(k) ?? { parentAsin: c.parentAsin, parentName: c.parentName, changes: 0, price: 0, inactive: 0 };
      p.changes++;
      if (c.field === 'price') p.price++;
      if (c.flags.includes('inactive')) p.inactive++;
      byParent.set(k, p);
      if (c.field === 'price') {
        price++;
        if (c.flags.includes('month_end')) monthEnd++;
      }
    }
    const summary = {
      changes: rows.length,
      byField: [...byField.entries()].map(([field, n]) => ({ field, name: field === 'listing' ? '上架 / 消失' : LISTING_FIELDS[field], n })).sort((a, b) => b.n - a.n),
      priceChanges: price,
      bigPrice: rows.filter((c) => c.flags.includes('big_price')).length,
      monthEndPrice: monthEnd,
      monthEndShare: price ? r4(monthEnd / price) : null,
      inactive: rows.filter((c) => c.flags.includes('inactive')).length,
    };
    if (q.parent) rows = rows.filter((c) => (c.parentAsin ?? '') === q.parent);
    if (q.field) rows = rows.filter((c) => c.field === q.field);
    if (q.flag) rows = rows.filter((c) => c.flags.includes(q.flag!));
    return {
      from,
      to,
      source,
      settings: s,
      snapshots: await this.snapshots(),
      summary,
      parents: [...byParent.values()].sort((a, b) => b.changes - a.changes),
      total: rows.length,
      rows: rows.slice(-1000).reverse(),
    };
  }

  /**
   * 当前不可售的 Listing（待办用）：店铺最近一份快照里状态属于不可售（或已从报告中消失），而在此前 7 天内的快照里还是可售的。
   * 按店铺 × 父 ASIN 汇总；恢复可售或持续不可售超过 7 天后自动消失（长期下架的不再提醒）。
   */
  async inactiveLatest() {
    const { params: s } = await this.settings();
    const rows = await this.db.query<{ shop: string; day: string; msku: string; status: string | null; lastActive: string; parentAsin: string | null; parentName: string | null }>(
      `WITH last AS (SELECT shop, max(snap_date) AS d FROM l2_listing.snapshots WHERE active GROUP BY shop),
       cur AS (SELECT s.shop, s.msku, s.status FROM l2_listing.snapshots s JOIN last ON s.shop = last.shop AND s.snap_date = last.d WHERE s.active),
       was AS (
         SELECT DISTINCT ON (s.shop, s.msku) s.shop, s.msku, s.snap_date
           FROM l2_listing.snapshots s JOIN last ON s.shop = last.shop AND s.snap_date >= last.d - 7 AND s.snap_date < last.d
          WHERE s.active AND NOT (lower(s.status) = ANY($1::text[]))
          ORDER BY s.shop, s.msku, s.snap_date DESC)
       SELECT w.shop, last.d::text AS day, w.msku, c.status, w.snap_date::text AS "lastActive", l.parent_asin AS "parentAsin", pa.name AS "parentName"
         FROM was w JOIN last ON last.shop = w.shop
         LEFT JOIN cur c ON c.shop = w.shop AND c.msku = w.msku
         LEFT JOIN LATERAL (SELECT m.parent_asin FROM platform_mdm.listings m WHERE m.msku = w.msku ORDER BY (m.shop_code = w.shop) DESC LIMIT 1) l ON true
         LEFT JOIN platform_mdm.parent_asins pa ON pa.asin = l.parent_asin
        WHERE c.msku IS NULL OR lower(c.status) = ANY($1::text[])
        ORDER BY w.shop, w.msku`,
      [s.inactive_statuses.map((x) => x.toLowerCase())],
    );
    const by = new Map<string, { shop: string; day: string; parentAsin: string | null; parentName: string | null; mskus: string[]; since: string }>();
    for (const c of rows) {
      const k = `${c.shop}|${c.parentAsin ?? ''}`;
      const g = by.get(k) ?? { shop: c.shop, day: c.day, parentAsin: c.parentAsin, parentName: c.parentName, mskus: [], since: c.lastActive };
      g.mskus.push(`${c.msku}（${c.status || '已消失'}）`);
      if (c.lastActive < g.since) g.since = c.lastActive;
      by.set(k, g);
    }
    return [...by.values()];
  }
}
