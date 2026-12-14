import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { reimbursementImporter } from './reimbursement.importer';
import { compileRules, DEFAULT_REIMBURSEMENT, fxRate, TXN_COLUMNS } from './settlement.logic';
import { SettlementService } from './settlement.service';

const PERIOD_RE = /^\d{4}-\d{2}$/;
const r2 = (x: number) => Math.round(x * 100) / 100;
const REIMB_ITEM = 'FBA库存赔偿';
const lastDay = (p: string) => new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5, 7)), 0)).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);

/** 赔偿原因归类（亚马逊原因代码，未知的归“其他”）。 */
export function reasonGroup(reason: string): string {
  const r = reason.toLowerCase();
  if (/reversal/.test(r)) return '冲回';
  if (/inbound|missing_from_inbound|carrier/.test(r)) return '入库丢失 / 损坏';
  if (/lost/.test(r)) return '仓内丢失';
  if (/damaged/.test(r)) return '仓内损坏';
  if (/customerreturn|customer_return|return/.test(r)) return '买家退货未退回 / 退回损坏';
  if (/customerservice|customer_service/.test(r)) return '客服让步';
  if (/fee|correction|overcharge/.test(r)) return '费用纠正';
  if (/removal|disposal/.test(r)) return '移除 / 弃置';
  return '其他';
}

interface Line {
  id: number;
  shop: string;
  approvalDate: string;
  reimbursementId: string;
  caseId: string;
  orderId: string;
  reason: string;
  msku: string;
  currency: string;
  amount: number;
  qtyCash: number;
  qtyInventory: number;
  originalId: string;
}

/**
 * 结算中心 · FBA 赔偿（SP-API S3）：赔偿报告明细（原因、现金 / 库存赔偿）、与结算交易逐笔对账（MSKU + 金额 + 过账窗口），
 * 以及“退款后未退货也未赔偿”的待索赔线索（退款满 claim_after_days 天可申请，超过 claim_until_days 天过期）。
 * 线索依赖客服模块的 FBA 退货报告覆盖同一店铺：退款订单与退货订单号几乎对不上时视为退货数据不全，不出线索。
 */
