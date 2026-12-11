import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../platform/audit/audit.service';
import { ConfigRegistry, SimulationResult } from '../../platform/config/config.registry';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { round2 } from '../../platform/ingest/normalize';
import { AuthUser, hasPermission } from '../../platform/identity/permissions';
import { MdmService } from '../../platform/mdm/mdm.service';
import { Caliber, caliberLabel, DEFAULT_CALIBER } from '../../platform/metrics/caliber';
import { MetricsRegistry } from '../../platform/metrics/metrics.registry';
import { MetricsService } from '../../platform/metrics/metrics.service';
import { OrgService } from '../../platform/org/org.service';
import { SalesService } from '../../l2/sales/sales.service';
import { AttributionService } from '../attribution/attribution.service';
import { KpiInputRegistry } from '../performance/kpi-input.registry';
import { PerformanceService } from '../performance/performance.service';
import { StrategyService } from '../strategy/strategy.service';
import { computeIncentives, IncomeInput, IncOutput, IncParentMonth, IncPersonMonth, IncScheme, IncSettings, TEMPLATES } from './engine';
import { COMMISSION_SCHEME, INCENTIVE_SETTINGS, validateScheme, validateSettings } from './incentive.config';
import { eventsImporter, metricInputsImporter } from './inputs.importer';

const PERIOD_RE = /^\d{4}-\d{2}$/;

