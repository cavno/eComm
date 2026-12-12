import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '../../platform/config/config.service';
import { ConfigRegistry } from '../../platform/config/config.registry';
import { DbService } from '../../platform/db/db.service';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { SalesService } from '../sales/sales.service';
import { settlementImporter, settlementV2Importer } from './settlement.importer';
import {
  compileRules,
  DEFAULT_SETTLEMENT_SETTINGS,
  fxRate,
  IGNORE_ITEM,
  isQtyItem,
  PAYOUT_ITEM,
  SETTLEMENT_SETTINGS,
  SettlementSettings,
  TXN_COLUMN_LABEL,
  TXN_COLUMNS,
  UNCLASSIFIED,
  validateSettlementSettings,
} from './settlement.logic';

const TZ = 'Asia/Shanghai';
const PERIOD_RE = /^\d{4}-\d{2}$/;
const r2 = (x: number) => Math.round(x * 100) / 100;
const TRANSFER_SQL = `txn_type ~* '^transfer$'`;
/** 订单 / 退款行的描述是商品标题：费用构成里按 MSKU 已足够，标题折叠为一组 */
const DESC_SQL = `CASE WHEN msku <> '' AND txn_type ~* '^(order|refund)$' THEN '' ELSE description END`;
const SUM_COLS = TXN_COLUMNS.map((c, i) => `sum(${c})::float8 AS c${i}`).join(', ');

export interface ItemCompare {
  item: string;
  settlement: number;
  sales: number;
  diff: number;
  ok: boolean;
  /** shop = 结算报告里这项是账户级（不带 MSKU），只能在店铺层对账 */
  level: 'sku' | 'shop';
}

interface Agg {
  shop: string;
  msku: string;
  txnType: string;
  description: string;
  lines: number;
  sums: number[];
}

/**
 * L2 财务 · 结算中心（阶段 3 ①，只读切片）：亚马逊结算交易明细按配置规则归入 42 列费用项，
 * 换算成记账币种后与销售明细（结算口径）逐店铺、逐父 ASIN × 月对账；按结算编号跟踪回款。
 * 订单级数据量大（月 5–30 万行），所有汇总在数据库内按 (店铺, MSKU, 类型, 描述) 分组完成，规则只作用于分组结果。
 */
