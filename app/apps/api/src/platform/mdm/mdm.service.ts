import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DbService } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { AuthUser, hasPermission } from '../identity/permissions';
import { OrgService } from '../org/org.service';

export interface OwnershipInput {
  objectType: 'shop' | 'parent_asin' | 'asin' | 'msku';
  objectId: string;
  role: string;
  empNo: string;
  ratio: number;
  validFrom: string;
  validTo?: string | null;
  reason?: string;
}

export interface HandoverInput {
  objectType: OwnershipInput['objectType'];
  objectId: string;
  role: string;
  fromEmpNo: string;
  toEmpNo: string;
  /** 交接日：交接日前归旧负责人，交接日起归新负责人（v1.0 §17.2.2 默认“按日拆分”） */
  date: string;
  reason?: string;
}

/** 数据范围：all = 全部；否则 = 本人当前负责的对象 ∪ 所在部门（含下级）的对象。 */
export interface Scope {
  all: boolean;
  employeeId: string | null;
  units: string[];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

@Injectable()
export class MdmService {
  constructor(
    private readonly db: DbService,
    private readonly org: OrgService,
    private readonly audit: AuditService,
  ) {}

  async scopeFor(user: AuthUser, viewAllPermission = 'platform.mdm.view_all'): Promise<Scope> {
    if (hasPermission(user.permissions, viewAllPermission)) return { all: true, employeeId: null, units: [] };
    const ctx = await this.org.contextForUser(user.id);
    if (!ctx) return { all: false, employeeId: null, units: [] };
    if (ctx.assignments.some((a) => a.dataScope === 'all')) return { all: true, employeeId: ctx.employeeId, units: [] };
    const deptUnits = ctx.assignments.filter((a) => a.dataScope === 'dept').map((a) => a.unitCode);
    return { all: false, employeeId: ctx.employeeId, units: await this.org.unitSubtree(deptUnits) };
  }

  /**
   * 数据范围内的父 ASIN（null = 全部）：全量 / 部门子树（父 ASIN 所属事业部）/ 本人当前的归属。
   * 与指标看板同一口径，供各业务模块按父 ASIN 过滤（客服 Review 主题、Listing 变更日志等）。
   */
  async parentsInScope(user: AuthUser, viewAllPermission = 'platform.metrics.view_all'): Promise<Set<string> | null> {
    const scope = await this.scopeFor(user, viewAllPermission);
    if (scope.all) return null;
    const rows = await this.db.query<{ asin: string }>(
      `SELECT p.asin FROM platform_mdm.parent_asins p
        WHERE p.bu_unit = ANY($1)
           OR EXISTS (SELECT 1 FROM platform_mdm.ownerships o WHERE o.object_type = 'parent_asin' AND o.object_id = p.asin AND o.employee_id = $2
                       AND o.valid_from <= current_date AND (o.valid_to IS NULL OR o.valid_to >= current_date))`,
      [scope.units, scope.employeeId],
    );
    return new Set(rows.map((r) => r.asin));
  }

  /** 父 ASIN 主数据（名称、类目、所属事业部）。 */
  async parentList() {
    return this.db.query<{ asin: string; name: string; category: string | null; buUnit: string | null }>(
      `SELECT asin, name, category, bu_unit AS "buUnit" FROM platform_mdm.parent_asins ORDER BY asin`,
    );
  }

  async shops() {
    return this.db.query(`SELECT code, name, marketplace, bu_unit AS "buUnit" FROM platform_mdm.shops ORDER BY code`);
  }

  async parentAsins(user: AuthUser, on?: string) {
    const scope = await this.scopeFor(user);
    const day = on && DATE_RE.test(on) ? on : new Date().toISOString().slice(0, 10);
    const rows = await this.db.query<{ asin: string; name: string; category: string; shopCode: string; buUnit: string; listings: number }>(
      `SELECT p.asin, p.name, p.category, p.shop_code AS "shopCode", p.bu_unit AS "buUnit",
              (SELECT count(*)::int FROM platform_mdm.listings l WHERE l.parent_asin = p.asin) AS listings
         FROM platform_mdm.parent_asins p
        WHERE $1::boolean
           OR p.bu_unit = ANY($2)
           OR EXISTS (SELECT 1 FROM platform_mdm.ownerships o
                       WHERE o.object_type = 'parent_asin' AND o.object_id = p.asin AND o.employee_id = $3
                         AND o.valid_from <= $4::date AND (o.valid_to IS NULL OR o.valid_to >= $4::date))
        ORDER BY p.asin`,
      [scope.all, scope.units, scope.employeeId, day],
    );
    const owners = await this.db.query<{ objectId: string; role: string; employeeId: string; ratio: string }>(
      `SELECT object_id AS "objectId", role_code AS role, employee_id AS "employeeId", ratio::text
         FROM platform_mdm.ownerships o JOIN platform_mdm.ownership_roles r ON r.code = o.role_code
        WHERE object_type = 'parent_asin' AND object_id = ANY($1)
          AND valid_from <= $2::date AND (valid_to IS NULL OR valid_to >= $2::date)
        ORDER BY r.sort`,
      [rows.map((r) => r.asin), day],
    );
    const names = await this.org.employeeNames([...new Set(owners.map((o) => o.employeeId))]);
    return rows.map((r) => ({
      ...r,
      owners: owners
        .filter((o) => o.objectId === r.asin)
        .map((o) => ({ role: o.role, empNo: names.get(o.employeeId)?.empNo, name: names.get(o.employeeId)?.name, ratio: Number(o.ratio) })),
    }));
  }

