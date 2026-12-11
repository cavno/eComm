import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../platform/audit/audit.service';
import { ConfigRegistry, SimulationResult } from '../../platform/config/config.registry';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser } from '../../platform/identity/permissions';
import { round2 } from '../../platform/ingest/normalize';
import { MdmService } from '../../platform/mdm/mdm.service';
import { Caliber, caliberLabel, DEFAULT_CALIBER } from '../../platform/metrics/caliber';
import { MetricsRegistry, ParentMonthTarget } from '../../platform/metrics/metrics.registry';
import { MetricsService } from '../../platform/metrics/metrics.service';
import { OrgService } from '../../platform/org/org.service';
import { SalesService } from '../../l2/sales/sales.service';
import { ATTRIBUTION_RULE, validateAttribution } from './attribution.config';
import { AttributionEngine, AttributionParams, AttrRow, PersonMonth } from './engine';

const PERIOD_RE = /^\d{4}-\d{2}$/;

/**
 * L3 业绩归属引擎：规则来自配置治理（类型 attribution_rule，按期间首日取生效版本），
 * 结果逐行落库并记录规则版本，可追溯到销售明细行。
 */
@Injectable()
export class AttributionService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly mdm: MdmService,
    private readonly org: OrgService,
    private readonly metrics: MetricsRegistry,
    private readonly metricsService: MetricsService,
    private readonly sales: SalesService,
    private readonly config: ConfigService,
    private readonly configTypes: ConfigRegistry,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.metrics.setAttribution({ personMonths: (rows, targets) => this.personMonths(rows, targets) });
    this.configTypes.register({
      code: ATTRIBUTION_RULE,
      name: '业绩归属规则',
      module: 'l3_attribution',
      description: '生命周期阶段、各角色毛利份额模板、主副拆分、无开发人并入、销售额考核份额、交接策略',
      lockByPeriod: true,
      validate: async (params) => validateAttribution(params, (await this.mdm.roles()).map((r) => String(r.code))),
      simulate: (params, ctx) => this.simulate(params as AttributionParams, ctx.period),
    });
  }

  /** 期间首日生效的归属规则（MVP 要求恰好一个方案生效）。 */
  async ruleFor(period: string) {
    const all = await this.config.resolveAll<AttributionParams>(ATTRIBUTION_RULE, `${period}-01`);
    if (!all.length) throw new BadRequestException(`${period} 没有生效的业绩归属规则`);
    if (all.length > 1) throw new BadRequestException(`${period} 同时有 ${all.length} 个归属规则生效（按适用范围区分将在后续里程碑支持）`);
    return all[0];
  }

  private async build(params: AttributionParams) {
    const [launch, owners] = await Promise.all([this.mdm.launchMonths(), this.mdm.parentOwnershipSpans()]);
    return new AttributionEngine(params, launch, owners);
  }

  async engineFor(period: string) {
    const rule = await this.ruleFor(period);
    return { rule, engine: await this.build(rule.params) };
  }

  /** 供指标中心：逐月取当月生效规则计算个人 × 月业绩事实。 */
  async personMonths(rows: AttrRow[], targets: ParentMonthTarget[]) {
    const periods = [...new Set([...rows.map((r) => r.period), ...targets.map((t) => t.period)])].sort();
    const people: PersonMonth[] = [];
    let label = '';
    for (const p of periods) {
      const { rule, engine } = await this.engineFor(p);
      label = `${rule.schemeCode}`;
      people.push(...engine.personMonths(rows.filter((r) => r.period === p), targets.filter((t) => t.period === p)));
    }
    return { ruleSet: label, people };
  }

  /** 计算并落库某期间的归属明细（覆盖该期间上一次结果，历史结果保留为 superseded）。caliber 默认结算口径。 */
  async compute(period: string, user: AuthUser | null, caliber: Caliber = DEFAULT_CALIBER) {
    if (!PERIOD_RE.test(period ?? '')) throw new BadRequestException('期间格式应为 YYYY-MM');
    if (await this.config.isLocked(period)) throw new BadRequestException(`${period} 已锁定，不能重算业绩归属`);
    const { rule, engine } = await this.engineFor(period);
    const grossCol = await this.metricsService.measureColumn('GROSS');
    const rows = await this.sales.rowDetails(period, grossCol, caliber);
    if (!rows.length) throw new BadRequestException(`${period} 没有${caliberLabel(caliber)}销售明细`);
    const lines: unknown[][] = [];
    for (const r of rows) {
      const { stage, month } = engine.stageOf(r.parentAsin, period);
      for (const [emp, roles] of engine.sharesOn(r.parentAsin, r.dateFrom)) {
        for (const [role, share] of roles) {
          lines.push([period, r.id, r.parentAsin, r.parentName, r.msku, r.dateRaw, stage, month, emp, role, share, r.gross, round2(r.gross * share)]);
        }
      }
    }
    return this.db.tx(async (c) => {
      await c.query(`UPDATE l3_attribution.runs SET status = 'superseded' WHERE period = $1 AND status = 'current'`, [period]);
      const stats = { salesRows: rows.length, lines: lines.length, grossTotal: round2(rows.reduce((s, r) => s + r.gross, 0)) };
      const { rows: run } = await c.query<{ id: string }>(
        `INSERT INTO l3_attribution.runs(period, scheme_code, version_id, version_no, stats, computed_by, caliber) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [period, rule.schemeCode, rule.versionId, rule.versionNo, JSON.stringify(stats), user?.id ?? null, caliber],
      );
      const runId = Number(run[0].id);
      const cols = 14;
      for (let i = 0; i < lines.length; i += 1000) {
        const part = lines.slice(i, i + 1000);
        const params: unknown[] = [];
        const tuples = part.map((l) => {
          params.push(runId, ...l);
          const base = params.length - cols;
          return `(${Array.from({ length: cols }, (_, k) => `$${base + k + 1}`).join(',')})`;
        });
        await c.query(
          `INSERT INTO l3_attribution.lines(run_id, period, sales_row_id, parent_asin, parent_name, msku, date_range, stage, month_no, employee_id, role, share, row_gross, attr_gross)
           VALUES ${tuples.join(',')}`,
          params,
        );
      }
      await this.audit.record({
        action: 'attribution.computed',
        actorId: user?.id,
        actorName: user?.username ?? 'system',
        objectType: 'attribution_run',
        objectId: String(runId),
        detail: { period, caliber, rule: `${rule.schemeCode} v${rule.versionNo}`, ...stats },
      });
      return { runId, period, caliber, rule: { scheme: rule.schemeCode, versionNo: rule.versionNo }, ...stats };
    });
  }

  async runs(period?: string) {
    return this.db.query(
      `SELECT r.id::int, r.period, r.scheme_code AS "schemeCode", r.version_no AS "versionNo", r.status, r.caliber, r.stats, r.computed_at AS "computedAt",
              u.display_name AS "computedBy"
         FROM l3_attribution.runs r LEFT JOIN platform_identity.users u ON u.id = r.computed_by
        WHERE ($1::text IS NULL OR r.period = $1) ORDER BY r.period DESC, r.id DESC`,
      [period ?? null],
    );
  }

  /** 当前结果的归属明细（与 11 号预期结果同结构）；按数据范围过滤。 */
  async lines(user: AuthUser, period: string, filter: { empNo?: string; parentAsin?: string } = {}) {
    const [run] = await this.db.query<{ id: number; caliber: string }>(`SELECT id::int, caliber FROM l3_attribution.runs WHERE period = $1 AND status = 'current'`, [period]);
    if (!run) throw new NotFoundException(`${period} 尚未计算业绩归属`);
    const scope = await this.mdm.scopeFor(user, 'platform.metrics.view_all');
    let visible: string[] | null = null;
    if (!scope.all) {
      const set = await this.org.employeeIdsInUnits(scope.units);
      if (scope.employeeId) set.add(scope.employeeId);
      visible = [...set];
    }
    const rows = await this.db.query<{ employeeId: string } & Record<string, unknown>>(
      `SELECT l.period, l.parent_asin AS "parentAsin", l.parent_name AS "parentName", l.msku, l.date_range AS "dateRange", l.stage,
              l.month_no AS "monthNo", l.employee_id AS "employeeId", e.emp_no AS "empNo", e.name, l.role, l.share::float8 AS share,
              l.row_gross::float8 AS "rowGross", l.attr_gross::float8 AS "attrGross", l.sales_row_id::int AS "salesRowId"
         FROM l3_attribution.lines l JOIN platform_org.employees e ON e.id = l.employee_id
        WHERE l.run_id = $1 AND ($2::uuid[] IS NULL OR l.employee_id = ANY($2)) AND ($3::text IS NULL OR e.emp_no = $3) AND ($4::text IS NULL OR l.parent_asin = $4)
        ORDER BY l.id`,
      [run.id, visible, filter.empNo ?? null, filter.parentAsin ?? null],
    );
    return { runId: run.id, caliber: run.caliber, rows: rows.map(({ employeeId: _e, ...r }) => r) };
  }

  /** 个人 × 角色归属毛利汇总（当前结果）。 */
  async summary(user: AuthUser, period: string) {
    const { rows } = await this.lines(user, period);
    const map = new Map<string, { empNo: string; name: string; byRole: Record<string, number>; total: number }>();
    for (const r of rows as { empNo: string; name: string; role: string; attrGross: number }[]) {
      const m = map.get(r.empNo) ?? { empNo: r.empNo, name: r.name, byRole: {}, total: 0 };
      m.byRole[r.role] = round2((m.byRole[r.role] ?? 0) + r.attrGross);
      m.total = round2(m.total + r.attrGross);
      map.set(r.empNo, m);
    }
    return [...map.values()].sort((a, b) => a.empNo.localeCompare(b.empNo));
  }

  /** 模拟预演：同一期间按“现行规则”与“拟发布规则”分别计算个人归属毛利，列出差额。 */
  private async simulate(params: AttributionParams, period: string): Promise<SimulationResult> {
    const current = await this.ruleFor(period).catch(() => null);
    const grossCol = await this.metricsService.measureColumn('GROSS');
    const rows = (await this.sales.rowDetails(period, grossCol)).map((r) => ({ parentAsin: r.parentAsin, period, dateFrom: r.dateFrom, sales: r.sales, gross: r.gross }));
    if (!rows.length) throw new BadRequestException(`${period} 没有销售明细，无法预演`);
    const proposed = (await this.build(params)).personMonths(rows, []);
    const base = current ? (await this.build(current.params)).personMonths(rows, []) : [];
    const total = (p: PersonMonth) => Object.values(p.attrGross).reduce((s, v) => s + v, 0);
    const ids = [...new Set([...proposed, ...base].map((p) => p.employeeId))];
    const names = await this.org.employeeNames(ids);
    const out = ids.map((id) => {
      const cur = total(base.find((p) => p.employeeId === id) ?? ({ attrGross: {} } as PersonMonth));
      const pro = total(proposed.find((p) => p.employeeId === id) ?? ({ attrGross: {} } as PersonMonth));
      const n = names.get(id);
      return { key: n?.empNo ?? id, label: n?.name ?? id, current: round2(cur), proposed: round2(pro), diff: round2(pro - cur) };
    });
    out.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff) || a.key.localeCompare(b.key));
    const sum = (k: 'current' | 'proposed') => round2(out.reduce((s, r) => s + r[k], 0));
    return {
      period,
      baseline: { versionId: current?.versionId ?? null, label: current ? `${current.schemeCode} v${current.versionNo}` : '无现行版本' },
      summary: [
        { label: '归属毛利合计', current: sum('current'), proposed: sum('proposed') },
        { label: '涉及人数', current: base.length, proposed: proposed.length },
      ],
      rows: out,
      notes: ['差额 = 拟发布规则 − 现行规则；按差额绝对值降序'],
    };
  }
}
