import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigRegistry } from '../../platform/config/config.registry';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { SalesService } from '../sales/sales.service';
import { DEFAULT_SUPPLIER_SCORING, SUPPLIER_SCORING, SupplierScoring, validateSupplierScoring } from './supply.config';
import { SUPPLY_IMPORTERS } from './supply.importers';

const TZ = 'Asia/Shanghai';
const PERIOD_RE = /^\d{4}-\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number | null) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
const div = (a: number, b: number) => (b > 0 ? a / b : null);
const DAY = 86_400_000;
const CANCELLED = /作废|取消|cancel/i;
const CLOSED = /完成|已到货|结束|关闭|done|closed/i;

/** 一条采购明细的评估结果（准时、到货、质量、降本）。 */
export interface PoEval {
  poNo: string;
  supplier: string;
  buyer: string;
  sku: string;
  productName: string;
  period: string;
  orderedAt: string | null;
  expectedDate: string | null;
  firstReceivedAt: string | null;
  qty: number;
  received: number;
  amount: number;
  status: string;
  due: boolean;
  ontime: boolean | null;
  lateDays: number | null;
  leadDays: number | null;
  inspected: number;
  defects: number;
  qcSource: 'inbound' | 'return' | null;
  baseline: number | null;
  saving: number | null;
}

export interface PerfRow {
  key: string;
  lines: number;
  dueLines: number;
  amount: number;
  ontimeRate: number | null;
  fillRate: number | null;
  qualityPass: number | null;
  qcSource: string;
  costDown: number;
  costDownRate: number | null;
  leadDays: number | null;
  lateLines: number;
  score: number | null;
  grade: string;
}

/**
 * L2 供应链只读镜像（阶段 3 ②，D7 / D8）：领星采购单、入库单、供应商、FBA 库存与本地库存快照；
 * 供应商绩效（准时交付、到货率、质检 / 退换货、降本、评分）按供应商与采购员汇总；库存镜像（库龄、冗余、库存成本、周转）。
 * 只读：单据仍在领星录入。
 */
