import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { IdentityService } from '../identity/identity.service';
import { AuthUser, hasPermission } from '../identity/permissions';

export interface EmployeeContext {
  employeeId: string;
  empNo: string;
  name: string;
  assignments: { positionCode: string; unitCode: string; dataScope: 'own' | 'dept' | 'all' }[];
}

@Injectable()
export class OrgService {
  constructor(
    private readonly db: DbService,
    private readonly identity: IdentityService,
    private readonly audit: AuditService,
  ) {}

  async activeVersion() {
    const rows = await this.db.query<{ code: string; name: string; mode: string; effectiveFrom: string }>(
      `SELECT code, name, mode, effective_from::text AS "effectiveFrom" FROM platform_org.org_versions WHERE status = 'active'`,
    );
    return rows[0] ?? null;
  }

  async versions() {
    return this.db.query(
      `SELECT code, name, mode, status, effective_from::text AS "effectiveFrom", effective_to::text AS "effectiveTo", source
         FROM platform_org.org_versions ORDER BY effective_from DESC NULLS LAST`,
    );
  }

  async units(versionCode?: string) {
    const v = versionCode ?? (await this.activeVersion())?.code;
    if (!v) return [];
    return this.db.query(
      `SELECT u.code, u.name, u.parent_code AS "parentCode", u.unit_type AS "unitType", u.headcount,
              (SELECT count(*)::int FROM platform_org.assignments a
                WHERE a.unit_code = u.code AND a.valid_from <= current_date AND (a.valid_to IS NULL OR a.valid_to >= current_date)) AS "staffed"
         FROM platform_org.org_units u WHERE u.version_code = $1 ORDER BY u.sort, u.code`,
      [v],
    );
  }

  /**
   * 期间内在职员工的主任职（岗位、提成方案编码、组织单元、职级）与月薪，供提成核算使用。
   * 期间内有多段主任职时取期末那一段。月薪属敏感字段，只在服务内部使用，不经此方法对外返回。
   */
  async incentiveRoster(from: string, to: string) {
    return this.db.query<{
      id: string;
      empNo: string;
      name: string;
      positionCode: string;
      positionName: string;
      unitCode: string;
      grade: string;
      salary: number | null;
      incentiveCode: string | null;
    }>(
      `SELECT DISTINCT ON (e.id) e.id, e.emp_no AS "empNo", e.name, p.code AS "positionCode", p.name AS "positionName", a.unit_code AS "unitCode",
              coalesce(a.grade, p.grade) AS grade, c.monthly_salary::float8 AS salary, p.incentive_code AS "incentiveCode"
         FROM platform_org.employees e
         JOIN platform_org.assignments a ON a.employee_id = e.id AND a.is_primary
              AND a.valid_from <= $2::date AND (a.valid_to IS NULL OR a.valid_to >= $1::date)
         JOIN platform_org.positions p ON p.code = a.position_code
         LEFT JOIN platform_org.employee_comp c ON c.employee_id = e.id
        ORDER BY e.id, a.valid_from DESC`,
      [from, to],
    );
  }

  /** 组织单元的上级映射（当前生效组织版本）。 */
  async unitParents(): Promise<Map<string, string | null>> {
    const rows = (await this.units()) as { code: string; parentCode: string | null }[];
    return new Map(rows.map((r) => [r.code, r.parentCode]));
  }

  /** 部门及其全部下级（当前生效组织版本）。 */
  async unitSubtree(codes: string[]): Promise<string[]> {
    const v = (await this.activeVersion())?.code;
    if (!v || !codes.length) return codes;
    const rows = await this.db.query<{ code: string }>(
      `WITH RECURSIVE t AS (
         SELECT code FROM platform_org.org_units WHERE version_code = $1 AND code = ANY($2)
         UNION SELECT u.code FROM platform_org.org_units u JOIN t ON u.parent_code = t.code WHERE u.version_code = $1)
       SELECT code FROM t`,
      [v, codes],
    );
    return rows.map((r) => r.code);
  }

