import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { DbService } from '../../platform/db/db.service';
import { AuthUser, hasPermission } from '../../platform/identity/permissions';
import { MdmService } from '../../platform/mdm/mdm.service';
import { Caliber, parseCaliber } from '../../platform/metrics/caliber';
import { MetricsService } from '../../platform/metrics/metrics.service';
import { OrgService } from '../../platform/org/org.service';
import { SalesService } from '../../l2/sales/sales.service';
import { AttributionService } from '../attribution/attribution.service';

/** 维度：键用于分组，标签用于展示。负责人 / 角色维度按业绩归属份额拆分（与提成、绩效同一口径）。 */
export const DIMS = {
  period: '月份',
  quarter: '季度',
  shop: '店铺',
  country: '国家',
  bu: '事业部',
  category: '品类',
  parent: '父 ASIN',
  spu: 'SPU',
  msku: 'MSKU',
  person: '负责人',
  role: '归属角色',
} as const;
export type Dim = keyof typeof DIMS;

/** 度量：可加总量直接求和；比率一律先聚合后相除。 */
export const MEASURES = {
  sales: { name: '销售额', unit: 'amount' },
  gross: { name: '毛利', unit: 'amount' },
  units: { name: '销量', unit: 'count' },
  ad: { name: '广告费', unit: 'amount' },
  refund: { name: '退款金额', unit: 'amount' },
  grossMargin: { name: '毛利率', unit: 'ratio' },
  tacos: { name: 'TACOS', unit: 'ratio' },
  refundRate: { name: '退款率', unit: 'ratio' },
  asp: { name: '件均价', unit: 'amount' },
  rows: { name: '明细行数', unit: 'count' },
} as const;
export type Measure = keyof typeof MEASURES;

export interface PivotSpec {
  from: string;
  to: string;
  caliber?: string;
  rows: Dim[];
  cols?: Dim[];
  measures: Measure[];
  filters?: Partial<Record<Dim, string[]>>;
  sort?: { measure: Measure; dir: 'asc' | 'desc' } | null;
}

type Base = { sales: number; gross: number; units: number; ad: number; refund: number; rows: number };
const zero = (): Base => ({ sales: 0, gross: 0, units: 0, ad: 0, refund: 0, rows: 0 });
const div = (a: number, b: number) => (b ? a / b : null);
const r4 = (x: number | null) => (x == null ? null : Math.round(x * 10000) / 10000);
const r2 = (x: number) => Math.round(x * 100) / 100;
const PERIOD_RE = /^\d{4}-\d{2}$/;
const MAX_ROWS = 2000;
const MAX_COLS = 60;

function measureOf(b: Base, m: Measure): number | null {
  switch (m) {
    case 'grossMargin':
      return r4(div(b.gross, b.sales));
    case 'tacos':
      return r4(div(b.ad, b.sales));
    case 'refundRate':
      return r4(div(b.refund, b.sales));
    case 'asp':
      return b.units ? r2(b.sales / b.units) : null;
    case 'rows':
      return b.rows;
    default:
      return r2(b[m]);
  }
}

interface Fact {
  id: number;
  keys: Record<Dim, string>;
  labels: Partial<Record<Dim, string>>;
  base: Base;
  share: number;
  row: { period: string; dateRaw: string; shop: string; msku: string; parentAsin: string; parentName: string };
}

/** 预置视图：沿用销售明细透视台的“按负责人 / 按产品 / 负责人 × 产品”。 */
const PRESETS: { key: string; name: string; spec: Omit<PivotSpec, 'from' | 'to'> }[] = [
  { key: 'by_person', name: '按负责人', spec: { rows: ['person'], cols: [], measures: ['sales', 'gross', 'grossMargin', 'tacos'] } },
  { key: 'by_product', name: '按产品', spec: { rows: ['bu', 'parent'], cols: [], measures: ['sales', 'gross', 'grossMargin', 'units', 'refundRate'] } },
  { key: 'person_product', name: '负责人 × 产品', spec: { rows: ['person', 'parent'], cols: [], measures: ['sales', 'gross', 'grossMargin'] } },
  { key: 'parent_month', name: '父 ASIN × 月份（毛利）', spec: { rows: ['parent'], cols: ['period'], measures: ['gross'] } },
  { key: 'shop_month', name: '店铺 × 月份（销售额）', spec: { rows: ['shop'], cols: ['period'], measures: ['sales'] } },
];

