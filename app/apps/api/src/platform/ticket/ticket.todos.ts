import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigRegistry } from '../config/config.registry';
import { DbService } from '../db/db.service';
import { TodoProvider, TodoRegistry } from '../todo/todo.registry';
import { TICKET_SLA, validateTicketSla } from './ticket.config';
import { TicketService } from './ticket.service';

const due = (d: string) => `${d}T23:59:59+08:00`;

/** 工单待办：可领取（本人交付岗位的待领取单）、待交付（本人承接，截止日 = 应交付日）、待验收（本人发起的已交付单）。 */
export function ticketTodos(db: DbService, tickets: TicketService): TodoProvider[] {
  return [
    {
      kind: 'ticket_claim',
      name: '需求单待领取',
      module: 'platform.ticket',
      slaDays: 1,
      async mine(ctx) {
        if (!ctx.employeeId) return [];
        const { params } = await tickets.spec();
        const pos = (await db.query<{ p: string }>(
          `SELECT position_code AS p FROM platform_org.assignments WHERE employee_id = $1 AND valid_from <= current_date AND (valid_to IS NULL OR valid_to >= current_date)`,
          [ctx.employeeId],
        )).map((r) => r.p);
        const types = Object.entries(params.types).filter(([, t]) => t.positions.some((p) => pos.includes(p))).map(([k]) => k);
        if (!types.length) return [];
        const rows = await db.query<{ id: number; title: string; typeName: string; requester: string; requesterId: string | null; createdAt: Date; dueDate: string }>(
          `SELECT id::int, title, type AS "typeName", requester_name AS requester, requester_id AS "requesterId", created_at AS "createdAt", due_date::text AS "dueDate"
             FROM platform_ticket.tickets WHERE status = 'open' AND type = ANY($1) ORDER BY due_date`,
          [types],
        );
        return rows
          .filter((r) => r.requesterId !== ctx.employeeId)
          .map((r) => ({ ref: `ticket_claim:${r.id}`, title: `领取需求单：${r.title}`, detail: `${params.types[r.typeName]?.name ?? r.typeName} · 发起人 ${r.requester} · 应交付 ${r.dueDate}`, route: `/tickets?id=${r.id}`, createdAt: r.createdAt }));
      },
      async open() {
        const rows = await db.query<{ createdAt: Date }>(`SELECT created_at AS "createdAt" FROM platform_ticket.tickets WHERE status = 'open'`);
        return rows.map((r) => ({ createdAt: r.createdAt, assigneeLabel: '交付岗位（待领取）' }));
      },
      completed: (since) => db.query(`SELECT created_at AS "startedAt", assigned_at AS "endedAt" FROM platform_ticket.tickets WHERE assigned_at >= $1`, [since]),
    },
    {
      kind: 'ticket_work',
      name: '需求单待交付',
      module: 'platform.ticket',
      slaDays: 5,
      async mine(ctx) {
        if (!ctx.employeeId) return [];
        const rows = await db.query<{ id: number; title: string; status: string; requester: string; reworkCount: number; assignedAt: Date | null; createdAt: Date; dueDate: string }>(
          `SELECT id::int, title, status, requester_name AS requester, rework_count AS "reworkCount", assigned_at AS "assignedAt", created_at AS "createdAt", due_date::text AS "dueDate"
             FROM platform_ticket.tickets WHERE assignee_id = $1 AND status IN ('assigned', 'in_progress') ORDER BY due_date`,
          [ctx.employeeId],
        );
        return rows.map((r) => ({
          ref: `ticket_work:${r.id}`,
          title: `${r.reworkCount ? '返工' : r.status === 'assigned' ? '开始处理' : '交付'}需求单：${r.title}`,
          detail: `发起人 ${r.requester}${r.reworkCount ? ` · 已返工 ${r.reworkCount} 次` : ''}`,
          route: `/tickets?id=${r.id}`,
          createdAt: r.assignedAt ?? r.createdAt,
          dueAt: due(r.dueDate),
        }));
      },
      async open() {
        const rows = await db.query<{ assignedAt: Date; assigneeId: string }>(
          `SELECT coalesce(assigned_at, created_at) AS "assignedAt", assignee_id AS "assigneeId" FROM platform_ticket.tickets WHERE status IN ('assigned', 'in_progress')`,
        );
        return rows.map((r) => ({ createdAt: r.assignedAt, assigneeEmployeeId: r.assigneeId, assigneeLabel: '需求单交付人' }));
      },
      completed: (since) => db.query(`SELECT coalesce(assigned_at, created_at) AS "startedAt", delivered_at AS "endedAt" FROM platform_ticket.tickets WHERE delivered_at >= $1`, [since]),
    },
    {
      kind: 'ticket_review',
      name: '需求单待验收',
      module: 'platform.ticket',
      slaDays: 2,
      async mine(ctx) {
        const rows = await db.query<{ id: number; title: string; assignee: string; deliveredAt: Date }>(
          `SELECT id::int, title, assignee_name AS assignee, delivered_at AS "deliveredAt" FROM platform_ticket.tickets
            WHERE status = 'delivered' AND (requester_user = $1 OR ($2::uuid IS NOT NULL AND requester_id = $2)) ORDER BY delivered_at`,
          [ctx.user.id, ctx.employeeId],
        );
        return rows.map((r) => ({ ref: `ticket_review:${r.id}`, title: `验收需求单：${r.title}`, detail: `交付人 ${r.assignee}`, route: `/tickets?id=${r.id}`, createdAt: r.deliveredAt }));
      },
      async open() {
        const rows = await db.query<{ deliveredAt: Date; requesterId: string | null }>(
          `SELECT delivered_at AS "deliveredAt", requester_id AS "requesterId" FROM platform_ticket.tickets WHERE status = 'delivered'`,
        );
        return rows.map((r) => ({ createdAt: r.deliveredAt, assigneeEmployeeId: r.requesterId, assigneeLabel: '需求单发起人（验收）' }));
      },
      completed: (since) =>
        db.query(
          `SELECT d.delivered_at AS "startedAt", d.verdict_at AS "endedAt" FROM platform_ticket.deliverables d WHERE d.verdict_at >= $1`,
          [since],
        ),
    },
  ];
}

@Injectable()
export class TicketSetup implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly todos: TodoRegistry,
    private readonly tickets: TicketService,
    private readonly configTypes: ConfigRegistry,
  ) {}
  onModuleInit() {
    this.configTypes.register({
      code: TICKET_SLA,
      name: '需求单类型与时限',
      module: 'platform.ticket',
      description: '需求单类型、可承接岗位、时限（天）与标准工时、优先级系数；准时交付率按“交付日 ≤ 应交付日”计算',
      lockByPeriod: false,
      validate: validateTicketSla,
    });
    this.todos.register(...ticketTodos(this.db, this.tickets));
  }
}