function addMonths(ym: string, n: number) {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
function lastDay(ym: string) {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}

interface Settings extends IncSettings {
  basis?: string;
  /** 核算口径（PRD v1.0 §17.3）：settlement 结算口径（默认）/ shipping 发货口径 */
  caliber?: Caliber;
  target_version?: string | null;
  fact_columns?: { longterm_storage?: string };
}

/**
 * L3 提成核算：方案参数来自配置治理（commission_scheme 按期间首日取生效版本；incentive_settings 为通用设置），
 * 业绩事实来自业绩归属引擎与销售事实，考核等级来自 performance，扣减 / 专项指标来自导入中心。
 * 按月顺序核算：负数结转、奖金池结转读取上一期间的核算结果；确认后锁定期间。
 */
@Injectable()
export class IncentiveService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly configTypes: ConfigRegistry,
    private readonly config: ConfigService,
    private readonly attribution: AttributionService,
    private readonly sales: SalesService,
    private readonly metrics: MetricsRegistry,
    private readonly metricsService: MetricsService,
    private readonly performance: PerformanceService,
    private readonly org: OrgService,
    private readonly mdm: MdmService,
    private readonly audit: AuditService,
    private readonly kpiInputs: KpiInputRegistry,
    private readonly strategy: StrategyService,
  ) {}

  onModuleInit() {
    this.ingest.register(eventsImporter);
    this.ingest.register(metricInputsImporter);
    // 08 专项指标同时是考核取数的来源
    this.kpiInputs.register((period) =>
      this.db.query(`SELECT input_type AS type, subject, metrics FROM l3_incentive.metric_inputs WHERE active AND period = $1 ORDER BY id`, [period]),
    );
    this.configTypes.register({
      code: COMMISSION_SCHEME,
      name: '提成方案',
      module: 'l3_incentive',
      description: `按模板计算的提成 / 奖金方案；适用对象为岗位“提成方案编码”指向本方案的员工。模板：${Object.entries(TEMPLATES)
        .map(([k, v]) => `${k} ${v}`)
        .join('；')}`,
      lockByPeriod: true,
      validate: async (params) => validateScheme(params as Record<string, unknown>),
      simulate: (params, ctx) => this.simulate(ctx.period, { schemeCode: ctx.schemeCode, params: params as Record<string, unknown> }),
    });
    this.configTypes.register({
      code: INCENTIVE_SETTINGS,
      name: '提成通用设置',
      module: 'l3_incentive',
      description: '绩效等级系数、核算口径、目标版本（null 取最近导入的版本）、事实列映射；同一时点只应有一个方案生效',
      lockByPeriod: true,
      validate: async (params) => validateSettings(params as Record<string, unknown>),
      simulate: (params, ctx) => this.simulate(ctx.period, { settings: params as Settings }),
    });
  }

  // ───────── 输入装配 ─────────
  private async settingsFor(period: string) {
    const all = await this.config.resolveAll<Settings>(INCENTIVE_SETTINGS, `${period}-01`);
    if (all.length !== 1) throw new BadRequestException(`${period} 应恰好有 1 个生效的提成通用设置（当前 ${all.length} 个）`);
    return all[0];
  }

  private async schemesFor(period: string) {
    const all = await this.config.resolveAll<Record<string, unknown>>(COMMISSION_SCHEME, `${period}-01`);
    if (!all.length) throw new BadRequestException(`${period} 没有生效的提成方案`);
    return all;
  }

  /** 上一期间的核算结果（取结转状态）；上期有销售却未核算时拒绝，保证按月顺序。 */
  private async carryFor(period: string, monthsWithData: string[]) {
    const prev = addMonths(period, -1);
    const [run] = await this.db.query<{ id: number; carryOut: Record<string, unknown> }>(
      `SELECT id::int, carry_out AS "carryOut" FROM l3_incentive.runs WHERE period = $1 AND status <> 'superseded'`,
      [prev],
    );
    if (run) return { prevRunId: run.id, carryIn: run.carryOut };
    if (monthsWithData.includes(prev)) throw new BadRequestException(`请先核算 ${prev}：负数结转与奖金池结转需按月顺序计算`);
    return { prevRunId: null, carryIn: {} };
  }

  private async assemble(period: string, override?: { schemeCode?: string; params?: Record<string, unknown>; settings?: Settings }) {
    if (!PERIOD_RE.test(period ?? '')) throw new BadRequestException('期间格式应为 YYYY-MM');
    const { facts, targets } = this.metrics;
    if (!facts || !targets) throw new BadRequestException('指标数据源未就绪');
    const settingsRow = await this.settingsFor(period);
    const settings: Settings = override?.settings ?? settingsRow.params;
    const caliber: Caliber = settings.caliber ?? DEFAULT_CALIBER;
    const monthsWithData = (await facts.periods(caliber)).sort();
    if (!monthsWithData.includes(period)) throw new BadRequestException(`${period} 没有${caliberLabel(caliber)}销售明细`);
    const schemeRows = await this.schemesFor(period);
    const schemes: IncScheme[] = schemeRows.map((s) => ({
      code: s.schemeCode,
      name: s.schemeName,
      versionNo: s.versionNo,
      params: s.schemeCode === override?.schemeCode && override.params ? override.params : s.params,
    }));
    if (override?.schemeCode && override.params && !schemes.some((s) => s.code === override.schemeCode)) {
      const [meta] = await this.db.query<{ name: string }>(`SELECT name FROM platform_config.schemes WHERE type = $1 AND code = $2`, [COMMISSION_SCHEME, override.schemeCode]);
      schemes.push({ code: override.schemeCode, name: meta?.name ?? override.schemeCode, versionNo: 0, params: override.params });
    }

    const cal = await this.metricsService.factCaliber();
    const ltCol = settings.fact_columns?.longterm_storage ?? '长期仓储';
    const maxWindow = Math.max(1, ...schemes.map((s) => Number(s.params.payback_rate_window_months ?? s.params.roi_window_months ?? 1)));
    const windowAll: string[] = [];
    for (let i = maxWindow - 1; i >= 0; i--) {
      const m = addMonths(period, -i);
      if (monthsWithData.includes(m)) windowAll.push(m);
    }
    const measures = [...new Set([...cal.measures, ltCol])];
    const pm = new Map<string, IncParentMonth>();
    for (const f of await facts.parentMonth(windowAll, measures, caliber)) {
      const v = f.values;
      pm.set(`${f.parentAsin}|${f.period}`, {
        sales: v[cal.sales],
        gross: v[cal.gross],
        payback: v[cal.paybackGross] - cal.addBack.reduce((t, c) => t + v[c], 0),
        invest: -cal.investCols.reduce((t, c) => t + v[c], 0),
        ad: v[cal.ad],
        refund: v[cal.refund],
        longterm: v[ltCol],
      });
    }

    // 业绩归属（窗口内各月，按各月生效规则）；目标只取当期
    const versions = await targets.versions();
    const targetVersion = settings.target_version ?? versions[0] ?? null;
    const tg = targetVersion ? (await targets.parentMonth([period], targetVersion)).filter((t) => t.parentAsin) : [];
    const people = new Map<string, IncPersonMonth>();
    let engine: Awaited<ReturnType<AttributionService['engineFor']>>['engine'] | null = null;
    let rows: { parentAsin: string; dateFrom: string; gross: number; sales: number }[] = [];
    for (const m of windowAll) {
      const { engine: eng } = await this.attribution.engineFor(m);
      const det = await this.sales.rowDetails(m, cal.gross, caliber);
      const r = det.map((x) => ({ parentAsin: x.parentAsin, period: m, dateFrom: x.dateFrom, sales: x.sales, gross: x.gross }));
      for (const p of eng.personMonths(r, m === period ? tg : [])) people.set(`${p.employeeId}|${m}`, p);
      if (m === period) {
        engine = eng;
        rows = r;
      }
    }
    const opsCache = new Map<string, Map<string, number>>();

    const roster = await this.org.incentiveRoster(`${period}-01`, lastDay(period));
    const grades = await this.performance.grades(period);
    const roleMap = await this.strategy.roleMap(period);
    const parents = (await this.mdm.parentList()).map((x) => ({ ...x, role: roleMap.get(x.asin) ?? null }));
    const unitParent = await this.org.unitParents();
    const events = await this.db.query<{ type: string; key: string; parentAsin: string; empRef: string; value: number | null; note: string }>(
      `SELECT event_type AS type, event_key AS key, parent_asin AS "parentAsin", emp_ref AS "empRef", value::float8 AS value, note
         FROM l3_incentive.events WHERE active AND period = $1 ORDER BY id`,
      [period],
    );
    const metricInputs = await this.db.query<{ type: string; subject: string; metrics: Record<string, number> }>(
      `SELECT input_type AS type, subject, metrics FROM l3_incentive.metric_inputs WHERE active AND period = $1 ORDER BY id`,
      [period],
    );
    const { prevRunId, carryIn } = await this.carryFor(period, monthsWithData);

    const input: IncomeInput = {
      period,
      monthsWithData,
      employees: roster.map((e) => ({ ...e, salary: e.salary == null ? null : Number(e.salary) })),
      grades,
      settings,
      parents,
      pm,
      people,
      rows,
      sharesOn: (a, d) => engine!.sharesOn(a, d),
      opsFraction: (a) => {
        let v = opsCache.get(a);
        if (!v) opsCache.set(a, (v = engine!.opsFraction(a, period)));
        return v;
      },
      underUnit: (unit, ancestor) => {
        for (let u: string | null | undefined = unit; u; u = unitParent.get(u)) if (u === ancestor) return true;
        return false;
      },
      events,
      metrics: metricInputs,
      carryIn,
    };
    return {
      input,
      schemes,
      versions: schemeRows.map((s) => ({ type: COMMISSION_SCHEME, code: s.schemeCode, versionId: s.versionId, versionNo: s.versionNo })).concat([
        { type: INCENTIVE_SETTINGS, code: settingsRow.schemeCode, versionId: settingsRow.versionId, versionNo: settingsRow.versionNo },
      ]),
      targetVersion,
      prevRunId,
      caliber,
    };
  }

  private run(input: IncomeInput, schemes: IncScheme[]): IncOutput {
    try {
      return computeIncentives(input, schemes);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
  }

  // ───────── 核算 / 确认 ─────────
  async compute(period: string, user: AuthUser | null) {
    if (!PERIOD_RE.test(period ?? '')) throw new BadRequestException('期间格式应为 YYYY-MM');
    if (await this.config.isLocked(period)) throw new BadRequestException(`${period} 已锁定（核算已确认），不能重算`);
    const { input, schemes, versions, targetVersion, prevRunId, caliber } = await this.assemble(period);
    // 月度流程：归属明细先落库（明细下钻与核对用），未计算或口径不同时按提成口径重算
    const attrRuns = (await this.attribution.runs(period)) as { status: string; caliber: string }[];
    if (!attrRuns.some((r) => r.status === 'current' && r.caliber === caliber)) await this.attribution.compute(period, user, caliber);
    const out = this.run(input, schemes);
    const later = await this.db.query<{ period: string }>(`SELECT period FROM l3_incentive.runs WHERE period > $1 AND status <> 'superseded' ORDER BY period`, [period]);
    const warnings = [...new Set(out.warnings)];
    if (later.length) warnings.push(`之后的期间 ${later.map((r) => r.period).join('、')} 已有核算结果，结转可能变化，请按顺序重算`);
    // 口径切换（PRD v1.0 §17.3.4）：月度汇总数据无法逐单去重，切换月的跨期差额需财务核对后以调整项处理
    if (prevRunId) {
      const [pr] = await this.db.query<{ caliber: string | null }>(`SELECT stats->>'caliber' AS caliber FROM l3_incentive.runs WHERE id = $1`, [prevRunId]);
      const prevCal = (pr?.caliber ?? DEFAULT_CALIBER) as Caliber;
      if (prevCal !== caliber)
        warnings.push(
          `核算口径由 ${caliberLabel(prevCal)} 切换为 ${caliberLabel(caliber)}：${prevCal === 'settlement' ? '上期已发货、本期才结算的订单可能漏计' : '上期已按发货计提、本期结算的订单可能重复计提'}。` +
            `月度汇总明细无法逐单去重，请对照口径差异对账表核对后，通过提成申诉调整处理（逐单计提台账待订单级数据接入）`,
        );
    }
    const total = (k: 'final' | 'current' | 'deferred') => round2(out.results.reduce((t, r) => t + round2(r[k]), 0));
    const stats = {
      results: out.results.length,
      people: new Set(out.results.map((r) => r.employeeId)).size,
      final: total('final'),
      current: total('current'),
      deferred: total('deferred'),
      targetVersion,
      prevRunId,
      caliber,
      buContrib: Object.fromEntries(Object.entries(out.shared.buContrib).map(([k, v]) => [k, round2(v)])),
      deptContrib: out.shared.deptContrib == null ? null : round2(out.shared.deptContrib),
    };
    return this.db.tx(async (c) => {
      await c.query(`UPDATE l3_incentive.runs SET status = 'superseded' WHERE period = $1 AND status = 'computed'`, [period]);
      const { rows: run } = await c.query<{ id: string }>(
        `INSERT INTO l3_incentive.runs(period, versions, carry_in, carry_out, stats, warnings, computed_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [period, JSON.stringify(versions), JSON.stringify(input.carryIn), JSON.stringify(out.carryOut), JSON.stringify(stats), JSON.stringify(warnings), user?.id ?? null],
      );
      const runId = Number(run[0].id);
      for (const [i, r] of out.results.entries()) {
        await c.query(
          `INSERT INTO l3_incentive.results(run_id, period, seq, employee_id, emp_no, emp_name, position_name, unit_code, scheme_code, scheme_label, version_no,
                  base, gate, calc, coefs, deduct, cap, pool_out, pool_in, final, current_pay, deferred, release_at, note, trace)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
          [
            runId, period, i + 1, r.employeeId, r.empNo, r.name, r.positionName, r.unitCode, r.schemeCode, r.schemeLabel, r.versionNo,
            round2(r.base), r.gate, round2(r.calc), r.coefs, round2(r.deduct), r.cap == null ? null : round2(r.cap), round2(r.poolOut), round2(r.poolIn),
            round2(r.final), round2(r.current), round2(r.deferred), r.releaseAt, r.note, JSON.stringify(r.trace),
          ],
        );
      }
      await this.audit.record({
        action: 'incentive.computed',
        actorId: user?.id,
        actorName: user?.username ?? 'system',
        objectType: 'incentive_run',
        objectId: String(runId),
        detail: { period, ...stats },
      });
      return { runId, period, status: 'computed', stats, warnings };
    });
  }

  async confirm(runId: number, user: AuthUser) {
    const [run] = await this.db.query<{ id: number; period: string; status: string; computedBy: string | null }>(
      `SELECT id::int, period, status, computed_by AS "computedBy" FROM l3_incentive.runs WHERE id = $1`,
      [runId],
    );
    if (!run) throw new NotFoundException('核算批次不存在');
    if (run.status !== 'computed') throw new BadRequestException(`该批次状态为 ${run.status}，不能确认`);
    if (run.computedBy && run.computedBy === user.id) throw new ForbiddenException('核算人与确认人不能为同一人');
    const [open] = await this.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM l3_incentive.appeals WHERE period = $1 AND status = 'open'`, [run.period]);
    if (open.n) throw new BadRequestException(`还有 ${open.n} 条提成申诉未处理`);
    const prev = addMonths(run.period, -1);
    const [p] = await this.db.query<{ status: string }>(`SELECT status FROM l3_incentive.runs WHERE period = $1 AND status <> 'superseded'`, [prev]);
    if (p && p.status !== 'confirmed') throw new BadRequestException(`请先确认 ${prev} 的核算结果`);
    await this.db.query(`UPDATE l3_incentive.runs SET status = 'confirmed', confirmed_by = $2, confirmed_at = now() WHERE id = $1`, [runId, user.id]);
    await this.config.lock(run.period, '提成核算已确认', `incentive_run:${runId}`, user);
    await this.audit.record({ action: 'incentive.confirmed', actorId: user.id, actorName: user.username, objectType: 'incentive_run', objectId: String(runId), detail: { period: run.period } });
    return { runId, period: run.period, status: 'confirmed', locked: true };
  }

  async runs(period?: string) {
    return this.db.query(
      `SELECT r.id::int, r.period, r.status, r.versions, r.stats, r.warnings, r.computed_at AS "computedAt", r.confirmed_at AS "confirmedAt",
              cu.display_name AS "computedBy", fu.display_name AS "confirmedBy"
         FROM l3_incentive.runs r
         LEFT JOIN platform_identity.users cu ON cu.id = r.computed_by
         LEFT JOIN platform_identity.users fu ON fu.id = r.confirmed_by
        WHERE ($1::text IS NULL OR r.period = $1) ORDER BY r.period DESC, r.id DESC`,
      [period ?? null],
    );
  }

  /** 当期有效核算结果（与 10 号预期结果同结构）；无 view_all 权限时只看本人及所管部门。 */
  async results(user: AuthUser, period: string, filter: { empNo?: string; scheme?: string } = {}) {
    const [run] = await this.db.query<{ id: number; status: string }>(`SELECT id::int, status FROM l3_incentive.runs WHERE period = $1 AND status <> 'superseded'`, [period]);
    if (!run) throw new NotFoundException(`${period} 尚未核算提成`);
    let visible: string[] | null = null;
    if (!hasPermission(user.permissions, 'l3.incentive.view_all')) {
      const scope = await this.mdm.scopeFor(user, 'l3.incentive.view_all');
      const set = scope.all ? null : await this.org.employeeIdsInUnits(scope.units);
      if (set && scope.employeeId) set.add(scope.employeeId);
      visible = set ? [...set] : null;
    }
    const rows = await this.db.query(
      `SELECT id::int, period, emp_no AS "empNo", emp_name AS name, position_name AS position, unit_code AS "unitCode", scheme_code AS "schemeCode", scheme_label AS scheme,
              version_no AS "versionNo", base::float8, gate, calc::float8, coefs, deduct::float8, cap::float8, pool_out::float8 AS "poolOut", pool_in::float8 AS "poolIn",
              final::float8, current_pay::float8 AS current, deferred::float8, release_at AS "releaseAt", note, trace
         FROM l3_incentive.results
        WHERE run_id = $1 AND ($2::uuid[] IS NULL OR employee_id = ANY($2)) AND ($3::text IS NULL OR emp_no = $3) AND ($4::text IS NULL OR scheme_code = $4)
        ORDER BY seq`,
      [run.id, visible, filter.empNo ?? null, filter.scheme ?? null],
    );
    return { runId: run.id, status: run.status, rows };
  }

  // ───────── 模拟预演 ─────────
  private async simulate(period: string, override: { schemeCode?: string; params?: Record<string, unknown>; settings?: Settings }): Promise<SimulationResult> {
    const base = await this.assemble(period);
    const proposed = await this.assemble(period, override);
    const cur = this.run(base.input, base.schemes);
    const pro = this.run(proposed.input, proposed.schemes);
    const per = (o: IncOutput) => {
      const m = new Map<string, { name: string; final: number }>();
      for (const r of o.results) {
        const x = m.get(r.empNo) ?? { name: r.name, final: 0 };
        x.final += r.final;
        m.set(r.empNo, x);
      }
      return m;
    };
    const a = per(cur);
    const b = per(pro);
    const keys = [...new Set([...a.keys(), ...b.keys()])].sort();
    const rows = keys.map((k) => {
      const c = round2(a.get(k)?.final ?? 0);
      const p = round2(b.get(k)?.final ?? 0);
      return { key: k, label: a.get(k)?.name ?? b.get(k)?.name ?? k, current: c, proposed: p, diff: round2(p - c) };
    });
    rows.sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff) || x.key.localeCompare(y.key));
    const sum = (o: IncOutput, k: 'final' | 'current') => round2(o.results.reduce((t, r) => t + r[k], 0));
    const label = override.schemeCode
      ? (() => {
          const v = base.versions.find((x) => x.type === COMMISSION_SCHEME && x.code === override.schemeCode);
          return v ? `${v.code} v${v.versionNo}` : '无现行版本';
        })()
      : (() => {
          const v = base.versions.find((x) => x.type === INCENTIVE_SETTINGS)!;
          return `${v.code} v${v.versionNo}`;
        })();
    return {
      period,
      baseline: { versionId: null, label },
      summary: [
        { label: '应发合计（全部方案）', current: sum(cur, 'final'), proposed: sum(pro, 'final') },
        { label: '当期发放（全部方案）', current: sum(cur, 'current'), proposed: sum(pro, 'current') },
        { label: '涉及人数', current: new Set(cur.results.map((r) => r.empNo)).size, proposed: new Set(pro.results.map((r) => r.empNo)).size },
      ],
      rows,
      notes: [
        '逐人对比全部方案的应发合计（方案之间有依赖，如事业部贡献利润 → 支持岗奖金池）；差额 = 拟发布 − 现行',
        '结转取上一期间已有核算结果；预演不落库',
        ...[...new Set(pro.warnings)],
      ],
    };
  }
}