  async positions() {
    return this.db.query(
      `SELECT p.code, p.name, p.family, p.grade, p.default_unit AS "defaultUnit", p.headcount, p.incentive_code AS "incentiveCode",
              p.data_scope AS "dataScope",
              coalesce((SELECT array_agg(role_code ORDER BY role_code) FROM platform_org.position_roles r WHERE r.position_code = p.code), '{}') AS roles,
              (SELECT count(*)::int FROM platform_org.duties d WHERE d.position_code = p.code) AS duties
         FROM platform_org.positions p WHERE p.status = 'active' ORDER BY p.code`,
    );
  }

  async position(code: string) {
    const [p] = await this.db.query(
      `SELECT code, name, family, grade, default_unit AS "defaultUnit", headcount, incentive_code AS "incentiveCode", data_scope AS "dataScope"
         FROM platform_org.positions WHERE code = $1`,
      [code],
    );
    if (!p) throw new NotFoundException('岗位不存在');
    const duties = await this.db.query(
      `SELECT d.seq, d.text, d.source,
              coalesce(json_agg(json_build_object('type', a.anchor_type, 'ref', a.ref_code, 'name', a.name, 'raci', a.raci, 'frequency', a.frequency)
                       ORDER BY a.id) FILTER (WHERE a.id IS NOT NULL), '[]') AS anchors
         FROM platform_org.duties d LEFT JOIN platform_org.duty_anchors a ON a.duty_id = d.id
        WHERE d.position_code = $1 GROUP BY d.id ORDER BY d.seq`,
      [code],
    );
    return { ...p, duties };
  }

  /**
   * 职责覆盖矩阵（PRD v2.0 第 5.2 节）：覆盖率 = 至少有一个流程或指标落点的职责数 ÷ 职责总数。
   */
  async coverage(threshold = 0.7) {
    const rows = await this.db.query<{ code: string; name: string; total: number; process: number; metric: number; covered: number }>(
      `SELECT p.code, p.name, count(d.id)::int AS total,
              count(d.id) FILTER (WHERE EXISTS (SELECT 1 FROM platform_org.duty_anchors a WHERE a.duty_id = d.id AND a.anchor_type = 'process'))::int AS process,
              count(d.id) FILTER (WHERE EXISTS (SELECT 1 FROM platform_org.duty_anchors a WHERE a.duty_id = d.id AND a.anchor_type = 'metric'))::int AS metric,
              count(d.id) FILTER (WHERE EXISTS (SELECT 1 FROM platform_org.duty_anchors a WHERE a.duty_id = d.id AND a.anchor_type <> 'qualitative'))::int AS covered
         FROM platform_org.positions p LEFT JOIN platform_org.duties d ON d.position_code = p.code
        WHERE p.status = 'active' GROUP BY p.code ORDER BY p.code`,
    );
    const positions = rows.map((r) => {
      const rate = r.total ? r.covered / r.total : 0;
      return { ...r, qualitativeOnly: r.total - r.covered, rate, belowThreshold: rate < threshold };
    });
    const total = positions.reduce((n, p) => n + p.total, 0);
    const covered = positions.reduce((n, p) => n + p.covered, 0);
    return { threshold, total, covered, rate: total ? covered / total : 0, positions };
  }

  /** RACI 由职责的流程落点自动生成（不单独维护）。 */
  async raci() {
    return this.db.query(
      `SELECT a.ref_code AS process, min(a.name) AS name,
              json_agg(json_build_object('position', p.code, 'positionName', p.name, 'raci', a.raci, 'duty', d.seq) ORDER BY p.code) AS parties
         FROM platform_org.duty_anchors a
         JOIN platform_org.duties d ON d.id = a.duty_id
         JOIN platform_org.positions p ON p.code = d.position_code
        WHERE a.anchor_type = 'process'
        GROUP BY a.ref_code ORDER BY a.ref_code`,
    );
  }

