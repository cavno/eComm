import { PoolClient } from 'pg';
import { Caliber, caliberLabel, DEFAULT_CALIBER } from '../../platform/metrics/caliber';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../platform/audit/audit.service';
import { ConfigRegistry, SimulationResult } from '../../platform/config/config.registry';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser, hasPermission } from '../../platform/identity/permissions';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { MdmService } from '../../platform/mdm/mdm.service';
import { MetricsService } from '../../platform/metrics/metrics.service';
import { OrgService } from '../../platform/org/org.service';
import { APPRAISAL_SCHEME, MetricDefLite, validateAppraisal } from './appraisal.config';
import { AppraisalParams, ItemInput, ItemSpec, scoreAppraisal } from './appraisal.engine';
import { gradesImporter } from './grades.importer';
import { KpiInputRegistry } from './kpi-input.registry';

const PERIOD_RE = /^\d{4}-\d{2}$/;
const SYSTEM: AuthUser = { id: '00000000-0000-0000-0000-000000000000', username: 'system', displayName: '系统', roles: [], permissions: ['*'] };
const lastDay = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};

/** 指标编码 → 指标看板行字段（本人 / 组织单元） */
const PERSON_FIELD: Record<string, string> = {
  SALES: 'salesActual', GROSS: 'opsGross', GROSS_MARGIN: 'grossMargin', PAYBACK_RATE: 'paybackRate', ROI: 'roi',
  ROI_R3: 'roiR3', PAYBACK_RATE_R3: 'paybackRateR3', SALES_ACH: 'salesAch', GROSS_ACH: 'grossAch',
};
const UNIT_FIELD: Record<string, string> = {
  SALES: 'sales', GROSS: 'gross', PAYBACK: 'payback', INVEST: 'invest', GROSS_MARGIN: 'grossMargin', PAYBACK_RATE: 'paybackRate', ROI: 'roi',
  ROI_R3: 'roiR3', PAYBACK_RATE_R3: 'paybackRateR3', SALES_ACH: 'salesAch', GROSS_ACH: 'grossAch', TACOS: 'tacos', REFUND_RATE: 'refundRate',
};

type Roster = Awaited<ReturnType<OrgService['incentiveRoster']>>[number];
interface Collected {
  actual: number | null;
  ref: number | null;
  auto: boolean;
  note: string;
}

/**
 * L3 绩效：考核方案（配置治理 appraisal_scheme，按期间首日取生效版本）、考核单流程与结果。
 * 归档后的等级优先于导入的考核结果，供提成引擎引用。
 */
