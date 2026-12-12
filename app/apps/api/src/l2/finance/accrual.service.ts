import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { DEFAULT_ACCRUAL, fxRate } from './settlement.logic';
import { SettlementService } from './settlement.service';
import { shipmentsImporter } from './shipments.importer';

const PERIOD_RE = /^\d{4}-\d{2}$/;
const r2 = (x: number) => Math.round(x * 100) / 100;
const ym = (d: string | null) => (d ? d.slice(0, 7) : null);

export const LEDGER_STATUS: Record<string, string> = {
  same: '当月结算',
  later: '跨期结算',
  transit: '在途（未结算）',
  overdue: '超期未结算',
  earlier: '先结算后发货',
  no_ship: '无发货记录',
};

interface Bucket {
  shop: string;
  shipMonth: string | null;
  postMonth: string | null;
  status: string;
  lines: number;
  qty: number;
  value: number;
  gross: number;
}

/**
 * 逐单计提台账（阶段 3 ①下）：发货记录（FBA 发货报告）与结算交易的订单行按 店铺 × 订单号 × MSKU 对上。
 * - 已结算：取结算交易的订单净额（订单行 total 合计）；按发货月与结算月判断当月 / 跨期 / 先结算后发货。
 * - 未结算：按截止日（该店铺结算数据的最后发布日）判断在途或超期；金额按近 lookback_days 天同 MSKU 已结算订单的单件净额估计。
 * - 月度计提：发货月确认、结算月转回；期末余额 = 截至月末已发货、尚未结算（或下月以后才结算）的订单金额。
 * 订单级数据量大，配对、状态与估值都在数据库内完成，应用层只换算币种与汇总桶。
 */