  async employees(user: AuthUser) {
    const showSalary = hasPermission(user.permissions, 'platform.org.salary.view');
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT e.id, e.emp_no AS "empNo", e.name, e.status, e.user_id IS NOT NULL AS "hasAccount",
              c.monthly_salary AS "monthlySalary",
              coalesce(json_agg(json_build_object('position', a.position_code, 'positionName', p.name, 'unit', a.unit_code, 'grade', a.grade,
                        'primary', a.is_primary, 'validFrom', a.valid_from, 'validTo', a.valid_to) ORDER BY a.valid_from)
                       FILTER (WHERE a.id IS NOT NULL), '[]') AS assignments
         FROM platform_org.employees e
         LEFT JOIN platform_org.employee_comp c ON c.employee_id = e.id
         LEFT JOIN platform_org.assignments a ON a.employee_id = e.id
               AND a.valid_from <= current_date AND (a.valid_to IS NULL OR a.valid_to >= current_date)
         LEFT JOIN platform_org.positions p ON p.code = a.position_code
        GROUP BY e.id, c.monthly_salary ORDER BY e.emp_no`,
    );
    // 字段级权限：无权限时不返回薪资字段
    return rows.map((r) => {
      if (showSalary) return r;
      const { monthlySalary: _hidden, ...rest } = r;
      return rest;
    });
  }

  async employeeNames(ids: string[]): Promise<Map<string, { empNo: string; name: string }>> {
    if (!ids.length) return new Map();
    const rows = await this.db.query<{ id: string; empNo: string; name: string }>(
      `SELECT id, emp_no AS "empNo", name FROM platform_org.employees WHERE id = ANY($1)`,
      [ids],
    );
    return new Map(rows.map((r) => [r.id, { empNo: r.empNo, name: r.name }]));
  }

  async employeeByNo(empNo: string) {
    const [e] = await this.db.query<{ id: string; name: string; status: string }>(
      `SELECT id, name, status FROM platform_org.employees WHERE emp_no = $1`,
      [empNo],
    );
    return e ?? null;
  }

  /** 在指定组织单元（当前任职）中的员工 id。 */
  async employeeIdsInUnits(units: string[]): Promise<Set<string>> {
    if (!units.length) return new Set();
    const rows = await this.db.query<{ id: string }>(
      `SELECT DISTINCT employee_id AS id FROM platform_org.assignments
        WHERE unit_code = ANY($1) AND valid_from <= current_date AND (valid_to IS NULL OR valid_to >= current_date)`,
      [units],
    );
    return new Set(rows.map((r) => r.id));
  }

  /** 当前登录用户对应的员工及其有效任职（供数据范围计算）。 */
  async contextForUser(userId: string): Promise<EmployeeContext | null> {
    const [e] = await this.db.query<{ id: string; empNo: string; name: string }>(
      `SELECT id, emp_no AS "empNo", name FROM platform_org.employees WHERE user_id = $1 AND status = 'active'`,
      [userId],
    );
    if (!e) return null;
    const assignments = await this.db.query<EmployeeContext['assignments'][number]>(
      `SELECT a.position_code AS "positionCode", a.unit_code AS "unitCode", p.data_scope AS "dataScope"
         FROM platform_org.assignments a JOIN platform_org.positions p ON p.code = a.position_code
        WHERE a.employee_id = $1 AND a.valid_from <= current_date AND (a.valid_to IS NULL OR a.valid_to >= current_date)`,
      [e.id],
    );
    return { employeeId: e.id, empNo: e.empNo, name: e.name, assignments };
  }

  /** 为员工开通登录账号；权限由任职岗位的权限包自动派生。 */
  async createAccount(empNo: string, username: string, password: string, actor: AuthUser) {
    if (!username || !password || password.length < 8) throw new BadRequestException('请提供用户名与至少 8 位的初始密码');
    const e = await this.employeeByNo(empNo);
    if (!e) throw new NotFoundException('员工不存在');
    const [linked] = await this.db.query(`SELECT 1 FROM platform_org.employees WHERE emp_no = $1 AND user_id IS NOT NULL`, [empNo]);
    if (linked) throw new BadRequestException('该员工已开通账号');
    const userId = await this.identity.createUser(username, e.name, password);
    await this.db.query(`UPDATE platform_org.employees SET user_id = $1 WHERE emp_no = $2`, [userId, empNo]);
    await this.audit.record({ action: 'org.account_created', actorId: actor.id, actorName: actor.username, objectType: 'employee', objectId: empNo });
    return { userId, username };
  }
}
