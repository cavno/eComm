import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { DbService } from '../db/db.service';
import { AuthUser, hasPermission } from '../identity/permissions';
import { OrgService } from '../org/org.service';
import { DEFAULT_TICKET_SLA, TICKET_SLA, TicketSlaParams } from './ticket.config';

const TZ = 'Asia/Shanghai';
const PERIOD_RE = /^\d{4}-\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_FILE = 10 * 1024 * 1024;
export const TICKET_STATUS: Record<string, string> = {
  open: '待领取',
  assigned: '已指派',
  in_progress: '处理中',
  delivered: '已交付 · 待验收',
  closed: '已验收',
  cancelled: '已取消',
};
const PRIORITIES = ['P1', 'P2', 'P3'] as const;

interface Me {
  employeeId: string | null;
  empNo: string | null;
  name: string;
  positions: string[];
}

interface TicketRow {
  id: number;
  type: string;
  subtype: string | null;
  title: string;
  detail: string | null;
  parentAsin: string | null;
  priority: string;
  requesterId: string | null;
  requesterName: string;
  requesterUser: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  status: string;
  expectedDate: string | null;
  slaDays: number;
  stdHours: number | null;
  dueDate: string;
  reworkCount: number;
  createdAt: Date;
  assignedAt: Date | null;
  deliveredAt: Date | null;
  closedAt: Date | null;
  onTime: boolean | null;
}

const COLS = `t.id::int, t.type, t.subtype, t.title, t.detail, t.parent_asin AS "parentAsin", t.priority, t.requester_id AS "requesterId", t.requester_name AS "requesterName",
  t.requester_user AS "requesterUser", t.assignee_id AS "assigneeId", t.assignee_name AS "assigneeName", t.status, t.expected_date::text AS "expectedDate", t.sla_days AS "slaDays",
  t.std_hours::float8 AS "stdHours", t.due_date::text AS "dueDate", t.rework_count AS "reworkCount", t.created_at AS "createdAt", t.assigned_at AS "assignedAt",
  t.delivered_at AS "deliveredAt", t.closed_at AS "closedAt", t.on_time AS "onTime"`;

