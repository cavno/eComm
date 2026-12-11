import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service';
import { ConfigRegistry } from '../../config/config.registry';
import { ConfigService } from '../../config/config.service';
import { DbService } from '../../db/db.service';
import { AuthUser, hasPermission } from '../../identity/permissions';
import { TodoRegistry } from '../../todo/todo.registry';
import { APPROVAL_NODES, FUNCTIONAL_UNITS, functionalMapping, TemplateUnit, TREES, UNIT_TYPES } from './templates';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STATUS_NAMES: Record<string, string> = { draft: '草稿', submitted: '待审批', approved: '已批准待生效', rejected: '已驳回', applied: '已生效', cancelled: '已作废' };

interface Unit {
  code: string;
  name: string;
  parentCode: string | null;
  unitType: string;
  tree: string;
}
interface PlanRow {
  id: number;
  name: string;
  template: string;
  draftVersion: string;
  baseVersion: string;
  effectiveDate: string;
  status: string;
  reason: string | null;
  impact: unknown;
  createdBy: string | null;
  createdName: string;
  createdAt: string;
  submittedAt: string | null;
  decidedBy: string | null;
  decidedName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  appliedAt: string | null;
}
interface MapRow {
  employeeId: string;
  empNo: string;
  name: string;
  fromPosition: string;
  fromUnit: string;
  toPosition: string;
  toUnit: string;
  secondaryUnits: string[];
  note: string | null;
}
type Scope = { all: true } | { all: false; parents: Set<string> };

const PLAN_SELECT = `SELECT id::int, name, template, draft_version AS "draftVersion", base_version AS "baseVersion", effective_date::text AS "effectiveDate",
  status, reason, impact, created_by AS "createdBy", created_name AS "createdName", created_at AS "createdAt", submitted_at AS "submittedAt",
  decided_by AS "decidedBy", decided_name AS "decidedName", decided_at AS "decidedAt", decision_note AS "decisionNote", applied_at AS "appliedAt"
  FROM platform_org.switch_plans`;

/**
 * 组织切换预演（PRD v1.0 §17.4）：复制现行组织或套用职能制模板为草稿版本 → 人员映射 → 影响预演
 * （权限、数据范围、方案适用、审批节点、报表维度、在途待办）→ 审批（编制人不能审批）→ 定时生效。
 * 生效时自动执行：旧版本退役、新版本启用、任职按映射截断与新建；权限、审批人、待办都由任职与数据范围派生，随之自动重算 / 重寻址。
 */