/**
 * L3 自助分析（PRD v1.0 D12）：基于指标中心口径（销售额 / 毛利 / 广告费 / 退款列取自指标注册表）的多维透视，
 * 维度含组织（事业部）、产品（品类 → 父 ASIN → SPU → MSKU）、人（按业绩归属份额拆分）与时间；按数据范围过滤；
 * 支持下钻到销售明细行、保存 / 共享视图、导出 XLSX（冻结表头、末行合计）。
 */
@Injectable()
export class AnalysisService {
  constructor(
    private readonly db: DbService,
    private readonly sales: SalesService,
    private readonly metrics: MetricsService,
    private readonly mdm: MdmService,
    private readonly org: OrgService,
    private readonly attribution: AttributionService,
  ) {}

  async meta() {
    const periods = await this.metrics.periods();
    return {
      dims: Object.entries(DIMS).map(([code, name]) => ({ code, name })),
      measures: Object.entries(MEASURES).map(([code, m]) => ({ code, ...m })),
      presets: PRESETS,
      periods,
      calibers: await this.metrics.caliberPeriods(),
    };
  }

  private check(spec: PivotSpec) {
    if (!spec || typeof spec !== 'object') throw new BadRequestException('缺少分析定义');
    if (!PERIOD_RE.test(spec.from ?? '') || !PERIOD_RE.test(spec.to ?? '') || spec.from > spec.to) throw new BadRequestException('期间应为 YYYY-MM，且起始不晚于结束');
    const dims = [...(spec.rows ?? []), ...(spec.cols ?? [])];
    for (const d of [...dims, ...Object.keys(spec.filters ?? {})]) if (!(d in DIMS)) throw new BadRequestException(`未知维度 ${d}`);
    if (!spec.rows?.length) throw new BadRequestException('至少选择一个行维度');
    if (spec.rows.length > 3) throw new BadRequestException('行维度最多 3 个');
    if ((spec.cols ?? []).length > 1) throw new BadRequestException('列维度最多 1 个');
    if (new Set(dims).size !== dims.length) throw new BadRequestException('同一维度不能重复使用');
    if (!spec.measures?.length) throw new BadRequestException('至少选择一个度量');
    for (const m of spec.measures) if (!(m in MEASURES)) throw new BadRequestException(`未知度量 ${m}`);
    if (spec.sort && !(spec.sort.measure in MEASURES)) throw new BadRequestException('排序度量不正确');
  }