@Injectable()
export class PerformanceService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly configTypes: ConfigRegistry,
    private readonly config: ConfigService,
    private readonly metrics: MetricsService,
    private readonly org: OrgService,
    private readonly mdm: MdmService,
    private readonly audit: AuditService,
    private readonly kpiInputs: KpiInputRegistry,
  ) {}

  onModuleInit() {
    this.ingest.register(gradesImporter);
    this.configTypes.register({
      code: APPRAISAL_SCHEME,
      name: '考核方案',
      module: 'l3_performance',
      description: '按岗位的 KPI 模板：指标引用指标中心或专项指标输入，评分规则（越大越好 / 越小越好 / 区间 / 门槛 / 阶梯 / 定性）、权重、护栏、等级区间；须写明方案鼓励什么、可能诱发什么扭曲',
      lockByPeriod: true,
      validate: async (params) => {
        const defs = (await this.metrics.defs()) as unknown as MetricDefLite[];
        const positions = ((await this.org.positions()) as { code: string }[]).map((p) => p.code);
        return validateAppraisal(params as Record<string, unknown>, defs, positions);
      },
      simulate: (params, ctx) => this.simulate(params as AppraisalParams, ctx.period, ctx.schemeCode),
    });
  }

  // ───────── 等级（供提成引擎） ─────────
  /** 某期间的绩效等级：导入的考核结果，被已归档考核单的最终等级覆盖。 */
  async grades(period: string): Promise<Map<string, string>> {
    const imported = await this.db.query<{ empNo: string; grade: string }>(
      `SELECT emp_no AS "empNo", grade FROM l3_performance.grades WHERE active AND period = $1`,
      [period],
    );
    const archived = await this.db.query<{ empNo: string; grade: string }>(
      `SELECT emp_no AS "empNo", final_grade AS grade FROM l3_performance.appraisals WHERE period = $1 AND status = 'archived' AND final_grade IS NOT NULL`,
      [period],
    );
    return new Map([...imported, ...archived].map((r) => [r.empNo, r.grade]));
  }

  // ───────── 取数 ─────────
  private async schemesFor(period: string) {
    const all = await this.config.resolveAll<AppraisalParams>(APPRAISAL_SCHEME, `${period}-01`);
    const byPosition = new Map<string, (typeof all)[number]>();
    const conflicts: string[] = [];
    for (const s of all) {
      for (const pos of s.params.positions ?? []) {
        if (byPosition.has(pos)) conflicts.push(`${pos}：${byPosition.get(pos)!.schemeCode} 与 ${s.schemeCode}`);
        else byPosition.set(pos, s);
      }
    }
    return { byPosition, conflicts };
  }

  /** 自动取数：指标中心（本人负责范围 / 所在组织单元）与专项指标输入。手工与定性项留空。 */
  private async collect(period: string, people: Roster[], specsOf: (e: Roster) => ItemSpec[], caliberOf: (e: Roster) => Caliber = () => DEFAULT_CALIBER) {
    type Board = { people: Record<string, unknown>[]; units: Record<string, unknown>[]; warnings: string[] };
    const boards = new Map<Caliber, { personRow: Map<string, Record<string, unknown>>; unitRow: Map<string, Record<string, unknown>>; warnings: string[] }>();
    const boardFor = async (c: Caliber) => {
      let b = boards.get(c);
      if (!b) {
        const raw = (await this.metrics.board(SYSTEM, period, undefined, c)) as unknown as Board;
        b = { personRow: new Map(raw.people.map((r) => [String(r.empNo), r])), unitRow: new Map(raw.units.map((r) => [String(r.unitCode), r])), warnings: raw.warnings };
        boards.set(c, b);
      }
      return b;
    };
    await boardFor(DEFAULT_CALIBER);
    const inputs = await this.kpiInputs.inputs(period);
    const out = new Map<string, Map<string, Collected>>();
    for (const e of people) {
      const caliber = caliberOf(e);
      const { personRow, unitRow } = await boardFor(caliber);
      const tag = caliber === DEFAULT_CALIBER ? '' : `·${caliberLabel(caliber)}`;
      const m = new Map<string, Collected>();
      for (const it of specsOf(e)) {
        let c: Collected = { actual: null, ref: null, auto: false, note: '' };
        if (it.source === 'metric' && it.metric) {
          const row = it.grain === 'unit' ? unitRow.get(e.unitCode) : personRow.get(e.empNo);
          const field = (it.grain === 'unit' ? UNIT_FIELD : PERSON_FIELD)[it.metric];
          const v = row && field ? row[field] : null;
          c = typeof v === 'number' ? { actual: v, ref: null, auto: true, note: `指标中心 ${it.metric}（${it.grain === 'unit' ? e.unitCode : '本人负责范围'}${tag}）` } : {
            actual: null, ref: null, auto: false,
            note: !field ? `指标 ${it.metric} 暂不支持 ${it.grain === 'unit' ? '组织' : '个人'}粒度取数，请手工录入` : row ? `${it.metric} 无数值（缺目标或分母为 0），请手工录入` : `${it.grain === 'unit' ? `${e.unitCode} 当期无经营数据` : '本人当期无负责范围'}，请手工录入`,
          };
        } else if (it.source === 'input' && it.input) {
          const row = inputs.find((x) => x.type === it.input!.type && (x.subject === e.empNo || x.subject === e.name));
          const v = row?.metrics[it.input.key];
          const ref = it.input.target_key ? row?.metrics[it.input.target_key] : undefined;
          c = v != null ? { actual: v, ref: ref ?? null, auto: true, note: `专项指标「${it.input.type}」` } : { actual: null, ref: null, auto: false, note: `未导入专项指标「${it.input.type} / ${it.input.key}」，请手工录入` };
        }
        m.set(it.code, c);
      }
      out.set(e.id, m);
    }
    return { values: out, warnings: [...new Set([...boards.values()].flatMap((b) => b.warnings))] };
  }

  // ───────── 考核单 ─────────
  async generate(period: string, user: AuthUser) {
    if (!PERIOD_RE.test(period ?? '')) throw new BadRequestException('期间格式应为 YYYY-MM');
    const { byPosition, conflicts } = await this.schemesFor(period);
    if (!byPosition.size) throw new BadRequestException(`${period} 没有生效的考核方案`);
    const roster = (await this.org.incentiveRoster(`${period}-01`, lastDay(period))).filter((e) => byPosition.has(e.positionCode));
    const existing = new Set(
      (await this.db.query<{ employeeId: string }>(`SELECT employee_id AS "employeeId" FROM l3_performance.appraisals WHERE period = $1`, [period])).map((r) => r.employeeId),
    );
    const todo = roster.filter((e) => !existing.has(e.id));
    const { values, warnings } = await this.collect(
      period,
      todo,
      (e) => byPosition.get(e.positionCode)!.params.items,
      (e) => byPosition.get(e.positionCode)!.params.caliber ?? DEFAULT_CALIBER,
    );
    await this.db.tx(async (c) => {
      for (const e of todo) {
        const s = byPosition.get(e.positionCode)!;
        const { rows } = await c.query<{ id: string }>(
          `INSERT INTO l3_performance.appraisals(period, employee_id, emp_no, emp_name, position_code, position_name, unit_code, scheme_code, version_id, version_no, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [period, e.id, e.empNo, e.name, e.positionCode, e.positionName, e.unitCode, s.schemeCode, s.versionId, s.versionNo, user.id],
        );
        for (const [i, it] of s.params.items.entries()) {
          const v = values.get(e.id)!.get(it.code)!;
          const { code, name, source, rule, weight, ...spec } = it;
          await c.query(
            `INSERT INTO l3_performance.appraisal_items(appraisal_id, seq, code, name, source, rule, weight, spec, actual, ref_value, actual_note, auto)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [rows[0].id, i + 1, code, name, source, rule, weight, JSON.stringify(spec), v.actual, v.ref, v.note, v.auto],
          );
        }
        await this.rescore(c, Number(rows[0].id));
      }
    });
    await this.audit.record({ action: 'performance.generated', actorId: user.id, actorName: user.username, objectType: 'period', objectId: period, detail: { created: todo.length, skipped: roster.length - todo.length } });
    return { period, created: todo.length, skipped: roster.length - todo.length, warnings: [...conflicts.map((x) => `岗位同时适用两个考核方案，取前者：${x}`), ...warnings] };
  }

  /** 由考核项重算得分、总分与等级（任何一项未得分时总分为空）。 */
  private async rescore(c: PoolClient, id: number) {
    const { rows: head } = await c.query<{ unitCode: string; versionId: number }>(
      `SELECT unit_code AS "unitCode", version_id::int AS "versionId" FROM l3_performance.appraisals WHERE id = $1`,
      [id],
    );
    const params = await this.versionParams(head[0].versionId);
    const { rows: items } = await c.query<{ code: string; actual: number | null; ref: number | null; score: number | null; source: string }>(
      `SELECT code, actual::float8, ref_value::float8 AS ref, score::float8, source FROM l3_performance.appraisal_items WHERE appraisal_id = $1`,
      [id],
    );
    const inputs = new Map<string, ItemInput>(items.map((i) => [i.code, { actual: i.actual, ref: i.ref, score: i.source === 'qualitative' ? i.score : null }]));
    const res = scoreAppraisal(params, inputs, head[0].unitCode);
    for (const sc of res.items) {
      // 定性项的分数由评分人录入，这里只更新护栏标记与说明
      await c.query(
        `UPDATE l3_performance.appraisal_items SET score = CASE WHEN source = 'qualitative' THEN score ELSE $3 END, guard_failed = $4, detail = $5
          WHERE appraisal_id = $1 AND code = $2`,
        [id, sc.code, sc.score, sc.guardFailed, sc.detail],
      );
    }
    await c.query(`UPDATE l3_performance.appraisals SET total_score = $2, grade = $3 WHERE id = $1`, [id, res.total, res.grade]);
    return res;
  }

  private versionCache = new Map<number, AppraisalParams>();
  private async versionParams(versionId: number): Promise<AppraisalParams> {
    let p = this.versionCache.get(versionId);
    if (!p) {
      const [v] = await this.db.query<{ params: AppraisalParams }>(`SELECT params FROM platform_config.versions WHERE id = $1`, [versionId]);
      if (!v) throw new NotFoundException(`考核方案版本 ${versionId} 不存在`);
      p = v.params;
      this.versionCache.set(versionId, p);
    }
    return p;
  }

  private async visible(user: AuthUser): Promise<{ all: boolean; ids: Set<string>; selfId: string | null }> {
    const scope = await this.mdm.scopeFor(user, 'l3.performance.view_all');
    if (scope.all) return { all: true, ids: new Set(), selfId: scope.employeeId };
    const ids = await this.org.employeeIdsInUnits(scope.units);
    if (scope.employeeId) ids.add(scope.employeeId);
    return { all: false, ids, selfId: scope.employeeId };
  }

  private async load(id: number) {
    const [a] = await this.db.query<Record<string, unknown> & { id: number; employeeId: string; status: string; period: string; versionId: number; unitCode: string; finalGrade: string | null }>(
      `SELECT a.id::int, a.period, a.employee_id AS "employeeId", a.emp_no AS "empNo", a.emp_name AS name, a.position_code AS "positionCode", a.position_name AS "positionName",
              a.unit_code AS "unitCode", a.scheme_code AS "schemeCode", a.version_id::int AS "versionId", a.version_no AS "versionNo", a.status,
              a.self_comment AS "selfComment", a.review_comment AS "reviewComment", ru.display_name AS "reviewedBy", a.total_score::float8 AS "totalScore", a.grade,
              a.calibrated_grade AS "calibratedGrade", a.calibration_note AS "calibrationNote", a.final_grade AS "finalGrade", a.confirm_note AS "confirmNote"
         FROM l3_performance.appraisals a LEFT JOIN platform_identity.users ru ON ru.id = a.reviewed_by WHERE a.id = $1`,
      [id],
    );
    if (!a) throw new NotFoundException('考核单不存在');
    return a;
  }

  private async canReview(user: AuthUser, employeeId: string) {
    const v = await this.visible(user);
    if (v.selfId === employeeId) return false;
    if (hasPermission(user.permissions, 'l3.performance.manage')) return true;
    return hasPermission(user.permissions, 'l3.performance.score') && (v.all || v.ids.has(employeeId));
  }

  async list(user: AuthUser, period: string) {
    const v = await this.visible(user);
    return this.db.query(
      `SELECT a.id::int, a.emp_no AS "empNo", a.emp_name AS name, a.position_name AS "positionName", a.unit_code AS "unitCode", a.scheme_code AS "schemeCode",
              a.version_no AS "versionNo", a.status, a.total_score::float8 AS "totalScore", a.grade, a.calibrated_grade AS "calibratedGrade", a.final_grade AS "finalGrade",
              (SELECT count(*)::int FROM l3_performance.appraisal_items i WHERE i.appraisal_id = a.id AND i.score IS NULL) AS pending,
              EXISTS (SELECT 1 FROM l3_performance.appeals p WHERE p.appraisal_id = a.id AND p.status = 'open') AS "openAppeal"
         FROM l3_performance.appraisals a
        WHERE a.period = $1 AND ($2::boolean OR a.employee_id = ANY($3))
        ORDER BY a.emp_no`,
      [period, v.all, [...v.ids]],
    );
  }

  async detail(user: AuthUser, id: number) {
    const a = await this.load(id);
    const v = await this.visible(user);
    if (!v.all && !v.ids.has(a.employeeId)) throw new ForbiddenException('无权查看该考核单');
    const items = await this.db.query(
      `SELECT code, name, source, rule, weight::float8, spec, actual::float8, ref_value::float8 AS ref, actual_note AS "actualNote", auto, self_score::float8 AS "selfScore",
              score::float8, guard_failed AS "guardFailed", detail FROM l3_performance.appraisal_items WHERE appraisal_id = $1 ORDER BY seq`,
      [id],
    );
    const appeals = await this.db.query(
      `SELECT id::int, reason, status, old_grade AS "oldGrade", new_grade AS "newGrade", resolution, created_at AS "createdAt", resolved_at AS "resolvedAt"
         FROM l3_performance.appeals WHERE appraisal_id = $1 ORDER BY id`,
      [id],
    );
    const params = await this.versionParams(a.versionId);
    const { employeeId: _e, versionId: _v, ...rest } = a;
    return {
      ...rest,
      intent: params.intent ?? null,
      gradeBands: params.grade_bands,
      items,
      appeals,
      isSelf: v.selfId === a.employeeId,
      canReview: await this.canReview(user, a.employeeId),
    };
  }

  async selfAssess(user: AuthUser, id: number, body: { comment?: string; items?: { code: string; selfScore: number | null }[] }) {
    const a = await this.load(id);
    const v = await this.visible(user);
    if (v.selfId !== a.employeeId) throw new ForbiddenException('只能填写本人的自评');
    if (a.status !== 'scoring') throw new BadRequestException('考核单已发布，不能再自评');
    await this.db.tx(async (c) => {
      await c.query(`UPDATE l3_performance.appraisals SET self_comment = $2, self_at = now() WHERE id = $1`, [id, body.comment ?? null]);
      for (const it of body.items ?? []) {
        await c.query(`UPDATE l3_performance.appraisal_items SET self_score = $3 WHERE appraisal_id = $1 AND code = $2`, [id, it.code, it.selfScore]);
      }
    });
    return this.detail(user, id);
  }

  /** 上级评分：录入手工项实际值（自动取数项已冻结，不可改）、定性项打分、评语。 */
  async review(user: AuthUser, id: number, body: { comment?: string; items?: { code: string; actual?: number | null; score?: number | null; note?: string }[] }) {
    const a = await this.load(id);
    if (!(await this.canReview(user, a.employeeId))) throw new ForbiddenException('无权评分（不能评本人，且只能评所辖范围）');
    if (a.status !== 'scoring') throw new BadRequestException('考核单已发布，不能再评分');
    const items = await this.db.query<{ code: string; source: string; auto: boolean }>(`SELECT code, source, auto FROM l3_performance.appraisal_items WHERE appraisal_id = $1`, [id]);
    await this.db.tx(async (c) => {
      for (const it of body.items ?? []) {
        const cur = items.find((x) => x.code === it.code);
        if (!cur) throw new BadRequestException(`考核项 ${it.code} 不存在`);
        if (cur.source === 'qualitative') {
          if (it.score !== undefined) await c.query(`UPDATE l3_performance.appraisal_items SET score = $3, entered_by = $4, actual_note = coalesce($5, actual_note) WHERE appraisal_id = $1 AND code = $2`, [id, it.code, it.score, user.id, it.note ?? null]);
        } else if (it.actual !== undefined) {
          if (cur.auto) throw new BadRequestException(`考核项 ${it.code} 为自动取数（已冻结快照），不能手工修改`);
          await c.query(`UPDATE l3_performance.appraisal_items SET actual = $3, entered_by = $4, actual_note = $5 WHERE appraisal_id = $1 AND code = $2`, [id, it.code, it.actual, user.id, it.note ?? '评分人录入']);
        }
      }
      await c.query(`UPDATE l3_performance.appraisals SET review_comment = coalesce($2, review_comment), reviewed_by = $3, reviewed_at = now() WHERE id = $1`, [id, body.comment ?? null, user.id]);
      await this.rescore(c, id);
    });
    return this.detail(user, id);
  }

  async calibrate(user: AuthUser, id: number, body: { grade: string | null; note?: string }) {
    const a = await this.load(id);
    if (a.status !== 'scoring') throw new BadRequestException('只能在发布前校准');
    const params = await this.versionParams(a.versionId);
    if (body.grade != null) {
      if (!params.grade_bands.some((b) => b[2] === body.grade)) throw new BadRequestException(`等级应为 ${params.grade_bands.map((b) => b[2]).join(' / ')}`);
      if (!body.note?.trim()) throw new BadRequestException('校准须填写理由');
    }
    await this.db.query(`UPDATE l3_performance.appraisals SET calibrated_grade = $2, calibration_note = $3, calibrated_by = $4 WHERE id = $1`, [id, body.grade, body.grade ? body.note : null, user.id]);
    await this.audit.record({ action: 'performance.calibrated', actorId: user.id, actorName: user.username, objectType: 'appraisal', objectId: String(id), detail: { from: a.grade, to: body.grade, note: body.note } });
    return this.detail(user, id);
  }

  async release(period: string, user: AuthUser) {
    const rows = await this.db.query<{ id: number; name: string; totalScore: number | null }>(
      `SELECT id::int, emp_name AS name, total_score::float8 AS "totalScore" FROM l3_performance.appraisals WHERE period = $1 AND status = 'scoring' ORDER BY emp_no`,
      [period],
    );
    if (!rows.length) throw new BadRequestException(`${period} 没有待发布的考核单`);
    const pending = rows.filter((r) => r.totalScore == null);
    if (pending.length) throw new BadRequestException(`以下考核单还有未评分项：${pending.map((r) => r.name).join('、')}`);
    await this.db.query(
      `UPDATE l3_performance.appraisals SET status = 'released', final_grade = coalesce(calibrated_grade, grade), released_at = now() WHERE period = $1 AND status = 'scoring'`,
      [period],
    );
    await this.audit.record({ action: 'performance.released', actorId: user.id, actorName: user.username, objectType: 'period', objectId: period, detail: { count: rows.length } });
    return this.summary(period);
  }

  async confirm(user: AuthUser, id: number) {
    const a = await this.load(id);
    if ((await this.visible(user)).selfId !== a.employeeId) throw new ForbiddenException('只能确认本人的考核结果');
    if (a.status !== 'released') throw new BadRequestException('当前状态不能确认');
    await this.db.query(`UPDATE l3_performance.appraisals SET status = 'confirmed', confirmed_at = now() WHERE id = $1`, [id]);
    return this.detail(user, id);
  }

  async appeal(user: AuthUser, id: number, reason: string) {
    const a = await this.load(id);
    if ((await this.visible(user)).selfId !== a.employeeId) throw new ForbiddenException('只能对本人的考核结果申诉');
    if (a.status !== 'released') throw new BadRequestException('只能对已发布、未确认的结果申诉');
    if (!reason?.trim()) throw new BadRequestException('请填写申诉理由');
    await this.db.tx(async (c) => {
      await c.query(`INSERT INTO l3_performance.appeals(appraisal_id, reason, old_grade, created_by) VALUES ($1,$2,$3,$4)`, [id, reason, a.finalGrade, user.id]);
      await c.query(`UPDATE l3_performance.appraisals SET status = 'appealed' WHERE id = $1`, [id]);
    });
    await this.audit.record({ action: 'performance.appealed', actorId: user.id, actorName: user.username, objectType: 'appraisal', objectId: String(id), detail: { reason } });
    return this.detail(user, id);
  }

  async resolveAppeal(user: AuthUser, appealId: number, body: { accept: boolean; grade?: string; note: string }) {
    const [ap] = await this.db.query<{ id: number; appraisalId: number; status: string; createdBy: string | null }>(
      `SELECT id::int, appraisal_id::int AS "appraisalId", status, created_by AS "createdBy" FROM l3_performance.appeals WHERE id = $1`,
      [appealId],
    );
    if (!ap) throw new NotFoundException('申诉不存在');
    if (ap.status !== 'open') throw new BadRequestException('申诉已处理');
    if (ap.createdBy === user.id) throw new ForbiddenException('不能处理本人的申诉');
    if (!body.note?.trim()) throw new BadRequestException('请填写处理意见');
    const a = await this.load(ap.appraisalId);
    if ((await this.visible(user)).selfId === a.employeeId) throw new ForbiddenException('不能处理本人的申诉');
    let grade = a.finalGrade;
    if (body.accept) {
      const params = await this.versionParams(a.versionId);
      if (!body.grade || !params.grade_bands.some((b) => b[2] === body.grade)) throw new BadRequestException('改判须给出新等级');
      grade = body.grade;
    }
    await this.db.tx(async (c) => {
      await c.query(`UPDATE l3_performance.appeals SET status = $2, new_grade = $3, resolution = $4, resolved_by = $5, resolved_at = now() WHERE id = $1`, [
        appealId, body.accept ? 'accepted' : 'rejected', grade, body.note, user.id,
      ]);
      await c.query(`UPDATE l3_performance.appraisals SET status = 'confirmed', final_grade = $2, confirm_note = $3, confirmed_at = now() WHERE id = $1`, [
        a.id, grade, `申诉${body.accept ? '改判' : '驳回'}：${body.note}`,
      ]);
    });
    await this.audit.record({ action: 'performance.appeal_resolved', actorId: user.id, actorName: user.username, objectType: 'appraisal', objectId: String(a.id), detail: { accept: body.accept, from: a.finalGrade, to: grade } });
    return this.detail(user, a.id);
  }

  /** 归档：等级生效（覆盖导入的考核结果），供提成核算引用。期间已锁定（提成已确认）时不可归档。 */
  async archive(period: string, user: AuthUser) {
    if (await this.config.isLocked(period)) throw new BadRequestException(`${period} 已锁定（提成核算已确认），考核等级不能再变更`);
    const states = await this.db.query<{ status: string; n: number }>(`SELECT status, count(*)::int AS n FROM l3_performance.appraisals WHERE period = $1 GROUP BY status`, [period]);
    const count = (s: string) => states.find((x) => x.status === s)?.n ?? 0;
    if (!states.length) throw new BadRequestException(`${period} 没有考核单`);
    if (count('scoring')) throw new BadRequestException(`还有 ${count('scoring')} 张考核单未发布`);
    if (count('appealed')) throw new BadRequestException(`还有 ${count('appealed')} 条申诉未处理`);
    const autoConfirmed = count('released');
    await this.db.query(
      `UPDATE l3_performance.appraisals SET confirm_note = coalesce(confirm_note, '归档时未确认，视为确认'), confirmed_at = coalesce(confirmed_at, now()),
              status = 'archived', archived_at = now() WHERE period = $1 AND status IN ('released', 'confirmed')`,
      [period],
    );
    await this.audit.record({ action: 'performance.archived', actorId: user.id, actorName: user.username, objectType: 'period', objectId: period, detail: { autoConfirmed } });
    return { ...(await this.summary(period)), autoConfirmed };
  }

  async summary(period: string) {
    const rows = await this.db.query<{ status: string; grade: string | null; calibrated: boolean }>(
      `SELECT status, coalesce(final_grade, calibrated_grade, grade) AS grade, calibrated_grade IS NOT NULL AS calibrated FROM l3_performance.appraisals WHERE period = $1`,
      [period],
    );
    const appeals = await this.db.query<{ status: string; changed: boolean }>(
      `SELECT p.status, (p.new_grade IS DISTINCT FROM p.old_grade) AS changed FROM l3_performance.appeals p JOIN l3_performance.appraisals a ON a.id = p.appraisal_id WHERE a.period = $1`,
      [period],
    );
    const tally = (k: (r: (typeof rows)[number]) => string | null) => rows.reduce<Record<string, number>>((m, r) => ((m[k(r) ?? '未评'] = (m[k(r) ?? '未评'] ?? 0) + 1), m), {});
    return {
      period,
      total: rows.length,
      byStatus: tally((r) => r.status),
      byGrade: tally((r) => r.grade),
      calibrated: rows.filter((r) => r.calibrated).length,
      appeals: { total: appeals.length, open: appeals.filter((a) => a.status === 'open').length, changed: appeals.filter((a) => a.status === 'accepted' && a.changed).length },
    };
  }

  // ───────── 预演 ─────────
  /** 用期间的自动取数（手工 / 定性项沿用已有考核单的录入）按拟发布方案打分，与现行方案对比总分。 */
  private async simulate(params: AppraisalParams, period: string, schemeCode: string): Promise<SimulationResult> {
    const current = (await this.config.resolveAll<AppraisalParams>(APPRAISAL_SCHEME, `${period}-01`)).find((s) => s.schemeCode === schemeCode) ?? null;
    const positions = new Set([...(params.positions ?? []), ...(current?.params.positions ?? [])]);
    const roster = (await this.org.incentiveRoster(`${period}-01`, lastDay(period))).filter((e) => positions.has(e.positionCode));
    const allItems = [...params.items, ...(current?.params.items ?? [])];
    const { values } = await this.collect(period, roster, () => allItems, () => params.caliber ?? DEFAULT_CALIBER);
    const entered = await this.db.query<{ employeeId: string; code: string; actual: number | null; score: number | null; auto: boolean }>(
      `SELECT a.employee_id AS "employeeId", i.code, i.actual::float8, i.score::float8, i.auto FROM l3_performance.appraisal_items i
         JOIN l3_performance.appraisals a ON a.id = i.appraisal_id WHERE a.period = $1`,
      [period],
    );
    const score = (p: AppraisalParams | null, e: Roster) => {
      if (!p || !p.positions.includes(e.positionCode)) return null;
      const inputs = new Map<string, ItemInput>();
      for (const it of p.items) {
        const auto = values.get(e.id)?.get(it.code);
        const man = entered.find((x) => x.employeeId === e.id && x.code === it.code && !x.auto);
        inputs.set(it.code, { actual: auto?.actual ?? man?.actual ?? null, ref: auto?.ref ?? null, score: it.source === 'qualitative' ? (man?.score ?? null) : null });
      }
      return scoreAppraisal(p, inputs, e.unitCode);
    };
    let incomplete = 0;
    const rows = roster.map((e) => {
      const c = score(current?.params ?? null, e);
      const p = score(params, e);
      if ((c && c.total == null) || (p && p.total == null)) incomplete++;
      const cur = c?.total ?? 0;
      const pro = p?.total ?? 0;
      return { key: e.empNo, label: `${e.name}（${p?.grade ?? '—'}${c?.grade && c.grade !== p?.grade ? ` ← ${c.grade}` : ''}）`, current: cur, proposed: pro, diff: Math.round((pro - cur) * 100) / 100 };
    });
    rows.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff) || a.key.localeCompare(b.key));
    const avg = (k: 'current' | 'proposed') => (rows.length ? Math.round((rows.reduce((t, r) => t + r[k], 0) / rows.length) * 100) / 100 : 0);
    return {
      period,
      baseline: { versionId: current?.versionId ?? null, label: current ? `${current.schemeCode} v${current.versionNo}` : '无现行版本' },
      summary: [
        { label: '平均总分', current: avg('current'), proposed: avg('proposed') },
        { label: '适用人数', current: current ? roster.filter((e) => current.params.positions.includes(e.positionCode)).length : 0, proposed: roster.filter((e) => params.positions.includes(e.positionCode)).length },
      ],
      rows,
      notes: [
        '自动取数项用该期间的指标中心与专项指标；手工 / 定性项沿用该期间已有考核单的录入，缺失的项不计分（总分按 0 显示）',
        ...(incomplete ? [`${incomplete} 人存在未录入项，总分不完整`] : []),
      ],
    };
  }
}