  /** 父 ASIN 上架月份（生命周期阶段的起点）；未登记时取最早的责任归属生效月。 */
  async launchMonths(): Promise<Map<string, string>> {
    const rows = await this.db.query<{ asin: string; launch: string | null }>(
      `SELECT p.asin, coalesce(p.launch_month,
              (SELECT to_char(min(o.valid_from), 'YYYY-MM') FROM platform_mdm.ownerships o
                WHERE o.object_type = 'parent_asin' AND o.object_id = p.asin)) AS launch
         FROM platform_mdm.parent_asins p`,
    );
    return new Map(rows.filter((r) => r.launch).map((r) => [r.asin, r.launch!]));
  }

  /** 父 ASIN 层的全部责任归属区间（含历史），供业绩归属按日计算。 */
  async parentOwnershipSpans() {
    const rows = await this.db.query<{ parentAsin: string; role: string; employeeId: string; ratio: string; validFrom: string; validTo: string | null }>(
      `SELECT object_id AS "parentAsin", role_code AS role, employee_id AS "employeeId", ratio::text,
              valid_from::text AS "validFrom", valid_to::text AS "validTo"
         FROM platform_mdm.ownerships WHERE object_type = 'parent_asin' ORDER BY object_id, role_code, valid_from`,
    );
    return rows.map((r) => ({ ...r, ratio: Number(r.ratio) }));
  }

  async listings(parentAsin?: string) {
    return this.db.query(
      `SELECT msku, shop_code AS "shopCode", asin, parent_asin AS "parentAsin", sku, name
         FROM platform_mdm.listings WHERE ($1::text IS NULL OR parent_asin = $1) ORDER BY shop_code, msku`,
      [parentAsin ?? null],
    );
  }

  /** SKU → SPU 映射（产品树），供分析按款汇总。 */
  async skuSpus() {
    return this.db.query<{ sku: string; spuCode: string | null; spuName: string | null }>(
      `SELECT k.sku, k.spu_code AS "spuCode", s.name AS "spuName" FROM platform_mdm.skus k LEFT JOIN platform_mdm.spus s ON s.code = k.spu_code`,
    );
  }

  async roles() {
    return this.db.query(`SELECT code, name FROM platform_mdm.ownership_roles ORDER BY sort`);
  }

  /** 责任归属历史（含已结束的记录），用于核对交接。 */
  async ownerships(objectType: string, objectId: string) {
    const rows = await this.db.query<{ id: string; role: string; employeeId: string; ratio: string; validFrom: string; validTo: string | null; reason: string | null }>(
      `SELECT id, role_code AS role, employee_id AS "employeeId", ratio::text, valid_from::text AS "validFrom", valid_to::text AS "validTo", reason
         FROM platform_mdm.ownerships WHERE object_type = $1 AND object_id = $2 ORDER BY role_code, valid_from`,
      [objectType, objectId],
    );
    const names = await this.org.employeeNames([...new Set(rows.map((r) => r.employeeId))]);
    return rows.map(({ employeeId, ratio, ...r }) => ({ ...r, ratio: Number(ratio), empNo: names.get(employeeId)?.empNo, name: names.get(employeeId)?.name }));
  }