  /** 取数 → 事实（需要人维度时按归属份额拆分）→ 数据范围过滤。 */
  private async facts(user: AuthUser, spec: PivotSpec) {
    const caliber: Caliber = parseCaliber(spec.caliber);
    const cols = {
      sales: await this.metrics.measureColumn('SALES'),
      gross: await this.metrics.measureColumn('GROSS'),
    };
    const fc = await this.metrics.factCaliber();
    const raw = await this.sales.analysisRows(spec.from, spec.to, { sales: [cols.sales], gross: [cols.gross], units: ['销量'], ad: [fc.ad], refund: [fc.refund] }, caliber);
    const warnings: string[] = [];
    if (!raw.length) warnings.push(`${spec.from} ~ ${spec.to} 没有销售明细`);

    // 数据范围：与指标看板一致（全量权限 / all 岗位看全部；否则事业部内 + 本人负责的父 ASIN；人维度只展开范围内员工）
    const scope = await this.mdm.scopeFor(user, 'platform.metrics.view_all');
    const visibleParents = scope.all ? null : new Set((await this.mdm.parentAsins(user)).map((p) => p.asin));
    const visibleEmployees = scope.all ? null : await this.org.employeeIdsInUnits(scope.units);
    if (visibleEmployees && scope.employeeId) visibleEmployees.add(scope.employeeId);

    const parents = new Map((await this.mdm.parentList()).map((p) => [p.asin, p]));
    const unitNames = new Map(((await this.org.units()) as { code: string; name: string }[]).map((u) => [u.code, u.name]));
    const spus = new Map((await this.mdm.skuSpus()).map((s) => [s.sku, s]));
    const roleNames = new Map(((await this.mdm.roles()) as { code: string; name: string }[]).map((r) => [r.code, r.name]));

    const dims = new Set<Dim>([...spec.rows, ...(spec.cols ?? []), ...(Object.keys(spec.filters ?? {}) as Dim[])]);
    const byPerson = dims.has('person') || dims.has('role');
    const engines = new Map<string, Awaited<ReturnType<AttributionService['engineFor']>>['engine'] | null>();
    if (byPerson) {
      for (const p of [...new Set(raw.map((r) => r.period))]) {
        try {
          engines.set(p, (await this.attribution.engineFor(p)).engine);
        } catch (e) {
          engines.set(p, null);
          warnings.push(`${p}：${(e as Error).message}，负责人记为“未归属”`);
        }
      }
    }
    const empIds = new Set<string>();
    const out: Fact[] = [];
    let hidden = 0;
    for (const r of raw) {
      if (visibleParents && !visibleParents.has(r.parentAsin)) {
        hidden++;
        continue;
      }
      const pa = parents.get(r.parentAsin);
      const spu = spus.get(r.sku);
      const q = `${r.period.slice(0, 4)}-Q${Math.ceil(Number(r.period.slice(5, 7)) / 3)}`;
      const base: Base = { sales: r.values.sales, gross: r.values.gross, units: r.values.units, ad: Math.abs(r.values.ad), refund: Math.abs(r.values.refund), rows: 1 };
      const keys = {
        period: r.period,
        quarter: q,
        shop: r.shop,
        country: r.country,
        bu: pa?.buUnit ?? '',
        category: pa?.category ?? '',
        parent: r.parentAsin,
        spu: spu?.spuCode ?? '',
        msku: r.msku,
        person: '',
        role: '',
      } as Record<Dim, string>;
      const labels: Partial<Record<Dim, string>> = {
        bu: pa?.buUnit ? unitNames.get(pa.buUnit) ?? pa.buUnit : '未归事业部',
        category: pa?.category || '未分类',
        parent: r.parentAsin ? `${r.parentAsin} ${pa?.name ?? r.parentName}` : '未挂父体',
        spu: spu?.spuCode ? `${spu.spuCode} ${spu.spuName ?? ''}`.trim() : '未映射 SPU',
      };
      const row = { period: r.period, dateRaw: r.dateRaw, shop: r.shop, msku: r.msku, parentAsin: r.parentAsin, parentName: r.parentName };
      if (!byPerson) {
        out.push({ id: r.id, keys, labels, base, share: 1, row });
        continue;
      }
      const engine = engines.get(r.period);
      const shares = engine && r.parentAsin ? engine.sharesOn(r.parentAsin, r.dateFrom) : new Map<string, Map<string, number>>();
      let allocated = 0;
      const other = new Map<string, number>(); // 范围外员工按角色合并
      for (const [emp, roles] of shares) {
        for (const [role, share] of roles) {
          if (!share) continue;
          allocated += share;
          if (visibleEmployees && !visibleEmployees.has(emp)) {
            other.set(role, (other.get(role) ?? 0) + share);
            continue;
          }
          empIds.add(emp);
          out.push({ id: r.id, keys: { ...keys, person: emp, role }, labels: { ...labels, role: roleNames.get(role) ?? role }, base: scale(base, share), share, row });
        }
      }
      for (const [role, share] of other) out.push({ id: r.id, keys: { ...keys, person: '~other', role }, labels: { ...labels, person: '其他人员', role: roleNames.get(role) ?? role }, base: scale(base, share), share, row });
      if (allocated < 0.999999) {
        const rest = 1 - allocated;
        out.push({ id: r.id, keys: { ...keys, person: '~none', role: '~none' }, labels: { ...labels, person: '未归属', role: '未归属' }, base: scale(base, rest), share: rest, row });
      }
    }
    const names = await this.org.employeeNames([...empIds]);
    for (const f of out) if (f.keys.person && !f.keys.person.startsWith('~')) f.labels.person = names.get(f.keys.person)?.name ?? f.keys.person;
    if (hidden) warnings.push(`数据范围外的 ${hidden} 行未计入`);

    // 筛选（按键或标签匹配）
    const filters = Object.entries(spec.filters ?? {}).filter(([, v]) => Array.isArray(v) && v.length) as [Dim, string[]][];
    const facts = filters.length ? out.filter((f) => filters.every(([d, vs]) => vs.includes(f.keys[d]) || vs.includes(label(f, d)))) : out;
    return { facts, warnings, caliber, scope: scope.all ? 'all' : 'limited' };
  }

