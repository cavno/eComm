import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { AuditService } from '../../platform/audit/audit.service';
import { ConfigRegistry } from '../../platform/config/config.registry';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser } from '../../platform/identity/permissions';
import { commit } from '../../platform/ingest/engine';
import { DIM_COLUMNS, NUM_COLUMNS, SALES_HEADERS } from '../sales/columns';
import { salesImporter } from '../sales/sales.importer';
import { DEFAULT_SALES_REBUILD, RebuildDriver, SALES_REBUILD_SETTINGS, SalesRebuildSettings, validateSalesRebuild } from './rebuild.config';
import { compileRules, fxRate, IGNORE_ITEM, isQtyItem, PAYOUT_ITEM, TXN_COLUMNS, UNCLASSIFIED, withinTolerance } from './settlement.logic';
import { SettlementService } from './settlement.service';

const PERIOD_RE = /^\d{4}-\d{2}$/;
const r2 = (x: number) => Math.round(x * 100) / 100;
const lastDay = (p: string) => new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5, 7)), 0)).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const DESC_SQL = `CASE WHEN msku <> '' AND txn_type ~* '^(order|refund)$' THEN '' ELSE description END`;
const SUM_COLS = TXN_COLUMNS.map((c, i) => `sum(${c})::float8 AS c${i}`).join(', ');
/** 站点代码 → 42 列“国家” */
const COUNTRY: Record<string, string> = {
  US: '美国', CA: '加拿大', MX: '墨西哥', BR: '巴西', UK: '英国', GB: '英国', DE: '德国', FR: '法国', IT: '意大利', ES: '西班牙', NL: '荷兰', SE: '瑞典',
  PL: '波兰', BE: '比利时', TR: '土耳其', JP: '日本', AU: '澳大利亚', SG: '新加坡', AE: '阿联酋', SA: '沙特', IN: '印度',
};
const ITEMS = NUM_COLUMNS.map(([h]) => h as string);
const MONEY = ITEMS.filter((h) => !isQtyItem(h) && !['采购单价', '头程单价', '毛利'].includes(h));
const UNMATCHED_PARENT = '(未匹配父ASIN)';

interface Segment {
  shop: string;
  msku: string;
  from: string;
  to: string;
  owner: string;
  v: Record<string, number>;
}

interface Dims {
  country: string;
  asin: string;
  parentAsin: string;
  itemName: string;
  sku: string;
  parentName: string;
  dept: string;
  category: string;
}

export interface RebuiltRow extends Dims {
  shop: string;
  msku: string;
  date: string;
  owner: string;
  values: Record<string, number>;
}

/**
 * 销售明细重建（SP-API S4 上，结算口径）：不再依赖领星利润报表，用系统里已有的亚马逊数据生成 42 列销售明细——
 *   金额与数量：结算交易按结算中心的归类规则归入 42 列（与结算对账同一套规则），按过账日落到 MSKU；
 *   账户级费用（广告、仓储、优惠券……结算报告里不带 MSKU）：按参数依次用 Data Kiosk 经济数据、广告日报、销量 / 销售额分摊到 MSKU；
 *   维度：店铺、ASIN、父 ASIN、品名、SKU 取 Listing 主数据，部门取父 ASIN 所属事业部，Listing负责人取归属（月中交接按交接日拆行，业绩归属按行起始日找负责人）；
 *   成本：采购 / 头程单价按领星 FBA 库存导出 → 入库单 → 现有销售明细依次取；采购成本、头程成本 = −销量 × 单价；
 *   亚马逊数据里没有的列（补换货量、多渠道销量、国际物流、站外测评）从现有销售明细按 MSKU 沿用。
 * 先与现有销售明细逐列对照，确认后发布：经导入中心按“隔离”写入本月结算口径（同一批次台账，可回滚），没有结算数据的店铺原样沿用现有行。
 */