@Injectable()
export class SupplyService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly configTypes: ConfigRegistry,
    private readonly config: ConfigService,
    private readonly sales: SalesService,
  ) {}

  onModuleInit() {
    for (const i of SUPPLY_IMPORTERS) this.ingest.register(i);
    this.configTypes.register({
      code: SUPPLIER_SCORING,
      name: '供应商评分参数',
      module: 'l2.supply',
      description: '准时宽限天数、四项权重（准时 / 质量 / 到货 / 降本）、降本基准（上次采购价或参考价）与满分幅度、评级线、最少样本',
      lockByPeriod: false,
      validate: validateSupplierScoring,
    });
  }

  async today() {
    return (await this.db.query<{ d: string }>(`SELECT (now() AT TIME ZONE '${TZ}')::date::text AS d`))[0].d;
  }

  async scoring() {
    const [v] = await this.config.resolveAll<SupplierScoring>(SUPPLIER_SCORING, await this.today());
    if (v) return { params: v.params, source: `${v.schemeCode} v${v.versionNo}` };
    return { params: DEFAULT_SUPPLIER_SCORING, source: '内置默认' };
  }

  async periods(): Promise<string[]> {
    return (await this.db.query<{ period: string }>(`SELECT DISTINCT period FROM l2_supply.po_lines WHERE active ORDER BY 1 DESC`)).map((r) => r.period);
  }

  /** 数据截止日：最后一次下单或入库的日期（判断“应到未到”）。 */
  async cutoff(): Promise<string | null> {
    const [r] = await this.db.query<{ d: string | null }>(
      `SELECT greatest((SELECT max(received_at) FROM l2_supply.inbounds WHERE active), (SELECT max(coalesce(ordered_at, created_at)) FROM l2_supply.po_lines WHERE active))::date::text AS d`,
    );
    return r.d;
  }

  /** 逐行评估：入库按 关联单号（+ SKU）对上采购明细；上次采购价按同 SKU 的下单先后取。 */
  async evaluate(from: string, to: string): Promise<{ lines: PoEval[]; cutoff: string | null; scoring: SupplierScoring; source: string }> {
    const [{ params: sc, source }, cutoff] = await Promise.all([this.scoring(), this.cutoff()]);
    const rows = await this.db.query<Record<string, unknown>>(
      `WITH rcv AS (
         SELECT ref_no, sku, min(received_at) AS first_at, sum(good_qty)::float8 AS good, sum(defect_qty)::float8 AS defect,
                bool_or(good_qty IS NOT NULL OR defect_qty IS NOT NULL) AS has_qc
           FROM l2_supply.inbounds WHERE active AND ref_no <> '' GROUP BY 1, 2
       ), rcv_po AS (SELECT ref_no, min(first_at) AS first_at FROM rcv GROUP BY 1),
       l AS (
         SELECT l.*, lag(l.unit_price) OVER (PARTITION BY l.sku ORDER BY coalesce(l.ordered_at, l.created_at), l.po_no, l.item_no)::float8 AS last_price
           FROM l2_supply.po_lines l WHERE l.active AND l.sku <> '' AND l.status !~* '作废|取消|cancel'
       )
       SELECT l.po_no, l.supplier, l.buyer, l.sku, l.product_name, l.period, l.status, coalesce(l.ordered_at, l.created_at)::text AS ordered_at,
              l.expected_date::text AS expected_date, l.qty::float8 AS qty, l.received::float8 AS received, l.amount::float8 AS amount,
              l.returned::float8 AS returned, l.exchanged::float8 AS exchanged, l.unit_price::float8 AS unit_price, l.ref_price::float8 AS ref_price, l.last_price,
              coalesce(r.first_at, rp.first_at)::text AS first_at, r.good, r.defect, coalesce(r.has_qc, false) AS has_qc
         FROM l
         LEFT JOIN rcv r ON r.ref_no = l.po_no AND r.sku = l.sku
         LEFT JOIN rcv_po rp ON rp.ref_no = l.po_no
        WHERE l.period BETWEEN $1 AND $2
        ORDER BY l.period, l.po_no, l.item_no`,
      [from, to],
    );
    const cut = cutoff ? Date.parse(`${cutoff}T00:00:00Z`) : null;
    const lines = rows.map((r): PoEval => {
      const qty = Number(r.qty) || 0;
      const received = Number(r.received) || 0;
      const exp = (r.expected_date as string | null) ?? null;
      const first = (r.first_at as string | null) ?? null;
      const expT = exp ? Date.parse(`${exp}T00:00:00Z`) : null;
      const firstT = first ? Date.parse(`${first.slice(0, 10)}T00:00:00Z`) : null;
      const due = (expT != null && cut != null && expT <= cut) || CLOSED.test(String(r.status));
      let ontime: boolean | null = null;
      let lateDays: number | null = null;
      if (due && expT != null) {
        const limit = expT + sc.grace_days * DAY;
        ontime = firstT != null && firstT <= limit;
        if (!ontime) lateDays = Math.round(((firstT ?? cut ?? expT) - expT) / DAY);
      }
      const orderedT = r.ordered_at ? Date.parse(`${String(r.ordered_at).slice(0, 10)}T00:00:00Z`) : null;
      const hasQc = Boolean(r.has_qc);
      const inspected = hasQc ? (Number(r.good) || 0) + (Number(r.defect) || 0) : received;
      const defects = hasQc ? Number(r.defect) || 0 : (Number(r.returned) || 0) + (Number(r.exchanged) || 0);
      const baseline = sc.cost_basis === 'reference' ? (r.ref_price as number | null) : (r.last_price as number | null);
      const unit = Number(r.unit_price) || 0;
      return {
        poNo: String(r.po_no),
        supplier: String(r.supplier) || '（未填供应商）',
        buyer: String(r.buyer) || '（未填采购员）',
        sku: String(r.sku),
        productName: String(r.product_name),
        period: String(r.period),
        orderedAt: (r.ordered_at as string) ?? null,
        expectedDate: exp,
        firstReceivedAt: first,
        qty,
        received,
        amount: Number(r.amount) || 0,
        status: String(r.status),
        due,
        ontime,
        lateDays,
        leadDays: firstT != null && orderedT != null ? Math.round((firstT - orderedT) / DAY) : null,
        inspected,
        defects,
        qcSource: inspected > 0 ? (hasQc ? 'inbound' : 'return') : null,
        baseline: baseline != null && baseline > 0 ? baseline : null,
        saving: baseline != null && baseline > 0 ? r2((baseline - unit) * qty) : null,
      };
    });
    return { lines, cutoff, scoring: sc, source };
  }

  /** 按某个维度汇总评估结果并评分。 */
  aggregate(lines: PoEval[], keyOf: (l: PoEval) => string, sc: SupplierScoring): PerfRow[] {
    const by = new Map<string, PoEval[]>();
    for (const l of lines) by.set(keyOf(l), [...(by.get(keyOf(l)) ?? []), l]);
    return [...by.entries()]
      .map(([key, ls]) => {
        const due = ls.filter((l) => l.due);
        const timed = due.filter((l) => l.ontime != null);
        const qtyDue = due.reduce((t, l) => t + l.qty, 0);
        const insp = ls.reduce((t, l) => t + l.inspected, 0);
        const def = ls.reduce((t, l) => t + l.defects, 0);
        const withBase = ls.filter((l) => l.baseline != null);
        const baseAmt = withBase.reduce((t, l) => t + l.baseline! * l.qty, 0);
        const costDown = withBase.reduce((t, l) => t + (l.saving ?? 0), 0);
        const lead = ls.filter((l) => l.leadDays != null);
        const ontimeRate = div(timed.filter((l) => l.ontime).length, timed.length);
        const fillRate = div(due.reduce((t, l) => t + Math.min(l.received, l.qty), 0), qtyDue);
        const defectRate = div(def, insp);
        const qualityPass = defectRate == null ? null : 1 - defectRate;
        const costDownRate = div(costDown, baseAmt);
        const sources = new Set(ls.map((l) => l.qcSource).filter(Boolean));
        const parts: [number | null, number][] = [
          [ontimeRate, sc.weights.ontime],
          [qualityPass, sc.weights.quality],
          [fillRate, sc.weights.fill],
          [costDownRate == null ? null : Math.min(1, Math.max(0, 0.5 + costDownRate / (2 * sc.cost_scale))), sc.weights.cost],
        ];
        const avail = parts.filter(([v]) => v != null);
        const wsum = avail.reduce((t, [, w]) => t + w, 0);
        const enough = due.length >= sc.min_lines && wsum > 0;
        const score = enough ? avail.reduce((t, [v, w]) => t + v! * w, 0) / wsum : null;
        return {
          key,
          lines: ls.length,
          dueLines: due.length,
          amount: r2(ls.reduce((t, l) => t + l.amount, 0)),
          ontimeRate: r4(ontimeRate),
          fillRate: r4(fillRate),
          qualityPass: r4(qualityPass),
          qcSource: sources.has('inbound') ? (sources.size > 1 ? '入库质检 + 退换货' : '入库质检') : sources.size ? '退换货（近似）' : '—',
          costDown: r2(costDown),
          costDownRate: r4(costDownRate),
          leadDays: lead.length ? Math.round((lead.reduce((t, l) => t + l.leadDays!, 0) / lead.length) * 10) / 10 : null,
          lateLines: timed.filter((l) => !l.ontime).length,
          score: r4(score),
          grade: score == null ? '样本不足' : (sc.grades.find((g) => score >= g.min)?.grade ?? 'D'),
        };
      })
      .sort((a, b) => b.amount - a.amount);
  }

  private range(from?: string, to?: string, periods: string[] = []) {
    for (const p of [from, to]) if (p && !PERIOD_RE.test(p)) throw new BadRequestException('月份应为 YYYY-MM');
    const last = periods[0] ?? null;
    const t = to ?? last;
    if (!t) return null;
    // 默认看最近 3 个月（采购到货周期长，单月样本太少）
    const [y, m] = t.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 3, 1));
    const f = from ?? `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    return { from: f, to: t };
  }

  /** 供应商绩效：按供应商、按采购员，另列应到未到 / 迟到明细。 */
  async performance(q: { from?: string; to?: string }) {
    const periods = await this.periods();
    const rg = this.range(q.from, q.to, periods);
    if (!rg) return { range: null, periods, suppliers: [], buyers: [], late: [], cutoff: null, scoring: DEFAULT_SUPPLIER_SCORING, source: '内置默认', directory: [] };
    const { lines, cutoff, scoring, source } = await this.evaluate(rg.from, rg.to);
    const directory = await this.db.query<{ name: string; code: string; level: string; follower: string; settleMode: string }>(
      `SELECT name, code, level, follower, settle_mode AS "settleMode" FROM l2_supply.suppliers WHERE active ORDER BY name`,
    );
    const dir = new Map(directory.map((d) => [d.name, d]));
    const suppliers = this.aggregate(lines, (l) => l.supplier, scoring).map((r) => ({ ...r, level: dir.get(r.key)?.level ?? '', follower: dir.get(r.key)?.follower ?? '', inDirectory: dir.has(r.key) }));
    const followers = (s: { follower: string }) => s.follower;
    // 采购员、跟进人填的是员工姓名：按在职员工姓名对上工号（同名多人不对）
    const emps = await this.db.query<{ name: string; empNo: string }>(
      `SELECT name, min(emp_no) AS "empNo" FROM platform_org.employees WHERE status = 'active' GROUP BY name HAVING count(*) = 1`,
    );
    const empNo = new Map(emps.map((e) => [e.name, e.empNo]));
    const buyers = this.aggregate(lines, (l) => l.buyer, scoring).map((r) => ({ ...r, empNo: empNo.get(r.key) ?? null }));
    const late = lines
      .filter((l) => l.ontime === false)
      .sort((a, b) => (b.lateDays ?? 0) - (a.lateDays ?? 0))
      .slice(0, 200);
    const unmatchedPeople = [...new Set([...buyers.map((b) => b.key), ...suppliers.map(followers)])].filter((n) => n && !n.startsWith('（') && !empNo.has(n)).sort();
    return {
      range: rg, periods, cutoff, scoring, source,
      suppliers: suppliers.map((s) => ({ ...s, followerEmpNo: empNo.get(s.follower) ?? null })),
      buyers, late, directory, notInDirectory: suppliers.filter((s) => !s.inDirectory && directory.length).map((s) => s.key), unmatchedPeople,
    };
  }

  /** 采购单镜像（分页，按单汇总）。 */
  async orders(q: { period?: string; supplier?: string; buyer?: string; status?: string; limit?: string; offset?: string }) {
    const where = ['active'];
    const params: unknown[] = [];
    const eq = (col: string, v?: string) => {
      if (!v) return;
      params.push(v);
      where.push(`${col} = $${params.length}`);
    };
    if (q.period && !PERIOD_RE.test(q.period)) throw new BadRequestException('period 应为 YYYY-MM');
    eq('period', q.period);
    eq('supplier', q.supplier);
    eq('buyer', q.buyer);
    eq('status', q.status);
    const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 500);
    const offset = Math.max(Number(q.offset) || 0, 0);
    const w = where.join(' AND ');
    const [{ n }] = await this.db.query<{ n: number }>(`SELECT count(DISTINCT po_no)::int AS n FROM l2_supply.po_lines WHERE ${w}`, params);
    const rows = await this.db.query(
      `SELECT po_no AS "poNo", max(supplier) AS supplier, max(buyer) AS buyer, max(status) AS status, max(warehouse) AS warehouse,
              min(coalesce(ordered_at, created_at))::text AS "orderedAt", min(expected_date)::text AS "expectedDate", count(*)::int AS lines,
              sum(qty)::float8 AS qty, sum(received)::float8 AS received, sum(amount)::float8 AS amount, sum(returned + exchanged)::float8 AS "returnedExchanged",
              (SELECT min(i.received_at)::text FROM l2_supply.inbounds i WHERE i.active AND i.ref_no = p.po_no) AS "firstReceivedAt"
         FROM l2_supply.po_lines p WHERE ${w} GROUP BY po_no ORDER BY min(coalesce(ordered_at, created_at)) DESC, po_no LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    return { total: n, limit, offset, rows };
  }

  async snapshots() {
    return this.db.query<{ kind: string; snapDate: string; rows: number }>(
      `SELECT 'fba' AS kind, snap_date::text AS "snapDate", count(*)::int AS rows FROM l2_supply.fba_stock WHERE active GROUP BY 2
       UNION ALL SELECT 'local', snap_date::text, count(*)::int FROM l2_supply.local_stock WHERE active GROUP BY 2 ORDER BY 2 DESC, 1`,
    );
  }

  /**
   * 库存镜像：FBA 按父 ASIN（库龄 > 180 天占比、预计冗余及其成本、30 天仓储费、可售天数 = 可售 ÷ 最近一个月日均销量），
   * 本地 / 海外仓按仓库（低于安全库存的 SKU 数）。
   */
  async inventory(snap?: string) {
    if (snap && !DATE_RE.test(snap)) throw new BadRequestException('snap 应为 YYYY-MM-DD');
    const snaps = await this.snapshots();
    const fbaDate = snap ?? snaps.find((s) => s.kind === 'fba')?.snapDate ?? null;
    const localDate = snap ?? snaps.find((s) => s.kind === 'local')?.snapDate ?? null;
    const fba = fbaDate
      ? await this.db.query<Record<string, number | string>>(
          `SELECT coalesce(nullif(f.parent_asin, ''), l.parent_asin, '') AS "parentAsin", max(p.name) AS "parentName", count(*)::int AS mskus,
                  sum(f.total)::float8 AS total, sum(f.sellable)::float8 AS sellable, sum(f.inbound)::float8 AS inbound, sum(f.unsellable)::float8 AS unsellable,
                  sum(f.stock_cost)::float8 AS "stockCost", sum(f.age_181_270 + f.age_271_330 + f.age_331_365 + f.age_365_plus)::float8 AS "aged180",
                  sum(f.age_365_plus)::float8 AS "aged365", sum(f.excess_qty)::float8 AS excess, sum(f.excess_qty * (f.unit_cost + f.unit_firstleg))::float8 AS "excessCost",
                  sum(f.storage_30d)::float8 AS "storage30d"
             FROM l2_supply.fba_stock f
             LEFT JOIN LATERAL (SELECT parent_asin FROM platform_mdm.listings x WHERE x.msku = f.msku AND x.parent_asin IS NOT NULL LIMIT 1) l ON true
             LEFT JOIN platform_mdm.parent_asins p ON p.asin = coalesce(nullif(f.parent_asin, ''), l.parent_asin)
            WHERE f.active AND f.snap_date = $1 GROUP BY 1 ORDER BY "stockCost" DESC`,
          [fbaDate],
        )
      : [];
    // 可售天数：快照月或之前最近一个有销售明细的月份，按日均销量
    const salesPeriods = (await this.sales.periods()).filter((p) => !fbaDate || p <= fbaDate.slice(0, 7)).sort();
    const sp = salesPeriods[salesPeriods.length - 1];
    const units = new Map<string, number>();
    if (sp) for (const r of await this.sales.parentMonth([sp], ['销量'])) units.set(r.parentAsin, r.values['销量']);
    const daysIn = sp ? new Date(Date.UTC(Number(sp.slice(0, 4)), Number(sp.slice(5, 7)), 0)).getUTCDate() : 30;
    const parents = fba.map((r) => {
      const total = Number(r.total);
      const daily = (units.get(String(r.parentAsin)) ?? 0) / daysIn;
      return {
        ...r,
        aged180Share: r4(div(Number(r.aged180), total)),
        coverDays: daily > 0 ? Math.round(Number(r.sellable) / daily) : null,
        turnover: daily > 0 && total > 0 ? r4((daily * 365) / total) : null,
      };
    });
    const sum = (k: string) => r2(fba.reduce((t, r) => t + Number(r[k] ?? 0), 0));
    const local = localDate
      ? await this.db.query(
          `SELECT warehouse, count(*)::int AS skus, sum(available)::float8 AS available, sum(defect)::float8 AS defect, sum(to_arrive)::float8 AS "toArrive",
                  sum(transfer_in_transit)::float8 AS "inTransit", sum(stock_cost)::float8 AS "stockCost", sum(age_91_plus)::float8 AS "aged91",
                  count(*) FILTER (WHERE safety_stock > 0 AND available < safety_stock)::int AS "belowSafety"
             FROM l2_supply.local_stock WHERE active AND snap_date = $1 GROUP BY 1 ORDER BY "stockCost" DESC`,
          [localDate],
        )
      : [];
    return {
      snapshots: snaps,
      fbaDate,
      localDate,
      salesPeriod: sp ?? null,
      parents,
      local,
      totals: {
        fbaUnits: sum('total'),
        fbaCost: sum('stockCost'),
        aged180Share: r4(div(sum('aged180'), sum('total'))),
        excessCost: sum('excessCost'),
        storage30d: sum('storage30d'),
        localCost: r2((local as { stockCost: number }[]).reduce((t, r) => t + Number(r.stockCost), 0)),
      },
    };
  }
}