  async pivot(user: AuthUser, spec: PivotSpec) {
    this.check(spec);
    const { facts, warnings, caliber, scope } = await this.facts(user, spec);
    const cols = spec.cols ?? [];
    const colDim = cols[0] ?? null;
    const rowMap = new Map<string, { keys: string[]; labels: string[]; cells: Map<string, Base>; total: Base }>();
    const colMap = new Map<string, { key: string; label: string; total: Base }>();
    const grand = zero();
    for (const f of facts) {
      const rk = spec.rows.map((d) => f.keys[d]);
      const id = rk.join('\u0001');
      let row = rowMap.get(id);
      if (!row) rowMap.set(id, (row = { keys: rk, labels: spec.rows.map((d) => label(f, d)), cells: new Map(), total: zero() }));
      add(row.total, f.base);
      add(grand, f.base);
      if (colDim) {
        const ck = f.keys[colDim];
        let c = colMap.get(ck);
        if (!c) colMap.set(ck, (c = { key: ck, label: label(f, colDim), total: zero() }));
        add(c.total, f.base);
        const cell = row.cells.get(ck) ?? row.cells.set(ck, zero()).get(ck)!;
        add(cell, f.base);
      }
    }
    if (colMap.size > MAX_COLS) throw new BadRequestException(`列维度取值 ${colMap.size} 个，超过 ${MAX_COLS} 个，请加筛选或换维度`);
    const timeDim = (d: Dim) => d === 'period' || d === 'quarter';
    const columns = [...colMap.values()].sort((a, b) => (colDim && timeDim(colDim) ? a.key.localeCompare(b.key) : (b.total.sales - a.total.sales) || a.label.localeCompare(b.label)));
    const sort = spec.sort ?? (timeDim(spec.rows[0]) ? null : { measure: spec.measures[0], dir: 'desc' as const });
    let rows = [...rowMap.values()];
    rows.sort((a, b) => {
      // 先按外层维度分组（保持层级），最内层按排序度量
      for (let i = 0; i < spec.rows.length - 1; i++) {
        const c = a.labels[i].localeCompare(b.labels[i]);
        if (c) return c;
      }
      if (!sort) return a.keys[a.keys.length - 1].localeCompare(b.keys[b.keys.length - 1]);
      const x = measureOf(a.total, sort.measure) ?? -Infinity;
      const y = measureOf(b.total, sort.measure) ?? -Infinity;
      return sort.dir === 'asc' ? x - y : y - x;
    });
    const truncated = rows.length > MAX_ROWS;
    if (truncated) {
      warnings.push(`共 ${rows.length} 行，只显示前 ${MAX_ROWS} 行，请加筛选`);
      rows = rows.slice(0, MAX_ROWS);
    }
    const vals = (b: Base) => Object.fromEntries(spec.measures.map((m) => [m, measureOf(b, m)]));
    return {
      spec: { ...spec, cols },
      caliber,
      scope,
      warnings,
      rowDims: spec.rows.map((d) => ({ code: d, name: DIMS[d] })),
      colDim: colDim ? { code: colDim, name: DIMS[colDim] } : null,
      measures: spec.measures.map((m) => ({ code: m, ...MEASURES[m] })),
      columns: columns.map((c) => ({ key: c.key, label: c.label, values: vals(c.total) })),
      rows: rows.map((r) => ({
        keys: r.keys,
        labels: r.labels,
        cells: Object.fromEntries([...r.cells].map(([k, b]) => [k, vals(b)])),
        total: vals(r.total),
      })),
      total: vals(grand),
      factCount: facts.length,
    };
  }

  /** 下钻：单元格（行键 + 列键）对应的销售明细行，负责人维度带归属份额。 */
  async detail(user: AuthUser, spec: PivotSpec, keys: Partial<Record<Dim, string>>) {
    this.check(spec);
    const { facts } = await this.facts(user, spec);
    const pick = Object.entries(keys ?? {}).filter(([d]) => d in DIMS) as [Dim, string][];
    const hit = facts.filter((f) => pick.every(([d, v]) => f.keys[d] === v));
    const sum = zero();
    for (const f of hit) add(sum, f.base);
    return {
      count: hit.length,
      total: { sales: r2(sum.sales), gross: r2(sum.gross), units: r2(sum.units) },
      rows: hit
        .sort((a, b) => b.base.sales - a.base.sales)
        .slice(0, 200)
        .map((f) => ({
          id: f.id,
          ...f.row,
          person: f.labels.person ?? null,
          role: f.labels.role ?? null,
          share: f.share === 1 ? null : r4(f.share),
          sales: r2(f.base.sales),
          gross: r2(f.base.gross),
          units: r2(f.base.units),
          ad: r2(f.base.ad),
        })),
    };
  }