@Injectable()
export class ReimbursementService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly settlement: SettlementService,
  ) {}

  onModuleInit() {
    this.ingest.register(reimbursementImporter);
  }

  private async params(on?: string) {
    const { params, source } = await this.settlement.settings(on);
    return { s: params, r: params.reimbursement ?? DEFAULT_REIMBURSEMENT, source };
  }

  async hasRefunds() {
    return (await this.db.query(`SELECT 1 FROM l2_finance.settlement_txns WHERE active AND txn_type ~* '^refund$' LIMIT 1`)).length > 0;
  }

  async periods(): Promise<string[]> {
    return (await this.db.query<{ period: string }>(`SELECT DISTINCT period FROM l2_finance.reimbursements WHERE active ORDER BY 1 DESC`)).map((r) => r.period);
  }

  private async lines(where: string, params: unknown[]): Promise<Line[]> {
    return this.db.query<Line>(
      `SELECT id::int, shop, approval_date::text AS "approvalDate", reimbursement_id AS "reimbursementId", case_id AS "caseId", order_id AS "orderId", reason, msku,
              currency, amount_total::float8 AS amount, qty_cash AS "qtyCash", qty_inventory AS "qtyInventory", original_id AS "originalId"
         FROM l2_finance.reimbursements WHERE active AND ${where} ORDER BY approval_at, id`,
      params,
    );
  }

  /**
   * 月度赔偿：按店铺（现金金额、记账币种折算、现金 / 库存件数、冲回）、按原因、按父 ASIN；与结算交易逐笔对账。
   */
  async summary(p?: string) {
    if (p && !PERIOD_RE.test(p)) throw new BadRequestException('period 应为 YYYY-MM');
    const periods = await this.periods();
    const period = p ?? periods[0] ?? null;
    const { s, r, source } = await this.params();
    if (!period) return { period: null, periods, source, params: r, shops: [], reasons: [], parents: [], reconcile: null };
    const lines = await this.lines('period = $1', [period]);
    const currencyOf = await this.settlement.shopCurrencies(s, period);
    const shops = new Map<string, { shop: string; currency: string; lines: number; amount: number; amountCny: number; qtyCash: number; qtyInventory: number; reversal: number }>();
    const reasons = new Map<string, { group: string; reasons: Set<string>; lines: number; amountCny: number; qtyCash: number; qtyInventory: number }>();
    for (const l of lines) {
      const currency = l.currency || currencyOf(l.shop);
      const cny = l.amount * (fxRate(s, currency, period) ?? 0);
      const x = shops.get(l.shop) ?? { shop: l.shop, currency, lines: 0, amount: 0, amountCny: 0, qtyCash: 0, qtyInventory: 0, reversal: 0 };
      x.lines++;
      x.amount += l.amount;
      x.amountCny += cny;
      x.qtyCash += l.qtyCash;
      x.qtyInventory += l.qtyInventory;
      if (l.amount < 0) x.reversal += l.amount;
      shops.set(l.shop, x);
      const g = reasonGroup(l.reason);
      const y = reasons.get(g) ?? { group: g, reasons: new Set(), lines: 0, amountCny: 0, qtyCash: 0, qtyInventory: 0 };
      y.reasons.add(l.reason);
      y.lines++;
      y.amountCny += cny;
      y.qtyCash += l.qtyCash;
      y.qtyInventory += l.qtyInventory;
      reasons.set(g, y);
    }
    const parents = await this.db.query<{ parentAsin: string | null; parentName: string | null; lines: number; qtyCash: number; qtyInventory: number; amount: number }>(
      `SELECT l.parent_asin AS "parentAsin", p.name AS "parentName", count(*)::int AS lines, sum(r.qty_cash)::int AS "qtyCash", sum(r.qty_inventory)::int AS "qtyInventory",
              sum(r.amount_total)::float8 AS amount
         FROM l2_finance.reimbursements r
         LEFT JOIN LATERAL (SELECT parent_asin FROM platform_mdm.listings x WHERE x.msku = r.msku ORDER BY (x.shop_code = r.shop) DESC LIMIT 1) l ON true
         LEFT JOIN platform_mdm.parent_asins p ON p.asin = l.parent_asin
        WHERE r.active AND r.period = $1 GROUP BY 1, 2 ORDER BY sum(r.qty_total) DESC`,
      [period],
    );
    return {
      period,
      periods,
      source,
      params: r,
      currency: s.report_currency,
      shops: [...shops.values()].map((x) => ({ ...x, amount: r2(x.amount), amountCny: r2(x.amountCny), reversal: r2(x.reversal) })),
      reasons: [...reasons.values()].map((x) => ({ ...x, reasons: [...x.reasons].sort(), amountCny: r2(x.amountCny) })).sort((a, b) => b.amountCny - a.amountCny),
      parents: parents.map((x) => ({ ...x, amount: r2(x.amount) })),
      reconcile: await this.reconcile(period, lines),
    };
  }

  /**
   * 逐笔对账：赔偿报告里有现金的行，与结算交易里归入“FBA库存赔偿”的行按 店铺 + MSKU + 金额 匹配，
   * 过账日在 [批准日 − 3 天, 批准日 + post_lag_days] 内。没匹配上的：结算数据还没覆盖到窗口末 → 待结算；已覆盖 → 结算里没找到。
   * 结算里有、报告里没有的赔偿行单列（通常是赔偿报告没下载全）。
   */
  private async reconcile(period: string, lines: Line[]) {
    const { s, r } = await this.params();
    const classify = compileRules(s);
    const from = addDays(`${period}-01`, -3);
    const to = addDays(lastDay(period), r.post_lag_days);
    const cols = TXN_COLUMNS.filter((c) => c !== 'quantity');
    const cand = await this.db.query<Record<string, unknown>>(
      `SELECT id::int, shop, msku, posted_date::text AS posted, settlement_id AS "settlementId", txn_type AS type, description AS "desc", ${cols.map((c) => `${c}::float8 AS ${c}`).join(', ')}
         FROM l2_finance.settlement_txns
        WHERE active AND posted_date BETWEEN $1::date AND $2::date AND txn_type !~* '^(order|refund|transfer)$' ORDER BY posted_at, id`,
      [from, to],
    );
    const pool = cand
      .map((c) => {
        let amount = 0;
        for (const col of cols) {
          const v = Number(c[col]) || 0;
          if (v && classify(String(c.type), String(c.desc), col) === REIMB_ITEM) amount += v;
        }
        return { id: Number(c.id), shop: String(c.shop), msku: String(c.msku), posted: String(c.posted), settlementId: String(c.settlementId), description: String(c.desc), amount: r2(amount), used: false };
      })
      .filter((c) => c.amount !== 0);
    const cutoffs = new Map(
      (await this.db.query<{ shop: string; d: string }>(`SELECT shop, max(posted_date)::text AS d FROM l2_finance.settlement_txns WHERE active GROUP BY 1`)).map((x) => [x.shop, x.d]),
    );
    const out = lines
      .filter((l) => l.amount !== 0)
      .map((l) => {
        const hit = pool.find(
          (c) => !c.used && c.shop === l.shop && c.msku === l.msku && Math.abs(c.amount - l.amount) <= 0.011 && c.posted >= addDays(l.approvalDate, -3) && c.posted <= addDays(l.approvalDate, r.post_lag_days),
        );
        if (hit) hit.used = true;
        const cutoff = cutoffs.get(l.shop) ?? null;
        const status = hit ? 'matched' : !cutoff || cutoff < addDays(l.approvalDate, r.post_lag_days) ? 'pending' : 'missing';
        return { ...l, status, settlementId: hit?.settlementId ?? null, postedDate: hit?.posted ?? null, lagDays: hit ? daysBetween(l.approvalDate, hit.posted) : null, settlementCutoff: cutoff };
      });
    // 结算里有、报告里没有：只看本月过账的
    const orphans = pool.filter((c) => !c.used && c.posted.slice(0, 7) === period);
    const by = (st: string) => out.filter((x) => x.status === st);
    const sum = (xs: { amount: number }[]) => r2(xs.reduce((t, x) => t + x.amount, 0));
    return {
      window: { from, to },
      summary: {
        lines: out.length,
        matched: by('matched').length,
        pending: by('pending').length,
        missing: by('missing').length,
        orphans: orphans.length,
        reportAmount: sum(out),
        matchedAmount: sum(by('matched')),
        orphanAmount: sum(orphans),
      },
      lines: out,
      orphans: orphans.map(({ used: _u, ...c }) => c),
    };
  }

  /** 赔偿明细（筛选：期间、店铺、原因归类、订单号、MSKU）。 */
  async list(q: { period?: string; shop?: string; group?: string; orderId?: string; msku?: string }) {
    if (q.period && !PERIOD_RE.test(q.period)) throw new BadRequestException('period 应为 YYYY-MM');
    const conds: string[] = ['true'];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      conds.push(sql.replace('?', `$${params.length}`));
    };
    if (q.period) add('period = ?', q.period);
    if (q.shop) add('shop = ?', q.shop);
    if (q.orderId) add('order_id = ?', q.orderId);
    if (q.msku) add('msku = ?', q.msku);
    const rows = (await this.lines(conds.join(' AND '), params)).map((l) => ({ ...l, group: reasonGroup(l.reason) }));
    return q.group ? rows.filter((x) => x.group === q.group) : rows;
  }

  /**
   * 待索赔线索：FBA 订单退款后，买家没退货（退货报告里没有该订单）、也没有赔偿（赔偿报告里没有该订单）。
   * 退款满 claim_after_days 天 → 可申请（eligible），不足 → 观察中（waiting，给出可申请日），超过 claim_until_days 天 → 已过期（expired）。
   * 退款已满 30 天的订单里，能在退货报告中找到的不足 20% 时，认为该店铺的退货数据不全，不出线索（避免误报）。
   */
  async leads(q: { shop?: string; status?: string } = {}) {
    const { r } = await this.params();
    const [{ d: today }] = await this.db.query<{ d: string }>(`SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS d`);
    const rows = await this.db.query<{ shop: string; orderId: string; msku: string; refundDate: string; amount: number; qty: number; returned: boolean; reimbursed: boolean }>(
      `WITH f AS (
         SELECT shop, order_id, msku, min(posted_date) AS refund_date, sum(product_sales + shipping_credits + promo_rebates)::float8 AS amount, sum(abs(quantity))::float8 AS qty
           FROM l2_finance.settlement_txns
          WHERE active AND txn_type ~* '^refund$' AND order_id <> '' AND fulfillment ~* '^(amazon|afn)$'
          GROUP BY 1, 2, 3
       )
       SELECT f.shop, f.order_id AS "orderId", f.msku, f.refund_date::text AS "refundDate", f.amount, f.qty,
              EXISTS (SELECT 1 FROM l2_cs.returns x WHERE x.active AND x.order_id = f.order_id) AS returned,
              EXISTS (SELECT 1 FROM l2_finance.reimbursements m WHERE m.active AND m.order_id = f.order_id) AS reimbursed
         FROM f WHERE $1::text IS NULL OR f.shop = $1
        ORDER BY f.refund_date, f.order_id`,
      [q.shop ?? null],
    );
    const shops = new Map<string, { shop: string; refunds: number; matured: number; returnedMatured: number; returnRate: number | null; usable: boolean; eligible: number; waiting: number; expired: number; eligibleAmount: number }>();
    for (const x of rows) {
      const age = daysBetween(x.refundDate, today);
      const g = shops.get(x.shop) ?? { shop: x.shop, refunds: 0, matured: 0, returnedMatured: 0, returnRate: null, usable: false, eligible: 0, waiting: 0, expired: 0, eligibleAmount: 0 };
      g.refunds++;
      if (age >= 30) {
        g.matured++;
        if (x.returned) g.returnedMatured++;
      }
      shops.set(x.shop, g);
    }
    for (const g of shops.values()) {
      g.returnRate = g.matured ? Math.round((g.returnedMatured / g.matured) * 10000) / 10000 : null;
      // 样本太少（< 10 单满 30 天）时不判定数据不全
      g.usable = g.matured < 10 || (g.returnRate ?? 0) >= 0.2;
    }
    const leads = rows
      .filter((x) => !x.returned && !x.reimbursed && shops.get(x.shop)!.usable)
      .map((x) => {
        const age = daysBetween(x.refundDate, today);
        const status = age < r.claim_after_days ? 'waiting' : age <= r.claim_until_days ? 'eligible' : 'expired';
        const g = shops.get(x.shop)!;
        g[status]++;
        if (status === 'eligible') g.eligibleAmount += Math.abs(x.amount);
        return { ...x, amount: r2(Math.abs(x.amount)), ageDays: age, status, claimFrom: addDays(x.refundDate, r.claim_after_days), claimUntil: addDays(x.refundDate, r.claim_until_days) };
      });
    const filtered = q.status ? leads.filter((x) => x.status === q.status) : leads.filter((x) => x.status !== 'expired');
    return {
      today,
      params: r,
      shops: [...shops.values()].map((g) => ({ ...g, eligibleAmount: r2(g.eligibleAmount) })),
      total: filtered.length,
      rows: filtered.slice(0, 500),
    };
  }
}