@Injectable()
export class AccrualService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly settlement: SettlementService,
  ) {}

  onModuleInit() {
    this.ingest.register(shipmentsImporter);
  }

  private async params() {
    const { params: s, source } = await this.settlement.settings();
    return { s, a: { ...DEFAULT_ACCRUAL, ...(s.accrual ?? {}) }, source };
  }

  /** 台账 SQL：每行一个 店铺 × 订单号 × MSKU，带状态与估值（站点币种）。$1 = 超期天数，$2 = 估值回看天数，$3 = 兜底净额率。 */
  private ledgerSql() {
    return `
      WITH cut AS (
        SELECT shop, max(posted_date) AS cutoff FROM l2_finance.settlement_txns WHERE active GROUP BY shop
      ), cov AS (
        SELECT shop, min(ship_date) AS first_ship, max(ship_date) AS last_ship FROM l2_finance.shipments WHERE active GROUP BY shop
      ), s AS (
        SELECT shop, order_id, msku, min(ship_date) AS ship_date, sum(quantity)::float8 AS ship_qty,
               sum(item_price + shipping_price + promo_discount)::float8 AS gross
          FROM l2_finance.shipments WHERE active GROUP BY 1, 2, 3
      ), o AS (
        SELECT shop, order_id, msku, min(posted_date) AS post_date, sum(quantity)::float8 AS post_qty, sum(total)::float8 AS net,
               string_agg(DISTINCT settlement_id, ',') AS sids
          FROM l2_finance.settlement_txns WHERE active AND order_id <> '' AND txn_type ~* '^order$' GROUP BY 1, 2, 3
      ), rf AS (
        SELECT shop, order_id, msku, max(posted_date) AS refund_date, sum(total)::float8 AS refund
          FROM l2_finance.settlement_txns WHERE active AND order_id <> '' AND txn_type ~* '^refund$' GROUP BY 1, 2, 3
      ), unit AS (
        SELECT t.shop, t.msku, sum(t.total)::float8 / nullif(sum(t.quantity), 0)::float8 AS unit_net
          FROM l2_finance.settlement_txns t JOIN cut c ON c.shop = t.shop
         WHERE t.active AND t.order_id <> '' AND t.txn_type ~* '^order$' AND t.posted_date > c.cutoff - $2::int
         GROUP BY 1, 2
      ), j AS (
        SELECT shop, order_id, msku, s.ship_date, s.ship_qty, s.gross, o.post_date, o.post_qty, o.net, o.sids
          FROM s FULL JOIN o USING (shop, order_id, msku)
      )
      SELECT j.shop, j.order_id AS "orderId", j.msku, j.ship_date::text AS "shipDate", j.post_date::text AS "postDate",
             coalesce(j.ship_qty, 0) AS "shipQty", coalesce(j.post_qty, 0) AS "postQty", coalesce(j.gross, 0) AS gross, j.net, j.sids,
             rf.refund, rf.refund_date::text AS "refundDate", c.cutoff::text AS cutoff,
             CASE WHEN j.post_date IS NULL THEN (c.cutoff - j.ship_date) END AS "daysOpen",
             CASE
               WHEN j.ship_date IS NULL THEN 'no_ship'
               WHEN j.post_date IS NULL THEN CASE WHEN c.cutoff IS NOT NULL AND c.cutoff - j.ship_date > $1::int THEN 'overdue' ELSE 'transit' END
               WHEN date_trunc('month', j.post_date) = date_trunc('month', j.ship_date) THEN 'same'
               WHEN j.post_date > j.ship_date THEN 'later'
               ELSE 'earlier'
             END AS status,
             CASE WHEN j.net IS NOT NULL THEN j.net
                  ELSE coalesce(u.unit_net * j.ship_qty, j.gross * $3::float8) END AS value,
             j.net IS NULL AS estimated
        FROM j
        LEFT JOIN rf USING (shop, order_id, msku)
        LEFT JOIN cut c ON c.shop = j.shop
        LEFT JOIN cov v ON v.shop = j.shop
        LEFT JOIN unit u ON u.shop = j.shop AND u.msku = j.msku
       -- 只在发货数据覆盖的区间里判断“无发货记录”，覆盖起点前的结算订单不进台账
       WHERE j.ship_date IS NOT NULL OR (v.first_ship IS NOT NULL AND j.post_date BETWEEN v.first_ship + 3 AND v.last_ship)`;
  }

  private async buckets() {
    const { a } = await this.params();
    return this.db.query<Bucket>(
      `SELECT shop, to_char(date_trunc('month', "shipDate"::date), 'YYYY-MM') AS "shipMonth", to_char(date_trunc('month', "postDate"::date), 'YYYY-MM') AS "postMonth",
              status, count(*)::int AS lines, sum(CASE WHEN "shipDate" IS NULL THEN "postQty" ELSE "shipQty" END)::float8 AS qty, sum(value)::float8 AS value, sum(gross)::float8 AS gross
         FROM (${this.ledgerSql()}) l GROUP BY 1, 2, 3, 4`,
      [a.overdue_days, a.lookback_days, a.default_net_rate],
    );
  }

  /**
   * 月度计提与桥接（记账币种）：
   * - 计提滚动：期初 + 本月发货未在本月结算（新增）− 前期发货本月结算（转回）= 期末；
   * - 桥接：发货口径（本月发货订单的净额）→ 结算口径（本月结算订单的净额）。
   */
  async summary(p?: string) {
    if (p && !PERIOD_RE.test(p)) throw new BadRequestException('period 应为 YYYY-MM');
    const { s, a, source } = await this.params();
    const [bks, currencyOf, cut] = await Promise.all([
      this.buckets(),
      this.settlement.shopCurrencies(s, null),
      this.db.query<{ shop: string; cutoff: string | null; firstShip: string; lastShip: string }>(
        `SELECT v.shop, c.cutoff::text AS cutoff, v.first_ship::text AS "firstShip", v.last_ship::text AS "lastShip"
           FROM (SELECT shop, min(ship_date) AS first_ship, max(ship_date) AS last_ship FROM l2_finance.shipments WHERE active GROUP BY shop) v
           LEFT JOIN (SELECT shop, max(posted_date) AS cutoff FROM l2_finance.settlement_txns WHERE active GROUP BY shop) c ON c.shop = v.shop ORDER BY v.shop`,
      ),
    ]);
    // 发货数据从月中开始的月份：该月的发货口径不完整（只含覆盖起点之后的发货）
    const partial = new Set(cut.filter((c) => !c.firstShip.endsWith('-01')).map((c) => c.firstShip.slice(0, 7)));
    const shipMonths = [...new Set(bks.map((b) => b.shipMonth).filter((x): x is string => !!x))].sort();
    if (!shipMonths.length) return { period: null, months: [], source, settings: a, cutoffs: cut, statusNames: LEDGER_STATUS, roll: [], bridge: null, byStatus: [], currency: s.report_currency };
    const period = p ?? shipMonths[shipMonths.length - 1];
    // 每个桶按发货月（无发货记录按结算月）的汇率换算
    const cny = (b: Bucket) => b.value * (fxRate(s, currencyOf(b.shop), (b.shipMonth ?? b.postMonth)!) ?? 0);
    const shops = [...new Set(bks.map((b) => b.shop))].sort();
    const rollFor = (shop: string | null) =>
      shipMonths.map((m) => {
        const own = bks.filter((b) => !shop || b.shop === shop);
        const open = (b: Bucket, at: string) => b.shipMonth != null && b.shipMonth <= at && (b.postMonth == null || b.postMonth > at);
        const prev = shipMonths[shipMonths.indexOf(m) - 1];
        const sum = (f: (b: Bucket) => boolean) => r2(own.filter(f).reduce((t, b) => t + cny(b), 0));
        return {
          month: m,
          partial: partial.has(m),
          begin: prev ? sum((b) => open(b, prev)) : 0,
          added: sum((b) => b.shipMonth === m && (b.postMonth == null || b.postMonth > m)),
          reversed: sum((b) => b.shipMonth != null && b.shipMonth < m && b.postMonth === m),
          end: sum((b) => open(b, m)),
          estimated: sum((b) => open(b, m) && (b.status === 'transit' || b.status === 'overdue')),
        };
      });
    const roll = rollFor(null);
    const inM = (f: (b: Bucket) => boolean) => {
      const xs = bks.filter(f);
      return { lines: xs.reduce((t, b) => t + b.lines, 0), qty: xs.reduce((t, b) => t + b.qty, 0), amount: r2(xs.reduce((t, b) => t + cny(b), 0)) };
    };
    const shipped = inM((b) => b.shipMonth === period);
    const settled = inM((b) => b.postMonth === period);
    const bridge = {
      shipped,
      steps: [
        { code: 'later', name: '本月发货、下月及以后结算（跨期计提）', sign: -1, ...inM((b) => b.shipMonth === period && b.status === 'later') },
        { code: 'transit', name: '本月发货、尚未结算（在途）', sign: -1, ...inM((b) => b.shipMonth === period && b.status === 'transit') },
        { code: 'overdue', name: '本月发货、超期未结算', sign: -1, ...inM((b) => b.shipMonth === period && b.status === 'overdue') },
        { code: 'reversed', name: '前期发货、本月结算（延迟释放）', sign: 1, ...inM((b) => b.postMonth === period && b.shipMonth != null && b.shipMonth < period) },
        { code: 'earlier', name: '后期发货、本月先结算', sign: 1, ...inM((b) => b.postMonth === period && b.status === 'earlier') },
        { code: 'no_ship', name: '本月结算、没有发货记录（自发货或发货报告缺失）', sign: 1, ...inM((b) => b.postMonth === period && b.status === 'no_ship') },
      ],
      settled,
    };
    const check = r2(shipped.amount + bridge.steps.reduce((t, x) => t + x.sign * x.amount, 0) - settled.amount);
    const byStatus = Object.keys(LEDGER_STATUS).map((code) => ({ code, name: LEDGER_STATUS[code], ...inM((b) => b.status === code && (b.shipMonth ?? b.postMonth) === period) }));
    return {
      period,
      months: [...shipMonths].reverse(),
      source,
      settings: a,
      currency: s.report_currency,
      cutoffs: cut,
      statusNames: LEDGER_STATUS,
      roll,
      rollByShop: shops.map((shop) => ({ shop, currency: currencyOf(shop), roll: rollFor(shop) })),
      bridge: { ...bridge, check, partial: partial.has(period) },
      byStatus,
    };
  }

  /** 台账明细（分页）：按状态、店铺、发货月 / 结算月、MSKU、订单号筛选。 */
  async lines(q: { status?: string; shop?: string; shipMonth?: string; postMonth?: string; msku?: string; orderId?: string; limit?: string; offset?: string }) {
    const { a } = await this.params();
    const params: unknown[] = [a.overdue_days, a.lookback_days, a.default_net_rate];
    const where: string[] = [];
    const eq = (expr: string, v?: string) => {
      if (!v) return;
      params.push(v);
      where.push(`${expr} = $${params.length}`);
    };
    if (q.status && !LEDGER_STATUS[q.status]) throw new BadRequestException(`status 应为：${Object.keys(LEDGER_STATUS).join(' / ')}`);
    for (const m of [q.shipMonth, q.postMonth]) if (m && !PERIOD_RE.test(m)) throw new BadRequestException('月份应为 YYYY-MM');
    eq('status', q.status);
    eq('shop', q.shop);
    eq(`left("shipDate", 7)`, q.shipMonth);
    eq(`left("postDate", 7)`, q.postMonth);
    eq('msku', q.msku);
    eq('"orderId"', q.orderId);
    const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 500);
    const offset = Math.max(Number(q.offset) || 0, 0);
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [{ n }] = await this.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${this.ledgerSql()}) l ${w}`, params);
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT * FROM (${this.ledgerSql()}) l ${w} ORDER BY coalesce("shipDate", "postDate"), "orderId", msku LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    return {
      total: n,
      limit,
      offset,
      rows: rows.map((r) => ({ ...r, value: r.value == null ? null : r2(Number(r.value)), gross: r2(Number(r.gross)), statusName: LEDGER_STATUS[String(r.status)] })),
    };
  }

  /** 超期未结算按店铺汇总（待办用）。 */
  async overdueByShop() {
    const { a } = await this.params();
    return this.db.query<{ shop: string; n: number; value: number; first: string; cutoff: string }>(
      `SELECT shop, count(*)::int AS n, coalesce(sum(value), 0)::float8 AS value, min("shipDate") AS first, max(cutoff) AS cutoff
         FROM (${this.ledgerSql()}) l WHERE status = 'overdue' GROUP BY shop ORDER BY shop`,
      [a.overdue_days, a.lookback_days, a.default_net_rate],
    );
  }

  async hasShipments() {
    const [r] = await this.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM l2_finance.shipments WHERE active`);
    return r.n > 0;
  }
}
