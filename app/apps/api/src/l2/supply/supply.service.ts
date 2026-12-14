import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigRegistry } from '../../platform/config/config.registry';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { SalesService } from '../sales/sales.service';
import { ForecastService } from '../forecast/forecast.service';
import { DEFAULT_SUPPLIER_SCORING, SUPPLIER_SCORING, SupplierScoring, validateSupplierScoring } from './supply.config';
import { SUPPLY_IMPORTERS } from './supply.importers';

const TZ = 'Asia/Shanghai';
const PERIOD_RE = /^\d{4}-\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number | null) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
const div = (a: number, b: number) => (b > 0 ? a / b : null);
const DAY = 86_400_000;
const addMonths = (p: string, n: number) => {
  const d = new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5, 7)) - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const lastDay = (p: string) => new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5, 7)), 0)).toISOString().slice(0, 10);

/** 专项指标输入（结构与 L3 绩效的 KpiInput 一致；L2 不依赖 L3）。 */
export interface SupplyKpiInput {
  type: string;
  subject: string;
  metrics: Record<string, number>;
}
export const SUPPLY_KPI_TYPE = '供应链';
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
    private readonly forecast: ForecastService,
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
      `SELECT 'fba' AS kind, snap_date::text AS "snapDate", count(*)::int AS rows FROM l2_supply.fba_stock_v GROUP BY 2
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
             FROM l2_supply.fba_stock_v f
             LEFT JOIN LATERAL (SELECT parent_asin FROM platform_mdm.listings x WHERE x.msku = f.msku AND x.parent_asin IS NOT NULL LIMIT 1) l ON true
             LEFT JOIN platform_mdm.parent_asins p ON p.asin = coalesce(nullif(f.parent_asin, ''), l.parent_asin)
            WHERE f.snap_date = $1 GROUP BY 1 ORDER BY "stockCost" DESC`,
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
    // 本快照的来源（SP-API / 领星）、店铺与仓储费币种、缺成本的 MSKU 数
    const fbaSource = fbaDate
      ? (
          await this.db.query<{ source: string; shops: string[]; currencies: string[]; noCost: number }>(
            `SELECT source, array_agg(DISTINCT shop) FILTER (WHERE shop <> '') AS shops, array_agg(DISTINCT currency) FILTER (WHERE currency <> '') AS currencies,
                    count(*) FILTER (WHERE source = 'SP' AND cost_source = '' AND total > 0)::int AS "noCost"
               FROM l2_supply.fba_stock_v WHERE snap_date = $1 GROUP BY 1`,
            [fbaDate],
          )
        ).map((r) => ({ ...r, shops: r.shops ?? [], currencies: r.currencies ?? [] }))
      : [];
    return {
      snapshots: snaps,
      fbaDate,
      fbaSource,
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

  // ───────── 按岗位接入考核（阶段 3 ② 下） ─────────

  /** 在职员工姓名 → 工号（同名多人不对）。 */
  private async empNoByName(): Promise<Map<string, string>> {
    const rows = await this.db.query<{ name: string; empNo: string }>(
      `SELECT name, min(emp_no) AS "empNo" FROM platform_org.employees WHERE status = 'active' GROUP BY name HAVING count(*) = 1`,
    );
    return new Map(rows.map((e) => [e.name, e.empNo]));
  }

  /** 期内任职岗位带某角色的员工（如 planner）。 */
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

  /** 采购明细的月度指标：准时 / 到货按“预计到货在当月”，合格率按“首次入库在当月”，降本按“下单在当月”。 */
  private monthly(lines: PoEval[], period: string) {
    const due = lines.filter((l) => l.due && l.expectedDate?.startsWith(period));
    const timed = due.filter((l) => l.ontime != null);
    const qc = lines.filter((l) => l.firstReceivedAt?.startsWith(period) && l.inspected > 0);
    const ordered = lines.filter((l) => l.period === period);
    const withBase = ordered.filter((l) => l.baseline != null);
    const qtyDue = due.reduce((t, l) => t + l.qty, 0);
    const insp = qc.reduce((t, l) => t + l.inspected, 0);
    const m: Record<string, number> = {};
    if (timed.length) m['准时交付率'] = r4(timed.filter((l) => l.ontime).length / timed.length)!;
    if (qtyDue > 0) m['到货率'] = r4(due.reduce((t, l) => t + Math.min(l.received, l.qty), 0) / qtyDue)!;
    if (insp > 0) m['质检合格率'] = r4(1 - qc.reduce((t, l) => t + l.defects, 0) / insp)!;
    if (ordered.length) m['降本额'] = r2(withBase.reduce((t, l) => t + (l.saving ?? 0), 0));
    const baseAmt = withBase.reduce((t, l) => t + l.baseline! * l.qty, 0);
    if (baseAmt > 0) m['降本率'] = r4(withBase.reduce((t, l) => t + (l.saving ?? 0), 0) / baseAmt)!;
    m['应到明细数'] = due.length;
    return m;
  }

  /**
   * 「供应链」专项指标（按人按月），由 l3/performance/supply.kpi.ts 登记到考核取数：
   * - 采购员（采购单“采购员”姓名 → 工号）：准时交付率、到货率、质检合格率、降本额、降本率；
   *   采购角色的人另有“团队”同名指标（全部采购明细）；
   * - 跟进人（供应商列表“跟进人”）：供应商评分 = 所跟进供应商滚动 3 个月评分按采购金额加权、D 级供应商数；
   * - FBA 库存“负责人”：超龄库存货值占比（库龄 > 180 天）、冗余库存成本；
   * - 计划角色：全公司冗余库存货值占比、超龄库存货值占比、年化库存周转（系统）、补货建议采纳率。
   * 库存类取当月最后一份快照；当月没有快照则不出数。
   */
  async kpiInputs(period: string): Promise<SupplyKpiInput[]> {
    if (!PERIOD_RE.test(period)) return [];
    const periods = await this.periods();
    const out = new Map<string, Record<string, number>>();
    const put = (empNo: string | undefined, m: Record<string, number>) => {
      if (!empNo || !Object.keys(m).length) return;
      out.set(empNo, { ...(out.get(empNo) ?? {}), ...m });
    };
    const names = await this.empNoByName();
    if (periods.length) {
      const { lines, scoring } = await this.evaluate(addMonths(period, -3), period);
      const by = new Map<string, PoEval[]>();
      for (const l of lines) by.set(l.buyer, [...(by.get(l.buyer) ?? []), l]);
      for (const [buyer, ls] of by) {
        const m = this.monthly(ls, period);
        if (m['应到明细数'] || m['降本额'] != null || m['质检合格率'] != null) put(names.get(buyer), m);
      }
      const team = Object.fromEntries(Object.entries(this.monthly(lines, period)).map(([k, v]) => [`团队${k}`, v]));
      for (const e of await this.holders('purchaser', period)) put(e, team);
      // 跟进人：滚动 3 个月供应商评分
      const recent = lines.filter((l) => l.period >= addMonths(period, -2) && l.period <= period);
      const sup = this.aggregate(recent, (l) => l.supplier, scoring);
      const dir = await this.db.query<{ name: string; follower: string }>(`SELECT name, follower FROM l2_supply.suppliers WHERE active AND follower <> ''`);
      const fol = new Map<string, { w: number; s: number; d: number; n: number }>();
      for (const d of dir) {
        const r = sup.find((x) => x.key === d.name);
        if (!r || r.score == null) continue;
        const f = fol.get(d.follower) ?? { w: 0, s: 0, d: 0, n: 0 };
        f.w += r.amount;
        f.s += r.score * r.amount;
        f.n++;
        if (r.grade === 'D') f.d++;
        fol.set(d.follower, f);
      }
      for (const [name, f] of fol) if (f.w > 0) put(names.get(name), { 供应商评分: r4(f.s / f.w)!, D级供应商数: f.d, 评级供应商数: f.n });
    }
    // 库存：当月最后一份 FBA 快照
    const [snap] = await this.db.query<{ d: string | null }>(
      `SELECT max(snap_date)::text AS d FROM l2_supply.fba_stock_v WHERE snap_date BETWEEN $1::date AND $2::date`,
      [`${period}-01`, lastDay(period)],
    );
    if (snap?.d) {
      const owners = await this.db.query<{ owner: string; value: number; aged: number; excess: number }>(
        `SELECT owner, sum(total * (unit_cost + unit_firstleg))::float8 AS value,
                sum((age_181_270 + age_271_330 + age_331_365 + age_365_plus) * (unit_cost + unit_firstleg))::float8 AS aged,
                sum(excess_qty * (unit_cost + unit_firstleg))::float8 AS excess
           FROM l2_supply.fba_stock_v WHERE snap_date = $1 GROUP BY 1`,
        [snap.d],
      );
      for (const o of owners) if (o.value > 0) put(names.get(o.owner), { 超龄库存货值占比: r4(o.aged / o.value)!, 冗余库存成本: r2(o.excess) });
      const value = owners.reduce((t, o) => t + o.value, 0);
      const plan: Record<string, number> = {};
      if (value > 0) {
        plan['冗余库存货值占比'] = r4(owners.reduce((t, o) => t + o.excess, 0) / value)!;
        plan['超龄库存货值占比'] = r4(owners.reduce((t, o) => t + o.aged, 0) / value)!;
      }
      const inv = await this.inventory(snap.d);
      const tot = (p: object) => Number((p as Record<string, unknown>).total) || 0;
      const units = inv.parents.reduce((t, p) => t + tot(p), 0);
      const turn = inv.parents.filter((p) => p.turnover != null).reduce((t, p) => t + Number(p.turnover) * tot(p), 0);
      if (units > 0 && turn > 0) plan['年化库存周转（系统）'] = r4(turn / units)!;
      const ad = await this.adoption({ from: period, to: period });
      if (ad.summary.suggestions) plan['补货建议采纳率'] = ad.summary.rate!;
      for (const e of await this.holders('planner', period)) put(e, plan);
    } else {
      const ad = await this.adoption({ from: period, to: period });
      if (ad.summary.suggestions) for (const e of await this.holders('planner', period)) put(e, { 补货建议采纳率: ad.summary.rate! });
    }
    return [...out.entries()].map(([subject, metrics]) => ({ type: SUPPLY_KPI_TYPE, subject, metrics }));
  }

  /** 专项指标预览：带姓名与岗位。 */
  async kpiPreview(period: string) {
    const rows = await this.kpiInputs(period);
    const emps = await this.db.query<{ empNo: string; name: string; position: string | null }>(
      `SELECT DISTINCT ON (e.emp_no) e.emp_no AS "empNo", e.name, p.name AS position FROM platform_org.employees e
         LEFT JOIN platform_org.assignments a ON a.employee_id = e.id AND a.is_primary AND a.valid_from <= $2::date AND (a.valid_to IS NULL OR a.valid_to >= $1::date)
         LEFT JOIN platform_org.positions p ON p.code = a.position_code
        WHERE e.emp_no = ANY($3) ORDER BY e.emp_no, a.valid_from DESC`,
      [`${period}-01`, lastDay(period), rows.map((r) => r.subject)],
    );
    const by = new Map(emps.map((e) => [e.empNo, e]));
    return rows.map((r) => ({ empNo: r.subject, name: by.get(r.subject)?.name ?? r.subject, position: by.get(r.subject)?.position ?? null, metrics: r.metrics })).sort((a, b) => a.empNo.localeCompare(b.empNo));
  }

  /**
   * 补货建议采纳：已确认的补货建议（预测模块 ForecastService）与确认后 adoption_window_days 天内该父 ASIN 下的采购单数量对照。
   * 采纳量 = min(下单量, 确认量)；采纳率 = Σ采纳量 ÷ Σ确认量。父 ASIN 的 SKU 经主数据 Listing（SKU / MSKU）对上采购明细。
   */
  async adoption(q: { from?: string; to?: string }) {
    for (const p of [q.from, q.to]) if (p && !PERIOD_RE.test(p)) throw new BadRequestException('月份应为 YYYY-MM');
    const { params } = await this.scoring();
    const win = params.adoption_window_days ?? 30;
    const sug = await this.forecast.confirmedReplenishments(q.from ?? null, q.to ?? null);
    const rows = sug.length
      ? await this.db.query<{ id: number; parentAsin: string; parentName: string | null; decidedAt: string; decidedBy: string | null; finalQty: number; ordered: number; poCount: number; pos: string[] }>(
          `WITH s AS (
             SELECT * FROM unnest($1::int[], $2::text[], $3::int[], $4::date[], $5::text[]) AS s(id, parent_asin, final_qty, decided_on, decided_by)
           ), k AS (
             SELECT DISTINCT parent_asin, key FROM platform_mdm.listings, LATERAL (VALUES (sku), (msku)) v(key) WHERE parent_asin IS NOT NULL AND key IS NOT NULL AND key <> ''
           )
           SELECT s.id, s.parent_asin AS "parentAsin", p.name AS "parentName", s.decided_on::text AS "decidedAt", s.decided_by AS "decidedBy", s.final_qty AS "finalQty",
                  coalesce(sum(l.qty), 0)::float8 AS ordered, count(DISTINCT l.po_no)::int AS "poCount", coalesce(array_remove(array_agg(DISTINCT l.po_no), NULL), '{}') AS pos
             FROM s
             LEFT JOIN platform_mdm.parent_asins p ON p.asin = s.parent_asin
             LEFT JOIN l2_supply.po_lines l ON l.active AND l.status !~* '作废|取消|cancel'
                  AND coalesce(l.ordered_at, l.created_at) >= s.decided_on AND coalesce(l.ordered_at, l.created_at) < s.decided_on + $6::int
                  AND EXISTS (SELECT 1 FROM k WHERE k.parent_asin = s.parent_asin AND (k.key = l.sku OR k.key = l.msku))
            GROUP BY s.id, s.parent_asin, p.name, s.decided_on, s.decided_by, s.final_qty
            ORDER BY s.decided_on DESC, s.id`,
          [sug.map((x) => x.id), sug.map((x) => x.parentAsin), sug.map((x) => x.finalQty), sug.map((x) => x.decidedOn), sug.map((x) => x.decidedBy), win],
        )
      : [];
    const list = rows.map((r) => ({ ...r, adopted: Math.min(r.ordered, r.finalQty), rate: r4(Math.min(r.ordered, r.finalQty) / r.finalQty), over: r.ordered > r.finalQty * 1.2 }));
    const fin = list.reduce((t, r) => t + r.finalQty, 0);
    return {
      windowDays: win,
      rows: list,
      summary: { suggestions: list.length, finalQty: fin, ordered: r2(list.reduce((t, r) => t + r.ordered, 0)), adopted: r2(list.reduce((t, r) => t + r.adopted, 0)), rate: fin > 0 ? r4(list.reduce((t, r) => t + r.adopted, 0) / fin) : null, notOrdered: list.filter((r) => !r.poCount).length, over: list.filter((r) => r.over).length },
    };
  }

  /**
   * 库存资金占用（在库 + 在途 + 已下单）按父 ASIN：FBA 库存成本 + FBA 在途 ×（采购 + 头程）+ 本地 / 海外仓库存成本 + 未到货采购金额（待到货量 × 单价）。
   * 本地仓与采购单按 SKU / MSKU 经主数据 Listing 归到父 ASIN，对不上的单列。
   */
  async capital(snap?: string) {
    if (snap && !DATE_RE.test(snap)) throw new BadRequestException('snap 应为 YYYY-MM-DD');
    // 快照按日期倒序：取不晚于 snap 的最近一份（FBA、本地仓分别取）
    const snaps = await this.snapshots();
    const pick = (kind: string) => snaps.find((s) => s.kind === kind && (!snap || s.snapDate <= snap))?.snapDate ?? null;
    const fbaDate = pick('fba');
    const localDate = pick('local');
    const rows = await this.db.query<{ parentAsin: string | null; part: string; amount: number }>(
      `WITH k AS (
         SELECT DISTINCT ON (key) key, parent_asin FROM platform_mdm.listings, LATERAL (VALUES (sku), (msku)) v(key)
          WHERE parent_asin IS NOT NULL AND key IS NOT NULL AND key <> '' ORDER BY key, parent_asin
       )
       SELECT coalesce(nullif(f.parent_asin, ''), k.parent_asin) AS "parentAsin", 'fba' AS part, sum(f.stock_cost)::float8 AS amount
         FROM l2_supply.fba_stock_v f LEFT JOIN k ON k.key = f.msku WHERE f.snap_date = $1 GROUP BY 1
       UNION ALL
       SELECT coalesce(nullif(f.parent_asin, ''), k.parent_asin), 'inbound', sum(f.inbound * (f.unit_cost + f.unit_firstleg))::float8
         FROM l2_supply.fba_stock_v f LEFT JOIN k ON k.key = f.msku WHERE f.snap_date = $1 GROUP BY 1
       UNION ALL
       SELECT coalesce(k1.parent_asin, k2.parent_asin), 'local', sum(s.stock_cost)::float8
         FROM l2_supply.local_stock s LEFT JOIN k k1 ON k1.key = s.sku LEFT JOIN k k2 ON k2.key = s.msku WHERE s.active AND s.snap_date = $2 GROUP BY 1
       UNION ALL
       SELECT coalesce(k1.parent_asin, k2.parent_asin), 'open_po', sum(l.pending * l.unit_price)::float8
         FROM l2_supply.po_lines l LEFT JOIN k k1 ON k1.key = l.sku LEFT JOIN k k2 ON k2.key = l.msku
        WHERE l.active AND l.pending > 0 AND l.status !~* '作废|取消|cancel|完成|结束|关闭' GROUP BY 1`,
      [fbaDate, localDate],
    );
    const names = new Map(
      (await this.db.query<{ asin: string; name: string; unit: string | null }>(`SELECT asin, name, bu_unit AS unit FROM platform_mdm.parent_asins`)).map((p) => [p.asin, p]),
    );
    const by = new Map<string, { parentAsin: string; parentName: string; unit: string | null; fba: number; inbound: number; local: number; openPo: number; total: number }>();
    for (const r of rows) {
      const key = r.parentAsin ?? '';
      const x = by.get(key) ?? { parentAsin: key, parentName: names.get(key)?.name ?? (key ? key : '（未对上父 ASIN）'), unit: names.get(key)?.unit ?? null, fba: 0, inbound: 0, local: 0, openPo: 0, total: 0 };
      const v = Number(r.amount) || 0;
      if (r.part === 'fba') x.fba += v;
      else if (r.part === 'inbound') x.inbound += v;
      else if (r.part === 'local') x.local += v;
      else x.openPo += v;
      x.total += v;
      by.set(key, x);
    }
    const parents = [...by.values()].map((x) => ({ ...x, fba: r2(x.fba), inbound: r2(x.inbound), local: r2(x.local), openPo: r2(x.openPo), total: r2(x.total) })).sort((a, b) => b.total - a.total);
    return { fbaDate, localDate, parents, total: r2(parents.reduce((t, p) => t + p.total, 0)), unmapped: r2(parents.filter((p) => !p.parentAsin).reduce((t, p) => t + p.total, 0)) };
  }
}