  /** 校验：同一对象、同一角色、任一时点的比例合计不得超过 100%。 */
  private async assertRatio(c: PoolClient, i: { objectType: string; objectId: string; role: string; ratio: number; validFrom: string; validTo: string | null }, excludeId?: string) {
    const { rows } = await c.query<{ max: string | null }>(
      `WITH overlapping AS (
         SELECT valid_from, coalesce(valid_to, 'infinity'::date) AS valid_to, ratio FROM platform_mdm.ownerships
          WHERE object_type = $1 AND object_id = $2 AND role_code = $3 AND ($6::bigint IS NULL OR id <> $6)
            AND valid_from <= coalesce($5::date, 'infinity'::date) AND coalesce(valid_to, 'infinity'::date) >= $4::date),
       points AS (SELECT greatest(valid_from, $4::date) AS d FROM overlapping UNION SELECT $4::date)
       SELECT max((SELECT coalesce(sum(o.ratio), 0) FROM overlapping o WHERE o.valid_from <= p.d AND o.valid_to >= p.d))::text AS max FROM points p`,
      [i.objectType, i.objectId, i.role, i.validFrom, i.validTo, excludeId ?? null],
    );
    const existing = Number(rows[0]?.max ?? 0);
    if (existing + i.ratio > 1.0000001) {
      throw new BadRequestException(`比例超出：${i.objectId} 的“${i.role}”在该期间已分配 ${(existing * 100).toFixed(0)}%，再加 ${(i.ratio * 100).toFixed(0)}% 超过 100%`);
    }
  }

  private validate(i: { objectType: string; validFrom: string; validTo?: string | null; ratio?: number }) {
    if (!['shop', 'parent_asin', 'asin', 'msku'].includes(i.objectType)) throw new BadRequestException('对象类型无效');
    if (!DATE_RE.test(i.validFrom)) throw new BadRequestException('生效日期格式应为 YYYY-MM-DD');
    if (i.validTo && (!DATE_RE.test(i.validTo) || i.validTo < i.validFrom)) throw new BadRequestException('失效日期无效');
    if (i.ratio !== undefined && !(i.ratio > 0 && i.ratio <= 1)) throw new BadRequestException('比例应在 (0, 1] 之间');
  }

  async createOwnership(i: OwnershipInput, actor: AuthUser) {
    this.validate(i);
    const emp = await this.org.employeeByNo(i.empNo);
    if (!emp) throw new NotFoundException(`员工不存在：${i.empNo}`);
    const id = await this.db.tx(async (c) => {
      const role = await c.query(`SELECT 1 FROM platform_mdm.ownership_roles WHERE code = $1`, [i.role]);
      if (!role.rowCount) throw new BadRequestException(`归属角色不存在：${i.role}`);
      await this.assertRatio(c, { ...i, validTo: i.validTo ?? null });
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO platform_mdm.ownerships(object_type, object_id, role_code, employee_id, ratio, valid_from, valid_to, reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [i.objectType, i.objectId, i.role, emp.id, i.ratio, i.validFrom, i.validTo ?? null, i.reason ?? null],
      );
      return rows[0].id;
    });
    await this.audit.record({ action: 'mdm.ownership_created', actorId: actor.id, actorName: actor.username, objectType: i.objectType, objectId: i.objectId, detail: { ...i } });
    return { id };
  }

  /** 交接：结束旧负责人的记录（交接日前一天），从交接日起为新负责人建立同比例记录。 */
  async handover(i: HandoverInput, actor: AuthUser) {
    this.validate({ objectType: i.objectType, validFrom: i.date });
    const [from, to] = await Promise.all([this.org.employeeByNo(i.fromEmpNo), this.org.employeeByNo(i.toEmpNo)]);
    if (!from || !to) throw new NotFoundException('交出人或接收人不存在');
    if (from.id === to.id) throw new BadRequestException('交出人与接收人相同');
    const result = await this.db.tx(async (c) => {
      const { rows } = await c.query<{ id: string; ratio: string; validFrom: string; validTo: string | null }>(
        `SELECT id, ratio::text, valid_from::text AS "validFrom", valid_to::text AS "validTo" FROM platform_mdm.ownerships
          WHERE object_type = $1 AND object_id = $2 AND role_code = $3 AND employee_id = $4
            AND valid_from <= $5::date AND (valid_to IS NULL OR valid_to >= $5::date) FOR UPDATE`,
        [i.objectType, i.objectId, i.role, from.id, i.date],
      );
      const cur = rows[0];
      if (!cur) throw new BadRequestException('交出人在交接日没有该对象的有效归属');
      if (cur.validFrom >= i.date) throw new BadRequestException('交接日必须晚于原归属的生效日');
      await c.query(`UPDATE platform_mdm.ownerships SET valid_to = $2::date - 1 WHERE id = $1`, [cur.id, i.date]);
      const { rows: created } = await c.query<{ id: string }>(
        `INSERT INTO platform_mdm.ownerships(object_type, object_id, role_code, employee_id, ratio, valid_from, valid_to, reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [i.objectType, i.objectId, i.role, to.id, cur.ratio, i.date, cur.validTo, i.reason ?? '交接'],
      );
      return { closedId: cur.id, createdId: created[0].id };
    });
    await this.audit.record({ action: 'mdm.ownership_handover', actorId: actor.id, actorName: actor.username, objectType: i.objectType, objectId: i.objectId, detail: { ...i } });
    return result;
  }
}