@Injectable()
export class SettlementService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly configTypes: ConfigRegistry,
    private readonly config: ConfigService,
    private readonly sales: SalesService,
  ) {}

  onModuleInit() {
    this.ingest.register(settlementImporter);
    this.ingest.register(settlementV2Importer);
    this.configTypes.register({
      code: SETTLEMENT_SETTINGS,
      name: '结算对账参数',
      module: 'l2.finance',
      description: '记账币种与汇率（按币种、可按月覆盖）、商城 / 店铺币种、对账容差、参与对账的 42 列费用项，以及结算交易（类型 + 描述 + 列）→ 费用项的归类规则',
      lockByPeriod: false,
      validate: validateSettlementSettings,
    });
  }

  async today() {
    return (await this.db.query<{ d: string }>(`SELECT (now() AT TIME ZONE '${TZ}')::date::text AS d`))[0].d;
  }

  async settings(on?: string) {
    const [v] = await this.config.resolveAll<SettlementSettings>(SETTLEMENT_SETTINGS, on ?? (await this.today()));
    if (v) return { params: v.params, source: `${v.schemeCode} v${v.versionNo}` };
    return { params: DEFAULT_SETTLEMENT_SETTINGS, source: '内置默认' };
  }

  async periods(): Promise<string[]> {
    return (await this.db.query<{ period: string }>(`SELECT DISTINCT period FROM l2_finance.settlement_txns WHERE active ORDER BY period DESC`)).map((r) => r.period);
  }

  private async period(p?: string) {
    if (p && !PERIOD_RE.test(p)) throw new BadRequestException('period 应为 YYYY-MM');
    const ps = await this.periods();
    return p ?? ps[0] ?? null;
  }

  /** 店铺币种：配置指定 > 报告自带的币种 > 交易最多的商城 > 默认币种。 */
  private async shopCurrencies(s: SettlementSettings, period: string | null) {
    const [rows, own] = await Promise.all([
      this.db.query<{ shop: string; marketplace: string; n: number }>(
        `SELECT shop, lower(marketplace) AS marketplace, count(*)::int AS n FROM l2_finance.settlement_txns
          WHERE active AND marketplace <> '' ${period ? 'AND period = $1' : ''} GROUP BY 1, 2 ORDER BY 1, 3 DESC`,
        period ? [period] : [],
      ),
      this.db.query<{ shop: string; currency: string; n: number }>(
        `SELECT shop, currency, count(*)::int AS n FROM l2_finance.settlement_txns
          WHERE active AND currency <> '' ${period ? 'AND period = $1' : ''} GROUP BY 1, 2 ORDER BY 1, 3 DESC`,
        period ? [period] : [],
      ),
    ]);
    const out = new Map<string, string>();
    for (const r of own) if (!out.has(r.shop)) out.set(r.shop, r.currency);
    for (const r of rows) if (!out.has(r.shop) && s.marketplace_currency[r.marketplace]) out.set(r.shop, s.marketplace_currency[r.marketplace]);
    return (shop: string) => s.shop_currency[shop] ?? out.get(shop) ?? s.default_currency;
  }

  private async aggregate(where: string, params: unknown[]): Promise<Agg[]> {
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT shop, msku, txn_type, ${DESC_SQL} AS description, count(*)::int AS lines, ${SUM_COLS}
         FROM l2_finance.settlement_txns WHERE active AND ${where} GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4`,
      params,
    );
    return rows.map((r) => ({
      shop: String(r.shop),
      msku: String(r.msku),
      txnType: String(r.txn_type),
      description: String(r.description),
      lines: Number(r.lines),
      sums: TXN_COLUMNS.map((_, i) => Number(r[`c${i}`]) || 0),
    }));
  }

  /** MSKU → 父 ASIN（Listing 主数据，同店铺优先）。 */
  private async parentOf() {
    const rows = await this.db.query<{ shop: string; msku: string; parent: string | null }>(`SELECT shop_code AS shop, msku, parent_asin AS parent FROM platform_mdm.listings`);
    const exact = new Map(rows.map((r) => [`${r.shop}|${r.msku}`, r.parent]));
    const any = new Map<string, string>();
    for (const r of rows) if (r.parent && !any.has(r.msku)) any.set(r.msku, r.parent);
    return (shop: string, msku: string): { parent: string; known: boolean } => {
      const k = `${shop}|${msku}`;
      if (exact.has(k)) return { parent: exact.get(k) ?? any.get(msku) ?? '', known: true };
      return { parent: any.get(msku) ?? '', known: any.has(msku) };
    };
  }

  /**
   * 月度对账：
   * - 店铺层：每个费用项，结算（含账户级费用，如广告、仓储）合计 vs 销售明细合计；
   * - 父 ASIN 层：只比较结算里带 MSKU 的费用项（账户级费用在销售明细里是分摊值，逐父 ASIN 比较没有意义）；
   * - 未匹配 MSKU、未分类交易、行合计不平的行单列出来。
   */
  async reconcile(p?: string) {
    const period = await this.period(p);
    const { params: s, source } = await this.settings();
    if (!period) return { period: null, periods: [], source, currency: s.report_currency, shops: [], parents: [], unmatched: [], unclassified: [], integrity: { badRows: 0 }, summary: null };
    const [aggs, currencyOf, parentOf, salesRows, periods, integrity] = await Promise.all([
      this.aggregate('period = $1', [period]),
      this.shopCurrencies(s, period),
      this.parentOf(),
      this.sales.shopParentSums(period, s.items),
      this.periods(),
      this.integrity(period),
    ]);
    const classify = compileRules(s);
    const items = new Set(s.items);
    // 结算侧：店铺 × 父 ASIN × 费用项（记账币种）
    const stl = new Map<string, Map<string, number>>();
    const add = (key: string, item: string, v: number) => {
      const m = stl.get(key) ?? new Map<string, number>();
      m.set(item, (m.get(item) ?? 0) + v);
      stl.set(key, m);
    };
    const accountLevel = new Map<string, Set<string>>();
    const unmatched = new Map<string, { shop: string; msku: string; known: boolean; lines: number; sales: number; net: number }>();
    const unclassified = new Map<string, { shop: string; txnType: string; description: string; column: string; lines: number; amount: number; amountCny: number }>();
    const shopInfo = new Map<string, { currency: string; rate: number | null; net: number; payout: number; lines: number }>();
    for (const a of aggs) {
      const currency = currencyOf(a.shop);
      const rate = fxRate(s, currency, period);
      const info = shopInfo.get(a.shop) ?? { currency, rate, net: 0, payout: 0, lines: 0 };
      info.lines += a.lines;
      shopInfo.set(a.shop, info);
      const fx = rate ?? 0;
      const where = a.msku ? parentOf(a.shop, a.msku) : null;
      if (where && !where.parent) {
        const u = unmatched.get(`${a.shop}|${a.msku}`) ?? { shop: a.shop, msku: a.msku, known: where.known, lines: 0, sales: 0, net: 0 };
        u.lines += a.lines;
        u.sales += (a.sums[TXN_COLUMNS.indexOf('product_sales')] ?? 0) * fx;
        unmatched.set(`${a.shop}|${a.msku}`, u);
      }
      const key = `${a.shop}|${a.msku ? (where?.parent ?? '') : '#'}`;
      TXN_COLUMNS.forEach((col, i) => {
        const v = a.sums[i];
        if (!v) return;
        const item = classify(a.txnType, a.description, col) ?? UNCLASSIFIED;
        if (item === IGNORE_ITEM) return;
        const cny = col === 'quantity' ? v : v * fx;
        if (item === PAYOUT_ITEM) {
          info.payout += cny;
          return;
        }
        if (col !== 'quantity') {
          info.net += cny;
          if (where && !where.parent) unmatched.get(`${a.shop}|${a.msku}`)!.net += cny;
        }
        if (item === UNCLASSIFIED) {
          const k = `${a.shop}|${a.txnType}|${a.description}|${col}`;
          const u = unclassified.get(k) ?? { shop: a.shop, txnType: a.txnType, description: a.description, column: TXN_COLUMN_LABEL[col], lines: 0, amount: 0, amountCny: 0 };
          u.lines += a.lines;
          u.amount += v;
          u.amountCny += cny;
          unclassified.set(k, u);
          return;
        }
        add(key, item, cny);
        if (!a.msku && items.has(item)) accountLevel.set(a.shop, (accountLevel.get(a.shop) ?? new Set()).add(item));
      });
    }
    const ok = (item: string, a: number, b: number) => (isQtyItem(item) ? Math.abs(a - b) < 0.5 : Math.abs(a - b) <= Math.max(s.tolerance.abs, s.tolerance.rel * Math.max(Math.abs(a), Math.abs(b))) + 1e-9);
    const compare = (item: string, a: number, b: number, level: 'sku' | 'shop'): ItemCompare => ({ item, settlement: r2(a), sales: r2(b), diff: r2(a - b), ok: ok(item, a, b), level });

    const shopsSet = new Set([...shopInfo.keys(), ...salesRows.map((r) => r.shop).filter((x) => shopInfo.has(x))]);
    const shops = [...shopsSet].sort().map((shop) => {
      const info = shopInfo.get(shop)!;
      const acc = accountLevel.get(shop) ?? new Set<string>();
      const stlTotals = new Map<string, number>();
      for (const [k, m] of stl) if (k.startsWith(`${shop}|`)) for (const [item, v] of m) stlTotals.set(item, (stlTotals.get(item) ?? 0) + v);
      const salesTotals = new Map<string, number>();
      for (const r of salesRows) if (r.shop === shop) for (const item of s.items) salesTotals.set(item, (salesTotals.get(item) ?? 0) + r.values[item]);
      const rows = s.items
        .filter((item) => Math.abs(stlTotals.get(item) ?? 0) > 0.004 || Math.abs(salesTotals.get(item) ?? 0) > 0.004)
        .map((item) => compare(item, stlTotals.get(item) ?? 0, salesTotals.get(item) ?? 0, acc.has(item) ? 'shop' : 'sku'));
      const salesNet = s.items.filter((i) => !isQtyItem(i)).reduce((t, i) => t + (salesTotals.get(i) ?? 0), 0);
      return {
        shop,
        currency: info.currency,
        rate: info.rate,
        lines: info.lines,
        settlementNet: r2(info.net),
        salesNet: r2(salesNet),
        payout: r2(-info.payout),
        items: rows,
        diffs: rows.filter((x) => !x.ok).length,
      };
    });
    // 父 ASIN 层：只比较结算里这家店是 SKU 级的费用项
    const parentKeys = new Set<string>();
    for (const k of stl.keys()) if (!k.endsWith('|#')) parentKeys.add(k);
    for (const r of salesRows) if (shopInfo.has(r.shop)) parentKeys.add(`${r.shop}|${r.parentAsin}`);
    const names = new Map(salesRows.map((r) => [`${r.shop}|${r.parentAsin}`, r.parentName]));
    const parentNames = new Map(
      (await this.db.query<{ asin: string; name: string }>(`SELECT asin, name FROM platform_mdm.parent_asins`)).map((r) => [r.asin, r.name]),
    );
    const parents = [...parentKeys].sort().map((key) => {
      const [shop, parentAsin] = key.split('|');
      const acc = accountLevel.get(shop) ?? new Set<string>();
      const m = stl.get(key) ?? new Map<string, number>();
      const sv = salesRows.find((r) => r.shop === shop && r.parentAsin === parentAsin)?.values ?? {};
      const rows = s.items
        .filter((item) => !acc.has(item))
        .filter((item) => Math.abs(m.get(item) ?? 0) > 0.004 || Math.abs(sv[item] ?? 0) > 0.004)
        .map((item) => compare(item, m.get(item) ?? 0, sv[item] ?? 0, 'sku'));
      return {
        shop,
        parentAsin,
        parentName: parentAsin ? (parentNames.get(parentAsin) ?? names.get(key) ?? '') : '未匹配父 ASIN',
        items: rows,
        diffs: rows.filter((x) => !x.ok).length,
      };
    });
    const unmatchedList = [...unmatched.values()].map((u) => ({ ...u, sales: r2(u.sales), net: r2(u.net) })).sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
    const unclassifiedList = [...unclassified.values()].map((u) => ({ ...u, amount: r2(u.amount), amountCny: r2(u.amountCny) })).sort((a, b) => Math.abs(b.amountCny) - Math.abs(a.amountCny));
    const noRate = shops.filter((x) => x.rate == null).map((x) => `${x.shop}（${x.currency}）`);
    return {
      period,
      periods,
      source,
      currency: s.report_currency,
      tolerance: s.tolerance,
      shops,
      parents,
      unmatched: unmatchedList,
      unclassified: unclassifiedList,
      integrity,
      warnings: noRate.length ? [`缺少汇率：${noRate.join('、')}，已按 0 换算，请在结算对账参数里补充`] : [],
      summary: {
        shops: shops.length,
        lines: shops.reduce((t, x) => t + x.lines, 0),
        settlementNet: r2(shops.reduce((t, x) => t + x.settlementNet, 0)),
        salesNet: r2(shops.reduce((t, x) => t + x.salesNet, 0)),
        shopDiffs: shops.reduce((t, x) => t + x.diffs, 0),
        parentDiffs: parents.reduce((t, x) => t + x.diffs, 0),
        unmatched: unmatchedList.length,
        unclassified: unclassifiedList.length,
      },
    };
  }

  /** 行合计校验：total 应等于其余金额列之和（下载截断、手工改表会破坏它）。 */
  private async integrity(period: string) {
    const amountCols = TXN_COLUMNS.filter((c) => c !== 'quantity');
    const [r] = await this.db.query<{ n: number; sample: string[] | null }>(
      `SELECT count(*)::int AS n, (array_agg(settlement_id || ' / ' || txn_type || ' / ' || coalesce(nullif(order_id, ''), description) ORDER BY id))[1:5] AS sample
         FROM l2_finance.settlement_txns WHERE active AND period = $1 AND abs(total - (${amountCols.join(' + ')})) > 0.011`,
      [period],
    );
    return { badRows: r.n, sample: r.sample ?? [] };
  }

  /** 费用构成：店铺 × 交易类型 × 描述 × 列 → 费用项，原币与记账币种。 */
  async breakdown(p?: string, shop?: string) {
    const period = await this.period(p);
    const { params: s, source } = await this.settings();
    if (!period) return { period: null, source, rows: [], items: [] };
    const params: unknown[] = [period];
    let where = 'period = $1';
    if (shop) {
      params.push(shop);
      where += ' AND shop = $2';
    }
    const aggs = await this.db.query<Record<string, unknown>>(
      `SELECT shop, txn_type, ${DESC_SQL} AS description, count(*)::int AS lines, count(DISTINCT nullif(msku, ''))::int AS mskus, ${SUM_COLS}
         FROM l2_finance.settlement_txns WHERE active AND ${where} GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
      params,
    );
    const currencyOf = await this.shopCurrencies(s, period);
    const classify = compileRules(s);
    const rows: { shop: string; currency: string; txnType: string; description: string; column: string; item: string; lines: number; mskus: number; amount: number; amountCny: number }[] = [];
    for (const a of aggs) {
      const shopCode = String(a.shop);
      const currency = currencyOf(shopCode);
      const fx = fxRate(s, currency, period) ?? 0;
      TXN_COLUMNS.forEach((col, i) => {
        const v = Number(a[`c${i}`]) || 0;
        if (!v || col === 'quantity') return;
        const item = classify(String(a.txn_type), String(a.description), col) ?? UNCLASSIFIED;
        rows.push({
          shop: shopCode,
          currency,
          txnType: String(a.txn_type),
          description: String(a.description) || '（商品，按 MSKU）',
          column: TXN_COLUMN_LABEL[col],
          item,
          lines: Number(a.lines),
          mskus: Number(a.mskus),
          amount: r2(v),
          amountCny: r2(v * fx),
        });
      });
    }
    const byItem = new Map<string, number>();
    for (const r of rows) byItem.set(r.item, (byItem.get(r.item) ?? 0) + r.amountCny);
    const items = [...byItem.entries()].map(([item, amountCny]) => ({ item, amountCny: r2(amountCny) })).sort((a, b) => a.amountCny - b.amountCny);
    return { period, source, currency: s.report_currency, rows, items };
  }

  /** 结算批次与回款：每个店铺 × 结算编号的净额（非转账行合计）与已转账金额。 */
  async settlements(shop?: string) {
    const { params: s } = await this.settings();
    const currencyOf = await this.shopCurrencies(s, null);
    const rows = await this.db.query<{ shop: string; settlementId: string; first: string; last: string; lines: number; orders: number; net: number; transferred: number; transferAt: string | null; transfers: number }>(
      `SELECT shop, settlement_id AS "settlementId", min(posted_at) FILTER (WHERE NOT ${TRANSFER_SQL})::text AS first, max(posted_at) FILTER (WHERE NOT ${TRANSFER_SQL})::text AS last,
              count(*) FILTER (WHERE NOT ${TRANSFER_SQL})::int AS lines, count(DISTINCT nullif(order_id, ''))::int AS orders,
              coalesce(sum(total) FILTER (WHERE NOT ${TRANSFER_SQL}), 0)::float8 AS net, coalesce(-sum(total) FILTER (WHERE ${TRANSFER_SQL}), 0)::float8 AS transferred,
              max(posted_at) FILTER (WHERE ${TRANSFER_SQL})::text AS "transferAt", count(*) FILTER (WHERE ${TRANSFER_SQL})::int AS transfers
         FROM l2_finance.settlement_txns WHERE active ${shop ? 'AND shop = $1' : ''} GROUP BY 1, 2 ORDER BY 1, 3 DESC`,
      shop ? [shop] : [],
    );
    const out = rows.map((r) => {
      const currency = currencyOf(r.shop);
      const period = (r.transferAt ?? r.last ?? r.first ?? '').slice(0, 7);
      const fx = fxRate(s, currency, period) ?? 0;
      const gap = r2(r.net - r.transferred);
      const status = !r.transfers ? 'open' : Math.abs(gap) <= 0.01 ? 'paid' : 'gap';
      return { ...r, currency, net: r2(r.net), transferred: r2(r.transferred), gap, netCny: r2(r.net * fx), transferredCny: r2(r.transferred * fx), gapCny: r2(gap * fx), status };
    });
    const sum = (k: 'netCny' | 'transferredCny' | 'gapCny', st?: string) => r2(out.filter((x) => !st || x.status === st).reduce((t, x) => t + x[k], 0));
    return {
      currency: s.report_currency,
      rows: out,
      summary: { open: out.filter((x) => x.status === 'open').length, openCny: sum('netCny', 'open'), gaps: out.filter((x) => x.status === 'gap').length, gapCny: sum('gapCny', 'gap'), transferredCny: sum('transferredCny') },
    };
  }

  /** 交易明细下钻（分页）。 */
  async txns(q: { period?: string; shop?: string; settlementId?: string; orderId?: string; msku?: string; type?: string; limit?: string; offset?: string }) {
    const where: string[] = ['active'];
    const params: unknown[] = [];
    const eq = (col: string, v?: string) => {
      if (!v) return;
      params.push(v);
      where.push(`${col} = $${params.length}`);
    };
    if (q.period && !PERIOD_RE.test(q.period)) throw new BadRequestException('period 应为 YYYY-MM');
    eq('period', q.period);
    eq('shop', q.shop);
    eq('settlement_id', q.settlementId);
    eq('order_id', q.orderId);
    eq('msku', q.msku);
    if (q.type) {
      params.push(q.type);
      where.push(`txn_type ILIKE $${params.length}`);
    }
    const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 500);
    const offset = Math.max(Number(q.offset) || 0, 0);
    const [{ n }] = await this.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM l2_finance.settlement_txns WHERE ${where.join(' AND ')}`, params);
    const rows = await this.db.query(
      `SELECT id::int, shop, posted_at::text AS "postedAt", settlement_id AS "settlementId", txn_type AS "txnType", order_id AS "orderId", msku, description,
              quantity::float8 AS quantity, marketplace, product_sales::float8 AS "productSales", promo_rebates::float8 AS "promoRebates", selling_fees::float8 AS "sellingFees",
              fba_fees::float8 AS "fbaFees", other_txn_fees::float8 AS "otherTxnFees", other::float8 AS other, total::float8 AS total
         FROM l2_finance.settlement_txns WHERE ${where.join(' AND ')} ORDER BY posted_at, id LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    return { total: n, limit, offset, rows };
  }
}