@Injectable()
export class SalesRebuildService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly configTypes: ConfigRegistry,
    private readonly config: ConfigService,
    private readonly settlement: SettlementService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.configTypes.register({
      code: SALES_REBUILD_SETTINGS,
      name: '销售明细重建参数',
      module: 'l2.finance',
      description: '账户级费用（广告、仓储等）分摊到 MSKU 的依据、Data Kiosk 费用类型对照、从现有销售明细沿用的列、成本单价来源、Listing负责人取哪个归属角色',
      lockByPeriod: false,
      validate: validateSalesRebuild,
    });
  }

  async settings(): Promise<{ params: SalesRebuildSettings; source: string }> {
    const [v] = await this.config.resolveAll<SalesRebuildSettings>(SALES_REBUILD_SETTINGS, await this.settlement.today());
    if (v) return { params: v.params, source: `${v.schemeCode} v${v.versionNo}` };
    return { params: DEFAULT_SALES_REBUILD, source: '内置默认' };
  }

  private async period(p?: string) {
    if (p && !PERIOD_RE.test(p)) throw new BadRequestException('period 应为 YYYY-MM');
    const ps = await this.settlement.periods();
    return { period: p ?? ps[0] ?? null, periods: ps };
  }

  // ───────── 维度与负责人 ─────────

  private async dims() {
    const [listings, parents, shops] = await Promise.all([
      this.db.query<{ shop: string; msku: string; asin: string; parent: string | null; sku: string | null; name: string | null }>(
        `SELECT shop_code AS shop, msku, asin, parent_asin AS parent, sku, name FROM platform_mdm.listings`,
      ),
      this.db.query<{ asin: string; name: string; category: string | null; dept: string | null }>(
        `SELECT p.asin, p.name, p.category, u.name AS dept FROM platform_mdm.parent_asins p
           LEFT JOIN platform_org.org_units u ON u.code = p.bu_unit AND u.version_code = (SELECT code FROM platform_org.org_versions WHERE status = 'active' LIMIT 1)`,
      ),
      this.db.query<{ code: string; marketplace: string | null }>(`SELECT code, marketplace FROM platform_mdm.shops`),
    ]);
    const exact = new Map(listings.map((l) => [`${l.shop}|${l.msku}`, l]));
    const any = new Map<string, (typeof listings)[number]>();
    for (const l of listings) if (!any.has(l.msku)) any.set(l.msku, l);
    const pm = new Map(parents.map((p) => [p.asin, p]));
    const market = new Map(shops.map((s) => [s.code, (s.marketplace ?? '').toUpperCase()]));
    return (shop: string, msku: string): Dims => {
      const l = exact.get(`${shop}|${msku}`) ?? any.get(msku);
      const p = l?.parent ? pm.get(l.parent) : undefined;
      const mk = market.get(shop) || (/-([A-Z]{2})$/.exec(shop)?.[1] ?? '');
      return {
        country: COUNTRY[mk] ?? mk,
        asin: l?.asin ?? '',
        parentAsin: l?.parent ?? '',
        itemName: l?.name ?? '',
        sku: l?.sku ?? '',
        parentName: p?.name ?? (msku ? UNMATCHED_PARENT : '(店铺级费用)'),
        dept: p?.dept ?? '',
        category: p?.category ?? '',
      };
    };
  }

  /** 父 ASIN 在 owner_role 上的负责人：本月内的交接日（拆行边界）与某天的负责人姓名。 */
  private async owners(period: string, role: string) {
    const from = `${period}-01`;
    const to = lastDay(period);
    const rows = await this.db.query<{ parent: string; name: string; ratio: number; vf: string; vt: string | null }>(
      `SELECT o.object_id AS parent, e.name, o.ratio::float8 AS ratio, o.valid_from::text AS vf, o.valid_to::text AS vt
         FROM platform_mdm.ownerships o JOIN platform_org.employees e ON e.id = o.employee_id
        WHERE o.object_type = 'parent_asin' AND o.role_code = $1 AND o.valid_from <= $3::date AND (o.valid_to IS NULL OR o.valid_to >= $2::date)`,
      [role, from, to],
    );
    const by = new Map<string, typeof rows>();
    for (const r of rows) by.set(r.parent, [...(by.get(r.parent) ?? []), r]);
    return {
      /** 本月的分段 [起, 止]：在交接日（valid_from、valid_to 次日）处切开 */
      segments(parent: string): [string, string][] {
        const cuts = new Set<string>();
        for (const r of by.get(parent) ?? []) {
          if (r.vf > from && r.vf <= to) cuts.add(r.vf);
          if (r.vt && addDays(r.vt, 1) > from && addDays(r.vt, 1) <= to) cuts.add(addDays(r.vt, 1));
        }
        const starts = [from, ...[...cuts].sort()];
        return starts.map((s, i) => [s, i + 1 < starts.length ? addDays(starts[i + 1], -1) : to]);
      },
      on(parent: string, day: string) {
        const list = (by.get(parent) ?? []).filter((r) => r.vf <= day && (!r.vt || r.vt >= day)).sort((a, b) => b.ratio - a.ratio);
        return list.map((r) => r.name).join('、');
      },
    };
  }

  // ───────── 成本单价 ─────────

  /** MSKU → 采购 / 头程单价及来源（按 cost_sources 依次取，两项分别找）。 */
  private async unitCosts(period: string, sources: SalesRebuildSettings['cost_sources']) {
    const end = lastDay(period);
    const [stock, inbound, sales, listings] = await Promise.all([
      this.db.query<{ msku: string; purchase: number; firstleg: number }>(
        `SELECT DISTINCT ON (msku) msku, unit_cost::float8 AS purchase, unit_firstleg::float8 AS firstleg
           FROM l2_supply.fba_stock WHERE active AND msku <> '' AND unit_cost > 0
          ORDER BY msku, (snap_date <= $1::date) DESC, (cost_source = 'lx') DESC, CASE WHEN snap_date <= $1::date THEN -extract(epoch FROM snap_date) ELSE extract(epoch FROM snap_date) END`,
        [end],
      ),
      this.db.query<{ sku: string; purchase: number }>(
        `SELECT sku, (sum(unit_cost * coalesce(good_qty, qty)) / nullif(sum(coalesce(good_qty, qty)), 0))::float8 AS purchase
           FROM l2_supply.inbounds WHERE active AND sku <> '' AND unit_cost > 0 AND received_at::date BETWEEN $1::date - 180 AND $1::date GROUP BY sku`,
        [end],
      ),
      this.db.query<{ shop: string; msku: string; purchase: number; firstleg: number }>(
        `SELECT DISTINCT ON (shop, msku) shop, msku, unit_purchase_cost::float8 AS purchase, unit_firstleg_cost::float8 AS firstleg
           FROM l2_sales.sales_rows WHERE active AND scope = '' AND msku <> '' AND period <= $1 AND (unit_purchase_cost > 0 OR unit_firstleg_cost > 0)
          ORDER BY shop, msku, period DESC, date_from DESC`,
        [period],
      ),
      this.db.query<{ shop: string; msku: string; sku: string | null }>(`SELECT shop_code AS shop, msku, sku FROM platform_mdm.listings`),
    ]);
    const st = new Map(stock.map((r) => [r.msku, r]));
    const ib = new Map(inbound.map((r) => [r.sku, r.purchase]));
    const sr = new Map(sales.map((r) => [`${r.shop}|${r.msku}`, r]));
    const skuOf = new Map(listings.map((l) => [`${l.shop}|${l.msku}`, l.sku ?? '']));
    return (shop: string, msku: string) => {
      let purchase: [number, string] | null = null;
      let firstleg: [number, string] | null = null;
      for (const src of sources) {
        if (src === 'fba_stock' && st.has(msku)) {
          const x = st.get(msku)!;
          purchase ??= x.purchase > 0 ? [x.purchase, 'fba_stock'] : null;
          firstleg ??= x.firstleg > 0 ? [x.firstleg, 'fba_stock'] : null;
        }
        if (src === 'inbound') {
          const v = ib.get(skuOf.get(`${shop}|${msku}`) ?? '');
          purchase ??= v ? [Math.round(v * 10000) / 10000, 'inbound'] : null;
        }
        if (src === 'sales_rows' && sr.has(`${shop}|${msku}`)) {
          const x = sr.get(`${shop}|${msku}`)!;
          purchase ??= x.purchase > 0 ? [x.purchase, 'sales_rows'] : null;
          firstleg ??= x.firstleg > 0 ? [x.firstleg, 'sales_rows'] : null;
        }
      }
      return { purchase: purchase?.[0] ?? 0, purchaseSource: purchase?.[1] ?? '', firstleg: firstleg?.[0] ?? 0, firstlegSource: firstleg?.[1] ?? '' };
    };
  }

  // ───────── 重建 ─────────

  /**
   * 重建某月结算口径的 42 列销售明细（只针对有结算交易的店铺）。
   * 返回行（记账币种）与过程信息：未分类交易、分摊方式、成本来源、沿用列。
   */
  async build(p?: string) {
    const { period, periods } = await this.period(p);
    const { params: s } = await this.settlement.settings();
    const { params: rs, source } = await this.settings();
    if (!period) return { period: null, periods, source, settings: rs, rows: [] as RebuiltRow[], shops: [] as string[], allocations: [], costs: [], carried: [], warnings: [] as string[] };
    const classify = compileRules(s);
    const [sku, acct, currencyOf, dimsOf, owners, costOf] = await Promise.all([
      this.db.query<Record<string, unknown>>(
        `SELECT shop, msku, posted_date::text AS day, txn_type, ${DESC_SQL} AS description, ${SUM_COLS}
           FROM l2_finance.settlement_txns WHERE active AND period = $1 AND msku <> '' GROUP BY 1, 2, 3, 4, 5`,
        [period],
      ),
      this.db.query<Record<string, unknown>>(
        `SELECT shop, txn_type, description, ${SUM_COLS} FROM l2_finance.settlement_txns WHERE active AND period = $1 AND msku = '' GROUP BY 1, 2, 3`,
        [period],
      ),
      this.settlement.shopCurrencies(s, period),
      this.dims(),
      this.owners(period, rs.owner_role),
      this.unitCosts(period, rs.cost_sources),
    ]);
    const warnings: string[] = [];
    const noRate = new Set<string>();
    const fx = (shop: string) => {
      const r = fxRate(s, currencyOf(shop), period);
      if (r == null) noRate.add(`${shop}（${currencyOf(shop)}）`);
      return r ?? 0;
    };
    const unclassified = new Map<string, number>();
    // 分段：店铺 × MSKU × 负责人区间
    const segs = new Map<string, Segment[]>();
    const segsOf = (shop: string, msku: string) => {
      const k = `${shop}|${msku}`;
      if (!segs.has(k)) {
        const parent = dimsOf(shop, msku).parentAsin;
        const ranges = parent ? owners.segments(parent) : ([[`${period}-01`, lastDay(period)]] as [string, string][]);
        segs.set(k, ranges.map(([from, to]) => ({ shop, msku, from, to, owner: parent ? owners.on(parent, from) : '', v: {} })));
      }
      return segs.get(k)!;
    };
    const add = (g: Segment, item: string, v: number) => (g.v[item] = (g.v[item] ?? 0) + v);
    for (const r of sku) {
      const shop = String(r.shop);
      const msku = String(r.msku);
      const d = String(r.day);
      const rate = fx(shop);
      const g = segsOf(shop, msku).find((x) => x.from <= d && d <= x.to) ?? segsOf(shop, msku).at(-1)!;
      TXN_COLUMNS.forEach((col, i) => {
        const v = Number(r[`c${i}`]) || 0;
        if (!v) return;
        const item = classify(String(r.txn_type), String(r.description), col) ?? UNCLASSIFIED;
        if (item === IGNORE_ITEM || item === PAYOUT_ITEM) return;
        if (item === UNCLASSIFIED) {
          unclassified.set(shop, (unclassified.get(shop) ?? 0) + v * rate);
          return;
        }
        add(g, item, col === 'quantity' ? v : v * rate);
      });
    }
    // 账户级费用池：店铺 × 费用项
    const pools = new Map<string, Map<string, number>>();
    for (const r of acct) {
      const shop = String(r.shop);
      const rate = fx(shop);
      TXN_COLUMNS.forEach((col, i) => {
        const v = Number(r[`c${i}`]) || 0;
        if (!v || col === 'quantity') return;
        const item = classify(String(r.txn_type), String(r.description), col) ?? UNCLASSIFIED;
        if (item === IGNORE_ITEM || item === PAYOUT_ITEM) return;
        if (item === UNCLASSIFIED) {
          unclassified.set(shop, (unclassified.get(shop) ?? 0) + v * rate);
          return;
        }
        const m = pools.get(shop) ?? new Map<string, number>();
        m.set(item, (m.get(item) ?? 0) + v * rate);
        pools.set(shop, m);
      });
    }
    const shops = [...new Set([...sku.map((r) => String(r.shop)), ...acct.map((r) => String(r.shop))])].sort();

    // 分摊依据
    const feeMap = rs.economics_fee_map.map((m) => ({ re: new RegExp(m.pattern, 'i'), item: m.item }));
    const econItem = (type: string, isAd: boolean) => feeMap.find((m) => m.re.test(type))?.item ?? (isAd ? '广告费' : null);
    const econ = await this.db.query<{ shop: string; msku: string; fees: { type: string; amount: number }[]; ads: { type: string; amount: number }[] }>(
      `SELECT shop, msku, fees, ads FROM l2_sales.economics WHERE active AND period = $1 AND msku <> ''`,
      [period],
    );
    const econW = new Map<string, number>(); // shop|item|msku → 金额
    for (const e of econ) {
      for (const f of e.fees ?? []) {
        const item = econItem(f.type, false);
        if (item) econW.set(`${e.shop}|${item}|${e.msku}`, (econW.get(`${e.shop}|${item}|${e.msku}`) ?? 0) + Math.abs(Number(f.amount) || 0));
      }
      for (const a of e.ads ?? []) {
        const item = econItem(a.type, true);
        if (item) econW.set(`${e.shop}|${item}|${e.msku}`, (econW.get(`${e.shop}|${item}|${e.msku}`) ?? 0) + Math.abs(Number(a.amount) || 0));
      }
    }
    const adsDaily = await this.db.query<{ shop: string; msku: string; day: string; spend: number }>(
      `SELECT shop, msku, day::text AS day, sum(spend)::float8 AS spend FROM l2_ads.ad_daily WHERE active AND period = $1 AND msku <> '' GROUP BY 1, 2, 3`,
      [period],
    );
    const shopSegs = (shop: string) => [...segs.values()].flat().filter((g) => g.shop === shop);
    /** 段内按 销售额 → 销量 → 天数 的比例拆 MSKU 级权重 */
    const splitMsku = (list: Segment[], w: number, out: Map<Segment, number>) => {
      const base = (g: Segment) => Math.abs(g.v['销售额'] ?? 0);
      const units = (g: Segment) => Math.abs(g.v['销量'] ?? 0);
      const days = (g: Segment) => (Date.parse(g.to) - Date.parse(g.from)) / 86400_000 + 1;
      const f = [base, units, days].find((fn) => list.reduce((t, g) => t + fn(g), 0) > 0) ?? days;
      const tot = list.reduce((t, g) => t + f(g), 0);
      for (const g of list) out.set(g, (out.get(g) ?? 0) + (w * f(g)) / tot);
    };
    const weights = (shop: string, item: string, driver: RebuildDriver): Map<Segment, number> => {
      const out = new Map<Segment, number>();
      const list = shopSegs(shop);
      if (driver === 'units' || driver === 'sales') {
        for (const g of list) {
          const w = Math.abs(g.v[driver === 'units' ? '销量' : '销售额'] ?? 0);
          if (w) out.set(g, w);
        }
      } else if (driver === 'economics') {
        const byMsku = new Map<string, Segment[]>();
        for (const g of list) byMsku.set(g.msku, [...(byMsku.get(g.msku) ?? []), g]);
        for (const [k, w] of econW) {
          const [sh, it, msku] = k.split('|');
          if (sh !== shop || it !== item || !w) continue;
          splitMsku(byMsku.get(msku) ?? segsOf(shop, msku), w, out);
        }
      } else if (driver === 'ads_daily') {
        for (const a of adsDaily.filter((x) => x.shop === shop && x.spend)) {
          const g = segsOf(shop, a.msku).find((x) => x.from <= a.day && a.day <= x.to) ?? segsOf(shop, a.msku)[0];
          out.set(g, (out.get(g) ?? 0) + a.spend);
        }
      }
      return out;
    };
    const allocations: { shop: string; item: string; amount: number; driver: string; mskus: number }[] = [];
    for (const shop of shops) {
      for (const [item, amount] of pools.get(shop) ?? []) {
        if (Math.abs(amount) < 0.005) continue;
        const drivers = rs.allocation.find((a) => a.item === item)?.drivers ?? rs.default_drivers;
        let used = '';
        let w = new Map<Segment, number>();
        for (const d of drivers) {
          w = weights(shop, item, d);
          if ([...w.values()].reduce((t, x) => t + x, 0) > 0) {
            used = d;
            break;
          }
        }
        const tot = [...w.values()].reduce((t, x) => t + x, 0);
        if (!used) {
          // 本店本月没有任何 MSKU 数据：记一行店铺级费用（MSKU 为空）
          const g = segsOf(shop, '')[0];
          add(g, item, amount);
          allocations.push({ shop, item, amount: r2(amount), driver: 'none', mskus: 0 });
          continue;
        }
        for (const [g, x] of w) add(g, item, (amount * x) / tot);
        allocations.push({ shop, item, amount: r2(amount), driver: used, mskus: new Set([...w.keys()].map((g) => g.msku)).size });
      }
    }

    // 沿用列：现有销售明细（结算口径）同店铺 × MSKU 的合计，按段的销售额拆
    const carried: { column: string; amount: number; lost: number }[] = [];
    if (rs.carry_columns.length) {
      const cols = rs.carry_columns.map((h) => NUM_COLUMNS.find(([x]) => x === h)![1]);
      const cur = await this.db.query<Record<string, unknown>>(
        `SELECT shop, msku, ${cols.map((c, i) => `sum(${c})::float8 AS k${i}`).join(', ')} FROM l2_sales.sales_rows
          WHERE active AND scope = '' AND period = $1 AND shop = ANY($2) GROUP BY 1, 2`,
        [period, shops],
      );
      rs.carry_columns.forEach((h, i) => {
        let amount = 0;
        let lost = 0;
        for (const r of cur) {
          const v = Number(r[`k${i}`]) || 0;
          if (!v) continue;
          const list = segs.get(`${r.shop}|${r.msku}`);
          if (!list) {
            lost += v;
            continue;
          }
          const w = new Map<Segment, number>();
          splitMsku(list, 1, w);
          for (const [g, x] of w) add(g, h, v * x);
          amount += v;
        }
        if (amount || lost) carried.push({ column: h, amount: r2(amount), lost: r2(lost) });
      });
    }

    // 成本、毛利、维度
    const costs = new Map<string, ReturnType<typeof costOf>>();
    const rows: RebuiltRow[] = [];
    for (const g of [...segs.values()].flat()) {
      if (!Object.values(g.v).some((x) => Math.abs(x) >= 0.005)) continue;
      const c = costOf(g.shop, g.msku);
      if (g.msku) costs.set(`${g.shop}|${g.msku}`, c);
      const units = Math.round(g.v['销量'] ?? 0);
      const values: Record<string, number> = {};
      for (const h of ITEMS) values[h] = isQtyItem(h) ? Math.round(g.v[h] ?? 0) : r2(g.v[h] ?? 0);
      values['销量'] = units;
      values['采购单价'] = c.purchase;
      values['头程单价'] = c.firstleg;
      values['采购成本'] = r2(-units * c.purchase);
      values['头程成本'] = r2(-units * c.firstleg);
      values['毛利'] = r2(MONEY.reduce((t, h) => t + values[h], 0));
      const d = dimsOf(g.shop, g.msku);
      rows.push({ ...d, shop: g.shop, msku: g.msku, date: `${g.from}~${g.to}`, owner: g.owner, values });
    }
    rows.sort((a, b) => a.shop.localeCompare(b.shop) || a.parentAsin.localeCompare(b.parentAsin) || a.msku.localeCompare(b.msku) || a.date.localeCompare(b.date));
    if (noRate.size) warnings.push(`缺少汇率：${[...noRate].join('、')}，已按 0 换算，请在结算对账参数里补充`);
    for (const [shop, v] of unclassified) warnings.push(`${shop} 有未分类的结算交易（${r2(v)} 元）没有计入，请在结算中心“待处理”里补规则`);
    const noCost = [...costs].filter(([, c]) => !c.purchase).map(([k]) => k.split('|')[1]);
    if (noCost.length) warnings.push(`${noCost.length} 个 MSKU 找不到采购单价，采购成本按 0：${noCost.slice(0, 10).join('、')}${noCost.length > 10 ? ' …' : ''}`);
    const noParent = rows.filter((r) => r.msku && !r.parentAsin).map((r) => r.msku);
    if (noParent.length) warnings.push(`${new Set(noParent).size} 个 MSKU 不在 Listing 主数据或未挂父 ASIN，不参与业绩归属：${[...new Set(noParent)].slice(0, 10).join('、')}`);
    const lostCarry = carried.filter((c) => Math.abs(c.lost) > 0.005);
    if (lostCarry.length) warnings.push(`沿用列里有 MSKU 本月没有结算数据，未能沿用：${lostCarry.map((c) => `${c.column} ${c.lost}`).join('、')}`);
    return {
      period,
      periods,
      source,
      settings: rs,
      currency: s.report_currency,
      shops,
      rows,
      allocations,
      costs: [...costs].map(([k, c]) => ({ shop: k.split('|')[0], msku: k.split('|')[1], ...c })).sort((a, b) => a.shop.localeCompare(b.shop) || a.msku.localeCompare(b.msku)),
      carried,
      warnings,
    };
  }

  /**
   * 与现有销售明细（结算口径，同月同店铺）逐列对照：店铺层每列、父 ASIN 层每列，容差同结算对账。
   */
  async compare(p?: string) {
    const b = await this.build(p);
    if (!b.period) return { ...b, columns: [], shopsCompare: [], parents: [], summary: null };
    const { params: s } = await this.settlement.settings();
    const cols = NUM_COLUMNS.filter(([h]) => !['采购单价', '头程单价'].includes(h));
    const cur = await this.db.query<Record<string, unknown>>(
      `SELECT shop, parent_asin AS parent, max(parent_name) AS "parentName", count(*)::int AS lines, ${cols.map(([, c], i) => `sum(${c})::float8 AS k${i}`).join(', ')}
         FROM l2_sales.sales_rows WHERE active AND scope = '' AND period = $1 AND shop = ANY($2) GROUP BY 1, 2`,
      [b.period, b.shops],
    );
    const key = (shop: string, parent: string) => `${shop}|${parent}`;
    const curMap = new Map(cur.map((r) => [key(String(r.shop), String(r.parent)), r]));
    const reb = new Map<string, { shop: string; parent: string; parentName: string; lines: number; v: Record<string, number> }>();
    for (const r of b.rows) {
      const k = key(r.shop, r.parentAsin);
      const x = reb.get(k) ?? { shop: r.shop, parent: r.parentAsin, parentName: r.parentName, lines: 0, v: {} };
      x.lines++;
      for (const [h] of cols) x.v[h] = (x.v[h] ?? 0) + r.values[h];
      reb.set(k, x);
    }
    const ok = (h: string, a: number, c: number) => (isQtyItem(h) ? Math.abs(a - c) < 0.5 : withinTolerance(s, a, c));
    const cell = (h: string, a: number, c: number) => ({ column: h, rebuilt: r2(a), current: r2(c), diff: r2(a - c), ok: ok(h, a, c) });
    const parents = [...new Set([...reb.keys(), ...curMap.keys()])].sort().map((k) => {
      const [shop, parent] = k.split('|');
      const r = reb.get(k);
      const c = curMap.get(k);
      const cells = cols.map(([h], i) => cell(h, r?.v[h] ?? 0, Number(c?.[`k${i}`]) || 0)).filter((x) => Math.abs(x.rebuilt) > 0.004 || Math.abs(x.current) > 0.004);
      return { shop, parentAsin: parent, parentName: r?.parentName ?? String(c?.parentName ?? ''), rebuiltLines: r?.lines ?? 0, currentLines: Number(c?.lines ?? 0), cells, diffs: cells.filter((x) => !x.ok).length };
    });
    const shopsCompare = b.shops.map((shop) => {
      const ps = parents.filter((x) => x.shop === shop);
      const cells = cols
        .map(([h]) => cell(h, ps.reduce((t, x) => t + (x.cells.find((y) => y.column === h)?.rebuilt ?? 0), 0), ps.reduce((t, x) => t + (x.cells.find((y) => y.column === h)?.current ?? 0), 0)))
        .filter((x) => Math.abs(x.rebuilt) > 0.004 || Math.abs(x.current) > 0.004);
      return { shop, cells, diffs: cells.filter((x) => !x.ok).length };
    });
    const columns = cols.map(([h]) => {
      const a = shopsCompare.reduce((t, x) => t + (x.cells.find((y) => y.column === h)?.rebuilt ?? 0), 0);
      const c = shopsCompare.reduce((t, x) => t + (x.cells.find((y) => y.column === h)?.current ?? 0), 0);
      return { ...cell(h, a, c), carried: b.settings.carry_columns.includes(h) };
    });
    return {
      ...b,
      columns,
      shopsCompare,
      parents,
      summary: {
        rows: b.rows.length,
        currentRows: cur.reduce((t, x) => t + Number(x.lines), 0),
        shops: b.shops.length,
        columnDiffs: columns.filter((x) => !x.ok).length,
        parentDiffs: parents.reduce((t, x) => t + x.diffs, 0),
        gross: r2(b.rows.reduce((t, r) => t + r.values['毛利'], 0)),
        currentGross: columns.find((x) => x.column === '毛利')?.current ?? 0,
      },
    };
  }

  /** 重建结果 → 42 列二维表（表头 + 行），与领星导出、导入中心的销售明细格式一致。 */
  private toAoa(rows: RebuiltRow[]): (string | number)[][] {
    const dim = (r: RebuiltRow): Record<string, string> => ({
      国家: r.country, 日期: r.date, MSKU: r.msku, ASIN: r.asin, 父ASIN: r.parentAsin, 店铺: r.shop, 品名: r.itemName, SKU: r.sku,
      父品名汇总: r.parentName, Listing负责人: r.owner, 部门: r.dept, 分类: r.category,
    });
    return [SALES_HEADERS as string[], ...rows.map((r) => [...DIM_COLUMNS.map(([h]) => dim(r)[h]), ...NUM_COLUMNS.map(([h]) => r.values[h])])];
  }

  /** 下载重建结果（42 列 XLSX），可与领星导出并排核对。 */
  async exportXlsx(p?: string) {
    const b = await this.build(p);
    if (!b.period) throw new BadRequestException('还没有结算交易数据');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(`结算口径 ${b.period}`);
    for (const r of this.toAoa(b.rows)) ws.addRow(r);
    ws.getRow(1).font = { bold: true };
    return { fileName: `销售明细重建_结算口径_${b.period}.xlsx`, buffer: Buffer.from(await wb.xlsx.writeBuffer()) };
  }

  /**
   * 发布：重建行 + 没有结算数据的店铺的现有行，经导入中心按“隔离”写入本月结算口径销售明细（停用本月全部旧行，可在导入中心回滚）。
   */
  async publish(user: AuthUser, p: string) {
    if (!PERIOD_RE.test(p ?? '')) throw new BadRequestException('period 应为 YYYY-MM');
    const b = await this.build(p);
    if (!b.period || !b.rows.length) throw new BadRequestException(`${p} 没有可重建的结算交易`);
    const keepCols = [...DIM_COLUMNS.map(([, c]) => c), ...NUM_COLUMNS.map(([, c]) => c)];
    const others = await this.db.query<Record<string, unknown>>(
      `SELECT ${keepCols.join(', ')} FROM l2_sales.sales_rows WHERE active AND scope = '' AND period = $1 AND NOT (shop = ANY($2)) ORDER BY id`,
      [b.period, b.shops],
    );
    const aoa = [
      ...this.toAoa(b.rows),
      ...others.map((r) => [...DIM_COLUMNS.map(([, c]) => String(r[c] ?? '')), ...NUM_COLUMNS.map(([, c]) => Number(r[c]) || 0)]),
    ];
    const parsed = salesImporter.parse(aoa, { label: `SP-API 重建 ${b.period}` });
    if (parsed.fatal) throw new BadRequestException(parsed.fatal);
    const label = `SP-API 重建 ${b.period}`;
    const fileName = `销售明细重建_结算口径_${b.period}.xlsx`;
    const sha256 = createHash('sha256').update(JSON.stringify(aoa)).digest('hex');
    if (others.length) parsed.issues.warnings.push(`${others.length} 行来自没有结算数据的店铺，原样沿用现有销售明细`);
    parsed.issues.warnings.push(...b.warnings);
    const out = await this.db.tx((c) => commit(c, salesImporter, { parsed, sha256, label }, { fileName, mode: 'isolate', userId: user.id }));
    await this.audit.record({
      action: 'sales.rebuild_published',
      actorId: user.id,
      actorName: user.username,
      objectType: 'ingest_batch',
      objectId: String(out.batchId),
      detail: { period: b.period, shops: b.shops, rebuilt: b.rows.length, kept: others.length, ...out.stats },
    });
    return { batchId: out.batchId, period: b.period, rebuilt: b.rows.length, kept: others.length, stats: out.stats, warnings: parsed.issues.warnings };
  }
}