/** 任务与工单（平台扩展 X3）：交付型岗位的工作承载，产出准时交付率、返工率、平均周期。 */
@Injectable()
export class TicketService {
  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService,
    private readonly org: OrgService,
    private readonly audit: AuditService,
  ) {}

  /** 当日生效的类型与时限配置；未发布配置时用内置默认值。 */
  async spec(): Promise<{ params: TicketSlaParams; versionId: number | null; source: string }> {
    const today = (await this.db.query<{ d: string }>(`SELECT (now() AT TIME ZONE '${TZ}')::date::text AS d`))[0].d;
    const [v] = await this.config.resolveAll<TicketSlaParams>(TICKET_SLA, today);
    return v ? { params: v.params, versionId: v.versionId, source: `${v.schemeCode} v${v.versionNo}` } : { params: DEFAULT_TICKET_SLA, versionId: null, source: '内置默认' };
  }

  private async me(user: AuthUser): Promise<Me> {
    const ctx = await this.org.contextForUser(user.id);
    return ctx
      ? { employeeId: ctx.employeeId, empNo: ctx.empNo, name: ctx.name, positions: ctx.assignments.map((a) => a.positionCode) }
      : { employeeId: null, empNo: null, name: user.username, positions: [] };
  }

  /** 某类型的可承接人（任职于交付岗位的在职员工）。 */
  async eligible(positions: string[]) {
    return this.db.query<{ id: string; empNo: string; name: string; positionCode: string }>(
      `SELECT DISTINCT ON (e.id) e.id, e.emp_no AS "empNo", e.name, a.position_code AS "positionCode"
         FROM platform_org.employees e JOIN platform_org.assignments a ON a.employee_id = e.id
        WHERE e.status = 'active' AND a.position_code = ANY($1) AND a.valid_from <= current_date AND (a.valid_to IS NULL OR a.valid_to >= current_date)
        ORDER BY e.id, e.emp_no`,
      [positions],
    );
  }

  async types() {
    const { params, source } = await this.spec();
    const out = [];
    for (const [code, t] of Object.entries(params.types)) {
      out.push({ code, name: t.name, process: t.process, slaDays: t.sla_days, stdHours: t.std_hours ?? null, subtypes: t.subtypes ?? [], positions: t.positions, assignees: (await this.eligible(t.positions)).sort((a, b) => a.empNo.localeCompare(b.empNo)) });
    }
    return { source, priorityFactor: params.priority_factor, types: out };
  }

  private canSeeAll(user: AuthUser) {
    return hasPermission(user.permissions, 'platform.ticket.view_all');
  }

  private async row(id: number): Promise<TicketRow> {
    const [t] = await this.db.query<TicketRow>(`SELECT ${COLS} FROM platform_ticket.tickets t WHERE t.id = $1`, [id]);
    if (!t) throw new NotFoundException('需求单不存在');
    return t;
  }

  private isRequester(t: TicketRow, user: AuthUser, me: Me) {
    return t.requesterUser === user.id || (me.employeeId != null && t.requesterId === me.employeeId);
  }

  private async eligibleFor(t: { type: string }, me: Me) {
    const { params } = await this.spec();
    const spec = params.types[t.type];
    return !!spec && me.positions.some((p) => spec.positions.includes(p));
  }

  private async visible(t: TicketRow, user: AuthUser, me: Me) {
    if (this.canSeeAll(user) || this.isRequester(t, user, me) || (me.employeeId && t.assigneeId === me.employeeId)) return true;
    return t.status === 'open' && (await this.eligibleFor(t, me));
  }

  private async event(id: number, action: string, from: string | null, to: string | null, note: string | null, actor: string) {
    await this.db.query(`INSERT INTO platform_ticket.events(ticket_id, action, status_from, status_to, note, actor_name) VALUES ($1,$2,$3,$4,$5,$6)`, [id, action, from, to, note, actor]);
  }

  // ───────── 发起 ─────────
  async create(
    user: AuthUser,
    b: { type: string; subtype?: string; title: string; detail?: string; parentAsin?: string; priority?: string; expectedDate?: string; assigneeEmpNo?: string },
  ) {
    const { params, versionId } = await this.spec();
    const spec = params.types[b?.type];
    if (!spec) throw new BadRequestException(`需求单类型应为 ${Object.keys(params.types).join(' / ')}`);
    if (!b.title?.trim()) throw new BadRequestException('请填写需求标题');
    const priority = (b.priority ?? 'P2') as (typeof PRIORITIES)[number];
    if (!PRIORITIES.includes(priority)) throw new BadRequestException('优先级应为 P1 / P2 / P3');
    if (b.subtype && spec.subtypes?.length && !spec.subtypes.includes(b.subtype)) throw new BadRequestException(`${spec.name} 的子类型应为 ${spec.subtypes.join(' / ')}`);
    if (b.expectedDate && !DATE_RE.test(b.expectedDate)) throw new BadRequestException('期望日期格式应为 YYYY-MM-DD');
    if (b.parentAsin) {
      const [p] = await this.db.query(`SELECT 1 FROM platform_mdm.parent_asins WHERE asin = $1`, [b.parentAsin]);
      if (!p) throw new BadRequestException(`父 ASIN 不存在：${b.parentAsin}`);
    }
    const me = await this.me(user);
    let assignee: { id: string; name: string } | null = null;
    if (b.assigneeEmpNo) {
      const cand = (await this.eligible(spec.positions)).find((e) => e.empNo === b.assigneeEmpNo);
      if (!cand) throw new BadRequestException(`${b.assigneeEmpNo} 不在 ${spec.name} 的交付岗位上`);
      if (cand.id === me.employeeId) throw new BadRequestException('不能把需求单指派给自己（发起人与交付人分离，便于验收）');
      assignee = { id: cand.id, name: cand.name };
    }
    const days = Math.max(1, Math.ceil(spec.sla_days * (params.priority_factor[priority] ?? 1)));
    const [t] = await this.db.query<{ id: number; dueDate: string }>(
      `INSERT INTO platform_ticket.tickets(type, subtype, title, detail, parent_asin, priority, requester_id, requester_name, requester_user, assignee_id, assignee_name, status,
              expected_date, sla_days, std_hours, due_date, assigned_at, config_version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::date,$14,$15, greatest(coalesce($13::date, '-infinity'::date), (now() AT TIME ZONE '${TZ}')::date + $14::int), $16, $17)
       RETURNING id::int, due_date::text AS "dueDate"`,
      [
        b.type, b.subtype || null, b.title.trim(), b.detail?.trim() || null, b.parentAsin || null, priority, me.employeeId, me.name, user.id,
        assignee?.id ?? null, assignee?.name ?? null, assignee ? 'assigned' : 'open', b.expectedDate || null, days, spec.std_hours ?? null,
        assignee ? new Date() : null, versionId,
      ],
    );
    await this.event(t.id, 'created', null, assignee ? 'assigned' : 'open', assignee ? `指派给 ${assignee.name}` : '待领取', me.name);
    return this.detail(user, t.id);
  }

  // ───────── 查询 ─────────
  async list(user: AuthUser, q: { scope?: string; status?: string; type?: string; period?: string }) {
    const me = await this.me(user);
    const { params } = await this.spec();
    const myTypes = Object.entries(params.types).filter(([, t]) => me.positions.some((p) => t.positions.includes(p))).map(([k]) => k);
    const scope = q.scope ?? 'mine';
    if (scope === 'all' && !this.canSeeAll(user)) throw new ForbiddenException('缺少权限：platform.ticket.view_all');
    if (q.period && !PERIOD_RE.test(q.period)) throw new BadRequestException('月份格式应为 YYYY-MM');
    const where: string[] = [];
    const args: unknown[] = [];
    const arg = (v: unknown) => `$${args.push(v)}`;
    if (scope === 'requested') where.push(`(t.requester_user = ${arg(user.id)} OR t.requester_id = ${arg(me.employeeId)})`);
    else if (scope === 'assigned') where.push(`t.assignee_id = ${arg(me.employeeId)}`);
    else if (scope === 'pool') where.push(`t.status = 'open' AND t.type = ANY(${arg(myTypes)})`);
    else if (scope !== 'all')
      where.push(`(t.requester_user = ${arg(user.id)} OR t.requester_id = ${arg(me.employeeId)} OR t.assignee_id = ${arg(me.employeeId)} OR (t.status = 'open' AND t.type = ANY(${arg(myTypes)})))`);
    if (q.status) where.push(`t.status = ${arg(q.status)}`);
    if (q.type) where.push(`t.type = ${arg(q.type)}`);
    if (q.period) where.push(`to_char(t.created_at AT TIME ZONE '${TZ}', 'YYYY-MM') = ${arg(q.period)}`);
    const rows = await this.db.query<TicketRow>(
      `SELECT ${COLS} FROM platform_ticket.tickets t ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY CASE WHEN t.status IN ('closed', 'cancelled') THEN 1 ELSE 0 END, t.due_date, t.id DESC LIMIT 500`,
      args,
    );
    const today = (await this.db.query<{ d: string }>(`SELECT (now() AT TIME ZONE '${TZ}')::date::text AS d`))[0].d;
    return rows.map((t) => this.decorate(t, params, today));
  }

  private decorate(t: TicketRow, params: TicketSlaParams, today: string) {
    const open = !['closed', 'cancelled', 'delivered'].includes(t.status);
    return { ...t, typeName: params.types[t.type]?.name ?? t.type, statusName: TICKET_STATUS[t.status], overdue: open && t.dueDate < today };
  }

  async detail(user: AuthUser, id: number) {
    const t = await this.row(id);
    const me = await this.me(user);
    if (!(await this.visible(t, user, me))) throw new ForbiddenException('无权查看该需求单');
    const { params } = await this.spec();
    const today = (await this.db.query<{ d: string }>(`SELECT (now() AT TIME ZONE '${TZ}')::date::text AS d`))[0].d;
    const deliverables = await this.db.query(
      `SELECT id::int, version, file_name AS "fileName", mime, octet_length(content)::int AS size, link, note, delivered_by AS "deliveredBy", delivered_at AS "deliveredAt",
              verdict, verdict_note AS "verdictNote", verdict_by AS "verdictBy", verdict_at AS "verdictAt"
         FROM platform_ticket.deliverables WHERE ticket_id = $1 ORDER BY version`,
      [id],
    );
    const events = await this.db.query(
      `SELECT action, status_from AS "statusFrom", status_to AS "statusTo", note, actor_name AS "actorName", at FROM platform_ticket.events WHERE ticket_id = $1 ORDER BY id`,
      [id],
    );
    const isAssignee = me.employeeId != null && t.assigneeId === me.employeeId;
    const isReq = this.isRequester(t, user, me);
    const dispatch = hasPermission(user.permissions, 'platform.ticket.dispatch');
    const can = {
      claim: t.status === 'open' && !isReq && (await this.eligibleFor(t, me)),
      assign: ['open', 'assigned', 'in_progress'].includes(t.status) && (dispatch || (isReq && t.status === 'open')),
      start: t.status === 'assigned' && isAssignee,
      deliver: ['assigned', 'in_progress'].includes(t.status) && isAssignee,
      review: t.status === 'delivered' && isReq,
      cancel: !['closed', 'cancelled'].includes(t.status) && (isReq || dispatch),
    };
    const spec = params.types[t.type];
    return {
      ...this.decorate(t, params, today),
      deliverables,
      events,
      can,
      assignees: can.assign && spec ? (await this.eligible(spec.positions)).filter((e) => e.id !== t.requesterId) : [],
    };
  }

  async file(user: AuthUser, id: number, deliverableId: number) {
    const t = await this.row(id);
    if (!(await this.visible(t, user, await this.me(user)))) throw new ForbiddenException('无权查看该需求单');
    const [d] = await this.db.query<{ fileName: string; mime: string | null; content: Buffer | null }>(
      `SELECT file_name AS "fileName", mime, content FROM platform_ticket.deliverables WHERE id = $1 AND ticket_id = $2`,
      [deliverableId, id],
    );
    if (!d?.content) throw new NotFoundException('交付物没有附件');
    return d;
  }

  // ───────── 流转 ─────────
  private async transition(id: number, from: string[], set: string, args: unknown[], to: string) {
    const r = await this.db.query<{ id: number }>(
      `UPDATE platform_ticket.tickets SET ${set}, status = '${to}', updated_at = now() WHERE id = $1 AND status = ANY($2) RETURNING id::int`,
      [id, from, ...args],
    );
    if (!r.length) throw new BadRequestException('需求单状态已变化，请刷新');
  }

  async claim(user: AuthUser, id: number) {
    const t = await this.row(id);
    const me = await this.me(user);
    if (t.status !== 'open') throw new BadRequestException('只能领取待领取的需求单');
    if (!(await this.eligibleFor(t, me)) || !me.employeeId) throw new ForbiddenException('您不在该类型的交付岗位上');
    if (this.isRequester(t, user, me)) throw new BadRequestException('不能领取自己发起的需求单');
    await this.transition(id, ['open'], `assignee_id = $3, assignee_name = $4, assigned_at = now()`, [me.employeeId, me.name], 'in_progress');
    await this.event(id, 'claimed', 'open', 'in_progress', null, me.name);
    return this.detail(user, id);
  }

  async assign(user: AuthUser, id: number, b: { empNo: string; note?: string }) {
    const t = await this.row(id);
    const me = await this.me(user);
    const dispatch = hasPermission(user.permissions, 'platform.ticket.dispatch');
    if (!(dispatch || (this.isRequester(t, user, me) && t.status === 'open'))) throw new ForbiddenException('只有发起人（领取前）或有指派权限的管理者可以指派');
    if (!['open', 'assigned', 'in_progress'].includes(t.status)) throw new BadRequestException('当前状态不能指派');
    const { params } = await this.spec();
    const cand = (await this.eligible(params.types[t.type]?.positions ?? [])).find((e) => e.empNo === b?.empNo);
    if (!cand) throw new BadRequestException(`${b?.empNo ?? '（空）'} 不在该类型的交付岗位上`);
    if (cand.id === t.requesterId) throw new BadRequestException('不能指派给发起人本人');
    await this.transition(id, ['open', 'assigned', 'in_progress'], `assignee_id = $3, assignee_name = $4, assigned_at = now()`, [cand.id, cand.name], 'assigned');
    await this.event(id, t.assigneeId ? 'reassigned' : 'assigned', t.status, 'assigned', `${t.assigneeName ? `${t.assigneeName} → ` : ''}${cand.name}${b.note ? `：${b.note}` : ''}`, me.name);
    return this.detail(user, id);
  }

  async start(user: AuthUser, id: number) {
    const t = await this.row(id);
    const me = await this.me(user);
    if (t.assigneeId !== me.employeeId) throw new ForbiddenException('只有交付人可以开始处理');
    await this.transition(id, ['assigned'], `assigned_at = coalesce(assigned_at, now())`, [], 'in_progress');
    await this.event(id, 'started', 'assigned', 'in_progress', null, me.name);
    return this.detail(user, id);
  }

  async deliver(user: AuthUser, id: number, b: { fileName?: string; content?: string; mime?: string; link?: string; note?: string }) {
    const t = await this.row(id);
    const me = await this.me(user);
    if (t.assigneeId !== me.employeeId) throw new ForbiddenException('只有交付人可以提交交付物');
    if (!['assigned', 'in_progress'].includes(t.status)) throw new BadRequestException('当前状态不能交付');
    let buf: Buffer | null = null;
    if (b?.content) {
      if (!b.fileName) throw new BadRequestException('附件需要文件名');
      buf = Buffer.from(b.content, 'base64');
      if (buf.length > MAX_FILE) throw new BadRequestException('附件不能超过 10 MB，大文件请给出网盘链接');
    }
    if (b?.link && !/^https?:\/\//.test(b.link)) throw new BadRequestException('链接应以 http:// 或 https:// 开头');
    if (!buf && !b?.link) throw new BadRequestException('请上传交付物附件或填写链接');
    const [{ v }] = await this.db.query<{ v: number }>(`SELECT coalesce(max(version), 0)::int + 1 AS v FROM platform_ticket.deliverables WHERE ticket_id = $1`, [id]);
    await this.db.query(
      `INSERT INTO platform_ticket.deliverables(ticket_id, version, file_name, mime, content, link, note, delivered_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, v, buf ? b.fileName : null, buf ? b.mime || null : null, buf, b.link || null, b.note?.trim() || null, me.name],
    );
    await this.transition(id, ['assigned', 'in_progress'], `delivered_at = now()`, [], 'delivered');
    await this.event(id, 'delivered', t.status, 'delivered', `第 ${v} 版${b.note ? `：${b.note}` : ''}`, me.name);
    return this.detail(user, id);
  }

  async review(user: AuthUser, id: number, b: { accept: boolean; note?: string }) {
    const t = await this.row(id);
    const me = await this.me(user);
    if (!this.isRequester(t, user, me)) throw new ForbiddenException('只有发起人可以验收');
    if (t.status !== 'delivered') throw new BadRequestException('只能验收已交付的需求单');
    if (!b?.accept && !b?.note?.trim()) throw new BadRequestException('退回返工需写明修改意见');
    await this.db.query(
      `UPDATE platform_ticket.deliverables SET verdict = $2, verdict_note = $3, verdict_by = $4, verdict_at = now()
        WHERE ticket_id = $1 AND version = (SELECT max(version) FROM platform_ticket.deliverables WHERE ticket_id = $1)`,
      [id, b.accept ? 'accepted' : 'rework', b.note?.trim() || null, me.name],
    );
    if (b.accept) {
      await this.transition(id, ['delivered'], `closed_at = now(), on_time = ((delivered_at AT TIME ZONE '${TZ}')::date <= due_date)`, [], 'closed');
      await this.event(id, 'accepted', 'delivered', 'closed', b.note?.trim() || null, me.name);
    } else {
      await this.transition(id, ['delivered'], `rework_count = rework_count + 1`, [], 'in_progress');
      await this.event(id, 'rework', 'delivered', 'in_progress', b.note!.trim(), me.name);
    }
    return this.detail(user, id);
  }

  async cancel(user: AuthUser, id: number, b: { note?: string }) {
    const t = await this.row(id);
    const me = await this.me(user);
    if (!(this.isRequester(t, user, me) || hasPermission(user.permissions, 'platform.ticket.dispatch'))) throw new ForbiddenException('只有发起人或管理者可以取消');
    if (!b?.note?.trim()) throw new BadRequestException('请写明取消原因');
    await this.transition(id, ['open', 'assigned', 'in_progress', 'delivered'], `closed_at = NULL`, [], 'cancelled');
    await this.event(id, 'cancelled', t.status, 'cancelled', b.note.trim(), me.name);
    await this.audit.record({ action: 'ticket.cancelled', actorId: user.id, actorName: user.username, objectType: 'ticket', objectId: String(id), detail: { note: b.note } });
    return this.detail(user, id);
  }

  // ───────── 统计（交付型岗位 KPI） ─────────
  /** 按交付人统计某月已关闭的需求单（关闭月份归属）与当前积压。 */
  async personStats(period: string) {
    return this.db.query<{
      employeeId: string; empNo: string; name: string; closed: number; onTime: number; reworked: number; reworkTimes: number; avgCycleDays: number | null;
      stdHours: number; reports: number; open: number; overdue: number;
    }>(
      `WITH c AS (
         SELECT assignee_id, count(*)::int AS closed, count(*) FILTER (WHERE on_time)::int AS on_time, count(*) FILTER (WHERE rework_count > 0)::int AS reworked,
                sum(rework_count)::int AS rework_times, round(avg(extract(epoch FROM closed_at - created_at) / 86400)::numeric, 1)::float8 AS cycle,
                coalesce(sum(std_hours), 0)::float8 AS std_hours, count(*) FILTER (WHERE type = 'report')::int AS reports
           FROM platform_ticket.tickets WHERE status = 'closed' AND to_char(closed_at AT TIME ZONE '${TZ}', 'YYYY-MM') = $1 GROUP BY assignee_id),
       o AS (
         SELECT assignee_id, count(*)::int AS open, count(*) FILTER (WHERE due_date < (now() AT TIME ZONE '${TZ}')::date AND status <> 'delivered')::int AS overdue
           FROM platform_ticket.tickets WHERE status IN ('assigned', 'in_progress', 'delivered') GROUP BY assignee_id)
       SELECT e.id AS "employeeId", e.emp_no AS "empNo", e.name, coalesce(c.closed, 0) AS closed, coalesce(c.on_time, 0) AS "onTime", coalesce(c.reworked, 0) AS reworked,
              coalesce(c.rework_times, 0) AS "reworkTimes", c.cycle AS "avgCycleDays", coalesce(c.std_hours, 0) AS "stdHours", coalesce(c.reports, 0) AS reports,
              coalesce(o.open, 0) AS open, coalesce(o.overdue, 0) AS overdue
         FROM platform_org.employees e LEFT JOIN c ON c.assignee_id = e.id LEFT JOIN o ON o.assignee_id = e.id
        WHERE c.assignee_id IS NOT NULL OR o.assignee_id IS NOT NULL ORDER BY e.emp_no`,
      [period],
    );
  }

  async stats(user: AuthUser, period: string) {
    if (!PERIOD_RE.test(period ?? '')) throw new BadRequestException('月份格式应为 YYYY-MM');
    const me = await this.me(user);
    const all = this.canSeeAll(user);
    const people = (await this.personStats(period))
      .filter((p) => all || p.employeeId === me.employeeId)
      .map((p) => ({ ...p, onTimeRate: p.closed ? p.onTime / p.closed : null, reworkRate: p.closed ? p.reworked / p.closed : null }));
    const { params } = await this.spec();
    const byType = all
      ? (
          await this.db.query<{ type: string; created: number; closed: number; onTime: number; reworked: number; avgCycleDays: number | null }>(
            `SELECT type, count(*) FILTER (WHERE to_char(created_at AT TIME ZONE '${TZ}', 'YYYY-MM') = $1)::int AS created,
                    count(*) FILTER (WHERE status = 'closed' AND to_char(closed_at AT TIME ZONE '${TZ}', 'YYYY-MM') = $1)::int AS closed,
                    count(*) FILTER (WHERE on_time AND to_char(closed_at AT TIME ZONE '${TZ}', 'YYYY-MM') = $1)::int AS "onTime",
                    count(*) FILTER (WHERE rework_count > 0 AND status = 'closed' AND to_char(closed_at AT TIME ZONE '${TZ}', 'YYYY-MM') = $1)::int AS reworked,
                    round(avg(extract(epoch FROM closed_at - created_at) / 86400) FILTER (WHERE status = 'closed' AND to_char(closed_at AT TIME ZONE '${TZ}', 'YYYY-MM') = $1)::numeric, 1)::float8 AS "avgCycleDays"
               FROM platform_ticket.tickets GROUP BY type ORDER BY type`,
            [period],
          )
        ).map((r) => ({ ...r, typeName: params.types[r.type]?.name ?? r.type, onTimeRate: r.closed ? r.onTime / r.closed : null, reworkRate: r.closed ? r.reworked / r.closed : null }))
      : [];
    const periods = (
      await this.db.query<{ p: string }>(`SELECT DISTINCT to_char(created_at AT TIME ZONE '${TZ}', 'YYYY-MM') AS p FROM platform_ticket.tickets ORDER BY 1 DESC`)
    ).map((r) => r.p);
    return { period, periods, people, byType };
  }

  /** 绩效专项指标（类型“任务工单”）：按交付人工号。 */
  async kpiInputs(period: string) {
    return (await this.personStats(period))
      .filter((p) => p.closed > 0)
      .map((p) => ({
        type: '任务工单',
        subject: p.empNo,
        metrics: {
          完成单数: p.closed,
          交付准时率: p.onTime / p.closed,
          返工率: p.reworked / p.closed,
          平均周期天数: p.avgCycleDays ?? 0,
          标准工时: p.stdHours,
          固化报表数: p.reports,
        },
      }));
  }
}