@Injectable()
export class OrgSwitchService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly configTypes: ConfigRegistry,
    private readonly todos: TodoRegistry,
  ) {}

  onModuleInit() {
    // 定时生效：每小时检查一次到期的已批准方案
    this.timer = setInterval(() => void this.applyDue(new Date().toISOString().slice(0, 10)).catch(() => undefined), 3600_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // ───────── 方案 ─────────

  async plans() {
    const rows = await this.db.query<PlanRow>(`${PLAN_SELECT} ORDER BY id DESC`);
    return rows.map(({ impact, ...r }) => ({ ...r, statusName: STATUS_NAMES[r.status], summary: (impact as { summary?: unknown } | null)?.summary ?? null }));
  }

  private async planRow(id: number) {
    const [p] = await this.db.query<PlanRow>(`${PLAN_SELECT} WHERE id = $1`, [id]);
    if (!p) throw new NotFoundException('组织切换方案不存在');
    return p;
  }

  async plan(user: AuthUser, id: number) {
    const p = await this.planRow(id);
    const [units, map, positions, base] = await Promise.all([this.units(p.draftVersion), this.mapRows(id), this.positionList(), this.units(p.baseVersion)]);
    return {
      ...p,
      statusName: STATUS_NAMES[p.status],
      units,
      baseUnits: base,
      map,
      positions,
      canEdit: p.status === 'draft' && hasPermission(user.permissions, 'platform.org.switch.edit'),
      decideBlock: p.status === 'submitted' ? this.blockOf(user, p) : null,
    };
  }

  private blockOf(user: AuthUser, p: PlanRow): string | null {
    if (!hasPermission(user.permissions, 'platform.org.switch.approve')) return '无组织切换审批权限';
    if (p.createdBy === user.id) return '不能审批本人编制的方案';
    return null;
  }

  async create(user: AuthUser, b: { name?: string; template?: string; effectiveDate?: string }) {
    const name = b.name?.trim();
    if (!name) throw new BadRequestException('请填写方案名称');
    const template = b.template === 'functional' ? 'functional' : 'copy';
    const eff = b.effectiveDate ?? '';
    if (!DATE_RE.test(eff)) throw new BadRequestException('生效日期格式应为 YYYY-MM-DD');
    if (eff <= this.today()) throw new BadRequestException('生效日期须晚于今天');
    const [base] = await this.db.query<{ code: string; mode: string }>(`SELECT code, mode FROM platform_org.org_versions WHERE status = 'active'`);
    if (!base) throw new BadRequestException('没有生效的组织版本');
    const open = await this.db.query<{ id: number }>(`SELECT id::int FROM platform_org.switch_plans WHERE status IN ('draft', 'submitted', 'approved')`);
    if (open.length) throw new ConflictException(`已有进行中的组织切换方案 #${open[0].id}，请先完成或作废`);
    return this.db.tx(async (c) => {
      const { rows: n } = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM platform_org.org_versions`);
      const code = `ORG-V${n[0].n + 1}`;
      const mode = template === 'functional' ? 'functional' : base.mode;
      await c.query(`INSERT INTO platform_org.org_versions(code, name, mode, status, effective_from, source) VALUES ($1, $2, $3, 'draft', $4, $5)`, [
        code,
        `组织版本 ${code.slice(4)}（${mode === 'functional' ? '职能制' : '部门制'}，草稿）`,
        mode,
        eff,
        `组织切换方案：${name}`,
      ]);
      const baseUnits = (await c.query<Unit & { headcount: number; sort: number }>(
        `SELECT code, name, parent_code AS "parentCode", unit_type AS "unitType", tree, headcount, sort FROM platform_org.org_units WHERE version_code = $1 ORDER BY sort, code`,
        [base.code],
      )).rows;
      const units: TemplateUnit[] = template === 'functional' ? FUNCTIONAL_UNITS : baseUnits.map((u) => ({ ...u, tree: u.tree as TemplateUnit['tree'] }));
      for (const [i, u] of units.entries()) {
        await c.query(`INSERT INTO platform_org.org_units(version_code, code, name, parent_code, unit_type, tree, sort) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
          code,
          u.code,
          u.name,
          u.parentCode,
          u.unitType,
          u.tree,
          i + 1,
        ]);
      }
      const { rows: plan } = await c.query<{ id: string }>(
        `INSERT INTO platform_org.switch_plans(name, template, draft_version, base_version, effective_date, created_by, created_name) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [name, template, code, base.code, eff, user.id, user.displayName],
      );
      const id = Number(plan[0].id);
      // 人员映射：每位在职员工的主任职各一行
      const staff = (await c.query<{ id: string; position: string; unit: string }>(
        `SELECT DISTINCT ON (e.id) e.id, a.position_code AS position, a.unit_code AS unit
           FROM platform_org.employees e JOIN platform_org.assignments a ON a.employee_id = e.id AND a.is_primary
                AND a.valid_from <= current_date AND (a.valid_to IS NULL OR a.valid_to >= current_date)
          WHERE e.status = 'active' ORDER BY e.id, a.valid_from DESC`,
      )).rows;
      for (const s of staff) {
        const m = template === 'functional' ? functionalMapping(s.position, s.unit) : { toUnit: s.unit, secondary: [], note: null };
        await c.query(
          `INSERT INTO platform_org.migration_map(plan_id, employee_id, from_position, from_unit, to_position, to_unit, secondary_units, note) VALUES ($1,$2,$3,$4,$3,$5,$6,$7)`,
          [id, s.id, s.position, s.unit, m.toUnit, m.secondary, m.note],
        );
      }
      await this.audit.record({ action: 'org.switch_created', actorId: user.id, actorName: user.username, objectType: 'org_switch_plan', objectId: String(id), detail: { template, draft: code, effectiveDate: eff } });
      return { id, draftVersion: code };
    });
  }

  private async editable(id: number) {
    const p = await this.planRow(id);
    if (p.status !== 'draft') throw new BadRequestException('只有草稿状态的方案可以修改');
    return p;
  }

  async update(id: number, b: { name?: string; effectiveDate?: string; reason?: string }) {
    await this.editable(id);
    if (b.effectiveDate != null && (!DATE_RE.test(b.effectiveDate) || b.effectiveDate <= this.today())) throw new BadRequestException('生效日期须为晚于今天的 YYYY-MM-DD');
    await this.db.query(
      `UPDATE platform_org.switch_plans SET name = coalesce($2, name), effective_date = coalesce($3::date, effective_date), reason = coalesce($4, reason) WHERE id = $1`,
      [id, b.name?.trim() || null, b.effectiveDate ?? null, b.reason ?? null],
    );
    if (b.effectiveDate) await this.db.query(`UPDATE platform_org.org_versions SET effective_from = $2 WHERE code = (SELECT draft_version FROM platform_org.switch_plans WHERE id = $1)`, [id, b.effectiveDate]);
    return { ok: true };
  }

  async saveUnit(id: number, b: Partial<Unit>) {
    const p = await this.editable(id);
    const code = b.code?.trim();
    if (!code || !/^[A-Z0-9-]+$/.test(code)) throw new BadRequestException('单元编码只能包含大写字母、数字与连字符');
    if (!b.name?.trim()) throw new BadRequestException('请填写单元名称');
    if (!UNIT_TYPES.includes(b.unitType as (typeof UNIT_TYPES)[number])) throw new BadRequestException('单元类型不正确');
    if (!TREES.includes(b.tree as (typeof TREES)[number])) throw new BadRequestException('所属树应为 admin / accounting / access');
    const units = await this.units(p.draftVersion);
    if (b.parentCode) {
      if (!units.some((u) => u.code === b.parentCode)) throw new BadRequestException(`上级单元 ${b.parentCode} 不在草稿组织中`);
      // 防止成环
      const parent = new Map(units.map((u) => [u.code, u.parentCode]));
      for (let x: string | null | undefined = b.parentCode; x; x = parent.get(x)) if (x === code) throw new BadRequestException('上级单元不能是自己或自己的下级');
    }
    await this.db.query(
      `INSERT INTO platform_org.org_units(version_code, code, name, parent_code, unit_type, tree, sort) VALUES ($1,$2,$3,$4,$5,$6,(SELECT coalesce(max(sort),0)+1 FROM platform_org.org_units WHERE version_code = $1))
       ON CONFLICT (version_code, code) DO UPDATE SET name = EXCLUDED.name, parent_code = EXCLUDED.parent_code, unit_type = EXCLUDED.unit_type, tree = EXCLUDED.tree`,
      [p.draftVersion, code, b.name.trim(), b.parentCode || null, b.unitType, b.tree],
    );
    return this.units(p.draftVersion);
  }

  async deleteUnit(id: number, code: string) {
    const p = await this.editable(id);
    const units = await this.units(p.draftVersion);
    if (units.some((u) => u.parentCode === code)) throw new BadRequestException('该单元还有下级单元');
    const used = await this.db.query(`SELECT 1 FROM platform_org.migration_map WHERE plan_id = $1 AND (to_unit = $2 OR $2 = ANY(secondary_units)) LIMIT 1`, [id, code]);
    if (used.length) throw new BadRequestException('人员映射中仍有人落在该单元');
    await this.db.query(`DELETE FROM platform_org.org_units WHERE version_code = $1 AND code = $2`, [p.draftVersion, code]);
    return this.units(p.draftVersion);
  }

  /** 人员映射（可批量）：按工号指定新岗位、新单元、虚线单元。 */
  async saveMap(id: number, rows: { empNo?: string; toPosition?: string; toUnit?: string; secondaryUnits?: string[]; note?: string }[]) {
    const p = await this.editable(id);
    if (!Array.isArray(rows) || !rows.length) throw new BadRequestException('请提供映射行');
    const units = new Set((await this.units(p.draftVersion)).map((u) => u.code));
    const positions = new Set((await this.positionList()).map((x) => x.code));
    const current = new Map((await this.mapRows(id)).map((m) => [m.empNo, m]));
    const errors: string[] = [];
    for (const r of rows) {
      const m = current.get(String(r.empNo ?? ''));
      if (!m) errors.push(`工号 ${r.empNo} 不在映射表中`);
      if (r.toPosition && !positions.has(r.toPosition)) errors.push(`${r.empNo}：岗位 ${r.toPosition} 不存在`);
      if (r.toUnit && !units.has(r.toUnit)) errors.push(`${r.empNo}：单元 ${r.toUnit} 不在草稿组织中`);
      for (const s of r.secondaryUnits ?? []) if (!units.has(s)) errors.push(`${r.empNo}：虚线单元 ${s} 不在草稿组织中`);
    }
    if (errors.length) throw new BadRequestException(errors.join('；'));
    await this.db.tx(async (c) => {
      for (const r of rows) {
        const m = current.get(String(r.empNo))!;
        await c.query(
          `UPDATE platform_org.migration_map SET to_position = $3, to_unit = $4, secondary_units = $5, note = $6 WHERE plan_id = $1 AND employee_id = $2`,
          [id, m.employeeId, r.toPosition ?? m.toPosition, r.toUnit ?? m.toUnit, r.secondaryUnits ?? m.secondaryUnits, r.note !== undefined ? r.note || null : m.note],
        );
      }
    });
    return this.mapRows(id);
  }

  async submit(user: AuthUser, id: number, b: { reason?: string }) {
    const p = await this.editable(id);
    const reason = b.reason?.trim() || p.reason;
    if (!reason) throw new BadRequestException('请填写切换原因');
    const impact = await this.impact(id);
    if (impact.checks.some((x) => x.level === 'error')) throw new BadRequestException(`预演有阻断项，不能提交：${impact.checks.filter((x) => x.level === 'error').map((x) => x.text).join('；')}`);
    await this.db.query(`UPDATE platform_org.switch_plans SET status = 'submitted', reason = $2, impact = $3, submitted_at = now() WHERE id = $1`, [id, reason, JSON.stringify(impact)]);
    await this.audit.record({ action: 'org.switch_submitted', actorId: user.id, actorName: user.username, objectType: 'org_switch_plan', objectId: String(id), detail: impact.summary });
    return this.plan(user, id);
  }

  async decide(user: AuthUser, id: number, b: { approve?: boolean; note?: string }) {
    const p = await this.planRow(id);
    if (p.status !== 'submitted') throw new BadRequestException('方案不在待审批状态');
    const block = this.blockOf(user, p);
    if (block) throw new ForbiddenException(block);
    const note = b.note?.trim() || null;
    if (!b.approve && !note) throw new BadRequestException('驳回需填写原因');
    if (b.approve && p.effectiveDate <= this.today()) throw new BadRequestException('生效日期已到，请驳回后调整生效日期重新提交');
    // 驳回回到草稿可修改；批准等待定时生效
    await this.db.query(
      `UPDATE platform_org.switch_plans SET status = $2, decided_by = $3, decided_name = $4, decided_at = now(), decision_note = $5 WHERE id = $1`,
      [id, b.approve ? 'approved' : 'draft', user.id, user.displayName, note],
    );
    await this.audit.record({ action: b.approve ? 'org.switch_approved' : 'org.switch_rejected', actorId: user.id, actorName: user.username, objectType: 'org_switch_plan', objectId: String(id), detail: { note } });
    return this.plan(user, id);
  }

  async cancel(user: AuthUser, id: number) {
    const p = await this.planRow(id);
    if (!['draft', 'submitted', 'approved'].includes(p.status)) throw new BadRequestException('方案已结束');
    await this.db.query(`UPDATE platform_org.switch_plans SET status = 'cancelled' WHERE id = $1`, [id]);
    await this.db.query(`UPDATE platform_org.org_versions SET status = 'retired' WHERE code = $1 AND status = 'draft'`, [p.draftVersion]);
    await this.audit.record({ action: 'org.switch_cancelled', actorId: user.id, actorName: user.username, objectType: 'org_switch_plan', objectId: String(id) });
    return { ok: true };
  }

  /** 定时生效：生效日已到的已批准方案自动执行。返回执行的方案编号。 */
  async applyDue(today: string): Promise<number[]> {
    const due = await this.db.query<{ id: number }>(`SELECT id::int FROM platform_org.switch_plans WHERE status = 'approved' AND effective_date <= $1::date ORDER BY id`, [today]);
    const done: number[] = [];
    for (const d of due) {
      await this.apply(d.id);
      done.push(d.id);
    }
    return done;
  }

  private async apply(id: number) {
    const p = await this.planRow(id);
    const map = await this.mapRows(id);
    const eff = p.effectiveDate;
    await this.db.tx(async (c) => {
      await c.query(`UPDATE platform_org.org_versions SET status = 'retired', effective_to = $1::date - 1 WHERE status = 'active'`, [eff]);
      await c.query(`UPDATE platform_org.org_versions SET status = 'active', effective_from = $2, name = replace(name, '，草稿', '') WHERE code = $1`, [p.draftVersion, eff]);
      let moved = 0;
      for (const m of map) {
        const changed = m.toPosition !== m.fromPosition || m.toUnit !== m.fromUnit || m.secondaryUnits.length > 0;
        if (!changed) continue;
        moved++;
        // 截断生效日当天仍有效的全部任职（主岗 + 兼岗），按映射新建
        const { rows: cur } = await c.query<{ grade: string | null }>(
          `UPDATE platform_org.assignments SET valid_to = GREATEST(valid_from, $2::date - 1)
            WHERE employee_id = $1 AND (valid_to IS NULL OR valid_to >= $2::date) AND valid_from < $2::date
            RETURNING CASE WHEN is_primary THEN grade END AS grade`,
          [m.employeeId, eff],
        );
        const grade = cur.find((x) => x.grade)?.grade ?? null;
        await c.query(`INSERT INTO platform_org.assignments(employee_id, position_code, unit_code, grade, is_primary, valid_from) VALUES ($1,$2,$3,$4,true,$5)`, [
          m.employeeId,
          m.toPosition,
          m.toUnit,
          grade,
          eff,
        ]);
        for (const s of m.secondaryUnits) {
          await c.query(`INSERT INTO platform_org.assignments(employee_id, position_code, unit_code, grade, is_primary, valid_from) VALUES ($1,$2,$3,$4,false,$5)`, [
            m.employeeId,
            m.toPosition,
            s,
            grade,
            eff,
          ]);
        }
      }
      await c.query(`UPDATE platform_org.switch_plans SET status = 'applied', applied_at = now() WHERE id = $1`, [id]);
      await c.query(
        `INSERT INTO platform_audit.audit_log(actor_id, actor_name, action, object_type, object_id, detail) VALUES (NULL, 'system', 'org.switch_applied', 'org_switch_plan', $1, $2)`,
        [String(id), JSON.stringify({ version: p.draftVersion, effectiveDate: eff, moved })],
      );
    });
  }

  // ───────── 影响预演 ─────────

  async impact(id: number) {
    const p = await this.planRow(id);
    const [baseUnits, draftUnits, map, positions, rolePerms, permNames, parents, owned] = await Promise.all([
      this.units(p.baseVersion),
      this.units(p.draftVersion),
      this.mapRows(id),
      this.positionList(),
      this.db.query<{ role: string; perm: string }>(`SELECT role_code AS role, permission_code AS perm FROM platform_identity.role_permissions`),
      this.db.query<{ code: string; name: string }>(`SELECT code, name FROM platform_identity.permissions`),
      this.db.query<{ asin: string; name: string; buUnit: string | null }>(`SELECT asin, name, bu_unit AS "buUnit" FROM platform_mdm.parent_asins ORDER BY asin`),
      this.db.query<{ employeeId: string; asin: string }>(
        `SELECT DISTINCT employee_id AS "employeeId", object_id AS asin FROM platform_mdm.ownerships
          WHERE object_type = 'parent_asin' AND valid_from <= $1::date AND (valid_to IS NULL OR valid_to >= $1::date)`,
        [p.effectiveDate],
      ),
    ]);
    const pos = new Map(positions.map((x) => [x.code, x]));
    const permName = new Map(permNames.map((x) => [x.code, x.name]));
    const permsOfRole = new Map<string, Set<string>>();
    for (const r of rolePerms) (permsOfRole.get(r.role) ?? permsOfRole.set(r.role, new Set()).get(r.role)!).add(r.perm);
    const permsOf = (positionCode: string) => {
      const out = new Set<string>();
      for (const role of pos.get(positionCode)?.roles ?? []) for (const x of permsOfRole.get(role) ?? []) out.add(x);
      return out;
    };
    const has = (perms: Set<string>, perm: string) => hasPermission([...perms], perm);
    const subtree = (units: Unit[], roots: string[]) => {
      const kids = new Map<string, string[]>();
      for (const u of units) if (u.parentCode) (kids.get(u.parentCode) ?? kids.set(u.parentCode, []).get(u.parentCode)!).push(u.code);
      const out = new Set<string>();
      const stack = roots.filter((r) => units.some((u) => u.code === r));
      while (stack.length) {
        const x = stack.pop()!;
        if (out.has(x)) continue;
        out.add(x);
        stack.push(...(kids.get(x) ?? []));
      }
      return out;
    };
    const ownedBy = new Map<string, Set<string>>();
    for (const o of owned) (ownedBy.get(o.employeeId) ?? ownedBy.set(o.employeeId, new Set()).get(o.employeeId)!).add(o.asin);
    // 与 MdmService.scopeFor / parentAsins 同一算法：全量权限或 all 岗位 → 全部；dept 岗位 → 单元子树内的父 ASIN；另加本人负责的父 ASIN
    const scopeOf = (employeeId: string, positionCode: string, units: string[], perms: Set<string>, tree: Unit[]): Scope => {
      const ds = pos.get(positionCode)?.dataScope ?? 'own';
      if (has(perms, 'platform.mdm.view_all') || ds === 'all') return { all: true };
      const set = new Set(ownedBy.get(employeeId) ?? []);
      if (ds === 'dept') {
        const st = subtree(tree, units);
        for (const x of parents) if (x.buUnit && st.has(x.buUnit)) set.add(x.asin);
      }
      return { all: false, parents: set };
    };
    const covers = (s: Scope, asin: string) => s.all || s.parents.has(asin);
    const scopeLabel = (s: Scope) => (s.all ? '全部' : s.parents.size ? [...s.parents].sort().join('、') : '仅本人');

    // 方案适用：岗位上的提成方案编码 + 配置中按 positions 适用的方案（如考核方案）
    const schemesByPosition = new Map<string, string[]>();
    for (const t of this.configTypes.list()) {
      for (const s of await this.config.resolveAll<{ positions?: unknown }>(t.code, p.effectiveDate)) {
        if (!Array.isArray(s.params?.positions)) continue;
        for (const pc of s.params.positions as string[]) (schemesByPosition.get(pc) ?? schemesByPosition.set(pc, []).get(pc)!).push(`${t.name} ${s.schemeCode}`);
      }
    }
    const schemesOf = (positionCode: string) => {
      const x = pos.get(positionCode);
      return [...(x?.incentiveCode ? [`提成方案 ${x.incentiveCode}`] : []), ...(schemesByPosition.get(positionCode) ?? [])].sort();
    };

    // 在途待办（承办人为具体员工的）
    const openByEmp = new Map<string, { kind: string; name: string; n: number }[]>();
    let openUnassigned = 0;
    for (const t of this.todos.list()) {
      let items: { assigneeEmployeeId?: string | null }[] = [];
      try {
        items = await t.open();
      } catch {
        items = [];
      }
      const cnt = new Map<string, number>();
      for (const it of items) {
        if (it.assigneeEmployeeId) cnt.set(it.assigneeEmployeeId, (cnt.get(it.assigneeEmployeeId) ?? 0) + 1);
        else openUnassigned++;
      }
      for (const [e, n] of cnt) (openByEmp.get(e) ?? openByEmp.set(e, []).get(e)!).push({ kind: t.kind, name: t.name, n });
    }

    // ① 人员
    const unitName = (units: Unit[], code: string) => units.find((u) => u.code === code)?.name ?? code;
    const people = map.map((m) => {
      const beforePerms = permsOf(m.fromPosition);
      const afterPerms = permsOf(m.toPosition);
      const before = scopeOf(m.employeeId, m.fromPosition, [m.fromUnit], beforePerms, baseUnits);
      const after = scopeOf(m.employeeId, m.toPosition, [m.toUnit, ...m.secondaryUnits], afterPerms, draftUnits);
      const lost = before.all ? (after.all ? [] : parents.map((x) => x.asin).filter((a) => !covers(after, a))) : [...before.parents].filter((a) => !covers(after, a));
      const gained = after.all ? (before.all ? [] : parents.map((x) => x.asin).filter((a) => !covers(before, a))) : [...after.parents].filter((a) => !covers(before, a));
      const permsAdded = [...afterPerms].filter((x) => !beforePerms.has(x)).sort();
      const permsRemoved = [...beforePerms].filter((x) => !afterPerms.has(x)).sort();
      const sb = schemesOf(m.fromPosition);
      const sa = schemesOf(m.toPosition);
      const todos = openByEmp.get(m.employeeId) ?? [];
      return {
        empNo: m.empNo,
        name: m.name,
        from: { position: m.fromPosition, positionName: pos.get(m.fromPosition)?.name ?? m.fromPosition, unit: m.fromUnit, unitName: unitName(baseUnits, m.fromUnit) },
        to: {
          position: m.toPosition,
          positionName: pos.get(m.toPosition)?.name ?? m.toPosition,
          unit: m.toUnit,
          unitName: unitName(draftUnits, m.toUnit),
          secondary: m.secondaryUnits.map((s) => ({ code: s, name: unitName(draftUnits, s) })),
        },
        moved: m.toPosition !== m.fromPosition || m.toUnit !== m.fromUnit || m.secondaryUnits.length > 0,
        positionChanged: m.toPosition !== m.fromPosition,
        permsAdded: permsAdded.map((c) => ({ code: c, name: permName.get(c) ?? c })),
        permsRemoved: permsRemoved.map((c) => ({ code: c, name: permName.get(c) ?? c })),
        scopeBefore: scopeLabel(before),
        scopeAfter: scopeLabel(after),
        parentsLost: lost.sort(),
        parentsGained: gained.sort(),
        schemesBefore: sb,
        schemesAfter: sa,
        schemesChanged: sb.join('|') !== sa.join('|'),
        openTodos: todos,
        note: m.note,
        _before: before,
        _after: after,
        _beforePerms: beforePerms,
        _afterPerms: afterPerms,
      };
    });

    // ② 审批节点：按权限 + 数据范围找人
    const approvals = APPROVAL_NODES.filter((n) => permName.has(n.perm)).map((n) => {
      const holders = (side: 'before' | 'after') =>
        people.filter((x) => has(side === 'before' ? x._beforePerms : x._afterPerms, n.perm)).map((x) => ({ who: `${x.name}（${x.empNo}）`, scope: side === 'before' ? x._before : x._after }));
      const hb = holders('before');
      const ha = holders('after');
      const perParent = n.scoped
        ? parents.map((pa) => ({
            parentAsin: pa.asin,
            name: pa.name,
            before: hb.filter((h) => covers(h.scope, pa.asin)).map((h) => h.who),
            after: ha.filter((h) => covers(h.scope, pa.asin)).map((h) => h.who),
          }))
        : [];
      const gaps = perParent.filter((x) => x.before.length && !x.after.length).map((x) => x.parentAsin);
      const changed = perParent.filter((x) => x.before.join('|') !== x.after.join('|'));
      return {
        perm: n.perm,
        name: permName.get(n.perm) ?? n.perm,
        scoped: n.scoped,
        holdersBefore: hb.map((h) => h.who),
        holdersAfter: ha.map((h) => h.who),
        noApprover: ha.length === 0 && hb.length > 0,
        gaps,
        changed,
      };
    });

    // ③ 报表维度：组织单元差异、父 ASIN 的汇总单元、看板合计层级
    const bMap = new Map(baseUnits.map((u) => [u.code, u]));
    const dMap = new Map(draftUnits.map((u) => [u.code, u]));
    const unitsDiff = {
      added: draftUnits.filter((u) => !bMap.has(u.code)),
      removed: baseUnits.filter((u) => !dMap.has(u.code)),
      changed: draftUnits
        .filter((u) => bMap.has(u.code))
        .map((u) => ({ before: bMap.get(u.code)!, after: u }))
        .filter((x) => x.before.name !== x.after.name || x.before.parentCode !== x.after.parentCode || x.before.unitType !== x.after.unitType || x.before.tree !== x.after.tree),
    };
    const rollup = (units: Map<string, Unit>, bu: string | null) => {
      if (!bu) return null;
      const u = units.get(bu);
      if (!u) return null;
      const parent = u.parentCode ? units.get(u.parentCode) : null;
      return { unit: u.name, total: parent?.name ?? null, tree: u.tree };
    };
    const reports = parents.map((pa) => ({ parentAsin: pa.asin, name: pa.name, buUnit: pa.buUnit, before: rollup(bMap, pa.buUnit), after: rollup(dMap, pa.buUnit) }));

    // ④ 检查
    const checks: { level: 'error' | 'warn' | 'info'; text: string }[] = [];
    const today = this.today();
    if (p.effectiveDate <= today) checks.push({ level: 'error', text: `生效日期 ${p.effectiveDate} 已到或已过` });
    for (const u of draftUnits) if (u.parentCode && !dMap.has(u.parentCode)) checks.push({ level: 'error', text: `单元 ${u.code} 的上级 ${u.parentCode} 不在草稿组织中` });
    for (const m of map) {
      if (!dMap.has(m.toUnit)) checks.push({ level: 'error', text: `${m.name}（${m.empNo}）映射到的单元 ${m.toUnit} 不在草稿组织中` });
      for (const s of m.secondaryUnits) if (!dMap.has(s)) checks.push({ level: 'error', text: `${m.name}（${m.empNo}）的虚线单元 ${s} 不在草稿组织中` });
    }
    for (const r of reports) if (r.buUnit && !r.after) checks.push({ level: 'error', text: `父 ASIN ${r.parentAsin} 所属单元 ${r.buUnit} 在草稿组织中不存在：业绩汇总与数据范围会断档` });
    if (!p.effectiveDate.endsWith('-01')) checks.push({ level: 'warn', text: '生效日不是月初：建议落在考核期边界（月初，最好季度初），避免一个考核期跨两个组织' });
    else if (!['01', '04', '07', '10'].includes(p.effectiveDate.slice(5, 7))) checks.push({ level: 'info', text: '生效日是月初但不是季度初：季度考核周期会跨两个组织版本' });
    for (const a of approvals) {
      if (a.noApprover) checks.push({ level: 'error', text: `审批节点「${a.name}」切换后找不到审批人` });
      else if (a.gaps.length) checks.push({ level: 'warn', text: `审批节点「${a.name}」切换后 ${a.gaps.join('、')} 找不到审批人` });
    }
    for (const x of people) {
      if (x.parentsLost.length && !x.parentsGained.length && x._before.all !== x._after.all && !x._after.all)
        checks.push({ level: 'warn', text: `${x.name}（${x.empNo}）切换后失去 ${x.parentsLost.length} 个父 ASIN 的数据权限（${x.scopeBefore} → ${x.scopeAfter}）` });
      else if (x.parentsLost.length && !x._before.all) checks.push({ level: 'warn', text: `${x.name}（${x.empNo}）失去 ${x.parentsLost.join('、')} 的数据权限` });
    }
    for (const u of draftUnits) if (u.tree === 'admin' && !map.some((m) => m.toUnit === u.code) && !draftUnits.some((c) => c.parentCode === u.code)) checks.push({ level: 'info', text: `行政单元「${u.name}」没有人` });

    const strip = people.map(({ _before, _after, _beforePerms, _afterPerms, ...rest }) => rest);
    const affected = strip.filter((x) => x.moved || x.permsAdded.length || x.permsRemoved.length || x.parentsLost.length || x.parentsGained.length || x.schemesChanged);
    const summary = {
      headcount: strip.length,
      moved: strip.filter((x) => x.moved).length,
      permsChanged: strip.filter((x) => x.permsAdded.length || x.permsRemoved.length).length,
      scopeLost: strip.filter((x) => x.parentsLost.length).length,
      scopeGained: strip.filter((x) => x.parentsGained.length).length,
      schemesChanged: strip.filter((x) => x.schemesChanged).length,
      approvalGaps: approvals.reduce((n, a) => n + a.gaps.length + (a.noApprover ? 1 : 0), 0),
      approvalChanged: approvals.reduce((n, a) => n + a.changed.length, 0),
      openTodos: affected.filter((x) => x.moved).reduce((n, x) => n + x.openTodos.reduce((k, t) => k + t.n, 0), 0),
      unitsAdded: unitsDiff.added.length,
      unitsRemoved: unitsDiff.removed.length,
      unitsChanged: unitsDiff.changed.length,
      errors: checks.filter((c) => c.level === 'error').length,
      warnings: checks.filter((c) => c.level === 'warn').length,
    };
    return {
      planId: id,
      computedAt: new Date().toISOString(),
      effectiveDate: p.effectiveDate,
      summary,
      checks,
      people: affected,
      approvals,
      units: unitsDiff,
      reports,
      inflight: {
        note: '待办由单据状态、权限与数据范围实时派生：生效后按新任职自动重新派发，无需手工转移。进行中的考核周期建议在生效日前归档。',
        byPerson: affected
          .filter((x) => x.moved && x.openTodos.length)
          .map((x) => ({ empNo: x.empNo, name: x.name, todos: x.openTodos })),
        byRole: openUnassigned,
      },
    };
  }

  /** 方案的预演：提交后返回冻结的结果，草稿实时计算。 */
  async impactFor(id: number) {
    const p = await this.planRow(id);
    if (p.status !== 'draft' && p.impact) return { ...(p.impact as object), frozen: true };
    return { ...(await this.impact(id)), frozen: false };
  }

  // ───────── 待办 ─────────

  async pendingFor(user: AuthUser) {
    const rows = await this.db.query<PlanRow>(`${PLAN_SELECT} WHERE status = 'submitted' ORDER BY id`);
    return rows.filter((r) => !this.blockOf(user, r));
  }
  async pendingAll() {
    return this.db.query<PlanRow>(`${PLAN_SELECT} WHERE status = 'submitted' ORDER BY id`);
  }

  // ───────── 内部 ─────────

  private today() {
    return new Date().toISOString().slice(0, 10);
  }

  private async units(version: string): Promise<Unit[]> {
    return this.db.query<Unit>(
      `SELECT code, name, parent_code AS "parentCode", unit_type AS "unitType", tree FROM platform_org.org_units WHERE version_code = $1 ORDER BY sort, code`,
      [version],
    );
  }

  private async positionList() {
    return this.db.query<{ code: string; name: string; dataScope: string; incentiveCode: string | null; roles: string[] }>(
      `SELECT p.code, p.name, p.data_scope AS "dataScope", p.incentive_code AS "incentiveCode",
              coalesce((SELECT array_agg(role_code ORDER BY role_code) FROM platform_org.position_roles r WHERE r.position_code = p.code), '{}') AS roles
         FROM platform_org.positions p WHERE p.status = 'active' ORDER BY p.code`,
    );
  }

  private async mapRows(id: number): Promise<MapRow[]> {
    return this.db.query<MapRow>(
      `SELECT m.employee_id AS "employeeId", e.emp_no AS "empNo", e.name, m.from_position AS "fromPosition", m.from_unit AS "fromUnit",
              m.to_position AS "toPosition", m.to_unit AS "toUnit", m.secondary_units AS "secondaryUnits", m.note
         FROM platform_org.migration_map m JOIN platform_org.employees e ON e.id = m.employee_id
        WHERE m.plan_id = $1 ORDER BY e.emp_no`,
      [id],
    );
  }
}