  async export(user: AuthUser, spec: PivotSpec, name?: string): Promise<Buffer> {
    const p = await this.pivot(user, spec);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet((name || '自助分析').slice(0, 31));
    const header = [...p.rowDims.map((d) => d.name)];
    const mcols: { col: string | null; m: Measure }[] = [];
    for (const c of p.columns) for (const m of p.measures) mcols.push({ col: c.key, m: m.code as Measure });
    for (const m of p.measures) mcols.push({ col: null, m: m.code as Measure });
    const label = (x: { col: string | null; m: Measure }) =>
      `${x.col == null ? (p.columns.length ? '合计 · ' : '') : `${p.columns.find((c) => c.key === x.col)!.label} · `}${MEASURES[x.m].name}`;
    ws.addRow([...header, ...mcols.map(label)]).font = { bold: true };
    for (const r of p.rows) ws.addRow([...r.labels, ...mcols.map((x) => (x.col == null ? r.total[x.m] : r.cells[x.col]?.[x.m] ?? null))]);
    const t = ws.addRow(['合计', ...Array(header.length - 1).fill(''), ...mcols.map((x) => (x.col == null ? p.total[x.m] : p.columns.find((c) => c.key === x.col)!.values[x.m]))]);
    t.font = { bold: true };
    mcols.forEach((x, i) => {
      const col = ws.getColumn(header.length + i + 1);
      col.numFmt = MEASURES[x.m].unit === 'ratio' ? '0.00%' : MEASURES[x.m].unit === 'count' ? '#,##0' : '#,##0.00';
      col.width = 14;
    });
    header.forEach((_, i) => (ws.getColumn(i + 1).width = 24));
    ws.views = [{ state: 'frozen', xSplit: header.length, ySplit: 1 }];
    ws.addRow([]);
    ws.addRow([`口径：${p.caliber === 'shipping' ? '发货' : '结算'}；期间 ${spec.from} ~ ${spec.to}；数据范围：${p.scope === 'all' ? '全部' : '本人范围'}；比率按合计值计算`]);
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  // ───────── 视图 ─────────

  async views(user: AuthUser) {
    return this.db.query(
      `SELECT id::int, name, spec, shared, owner_name AS "ownerName", owner_id = $1 AS mine, updated_at AS "updatedAt"
         FROM l3_analysis.views WHERE owner_id = $1 OR shared ORDER BY shared, name`,
      [user.id],
    );
  }

  async saveView(user: AuthUser, b: { id?: number; name?: string; spec?: PivotSpec; shared?: boolean }) {
    const name = b.name?.trim();
    if (!name) throw new BadRequestException('请填写视图名称');
    this.check(b.spec as PivotSpec);
    if (b.shared && !hasPermission(user.permissions, 'l3.analysis.share')) throw new ForbiddenException('无共享视图权限');
    if (b.id) {
      const [v] = await this.db.query<{ ownerId: string }>(`SELECT owner_id AS "ownerId" FROM l3_analysis.views WHERE id = $1`, [b.id]);
      if (!v) throw new NotFoundException('视图不存在');
      if (v.ownerId !== user.id) throw new ForbiddenException('只能修改本人的视图');
      await this.db.query(`UPDATE l3_analysis.views SET name = $2, spec = $3, shared = $4, updated_at = now() WHERE id = $1`, [b.id, name, JSON.stringify(b.spec), !!b.shared]);
      return { id: b.id };
    }
    const [r] = await this.db.query<{ id: number }>(
      `INSERT INTO l3_analysis.views(name, spec, shared, owner_id, owner_name) VALUES ($1,$2,$3,$4,$5) RETURNING id::int`,
      [name, JSON.stringify(b.spec), !!b.shared, user.id, user.displayName],
    );
    return { id: r.id };
  }

  async deleteView(user: AuthUser, id: number) {
    const [v] = await this.db.query<{ ownerId: string }>(`SELECT owner_id AS "ownerId" FROM l3_analysis.views WHERE id = $1`, [id]);
    if (!v) throw new NotFoundException('视图不存在');
    if (v.ownerId !== user.id) throw new ForbiddenException('只能删除本人的视图');
    await this.db.query(`DELETE FROM l3_analysis.views WHERE id = $1`, [id]);
    return { ok: true };
  }
}

function add(a: Base, b: Base) {
  a.sales += b.sales;
  a.gross += b.gross;
  a.units += b.units;
  a.ad += b.ad;
  a.refund += b.refund;
  a.rows += b.rows;
}
function scale(b: Base, k: number): Base {
  return { sales: b.sales * k, gross: b.gross * k, units: b.units * k, ad: b.ad * k, refund: b.refund * k, rows: b.rows * k };
}
function label(f: Fact, d: Dim): string {
  return f.labels[d] ?? (f.keys[d] || '（空）');
}
