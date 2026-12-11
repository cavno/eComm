import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { TodoProvider, TodoRegistry } from '../../platform/todo/todo.registry';

/** 复盘待办：本人行动项（截止日即待办截止日）、已完成待验收（验收人≠责任人）、复盘包草稿待发布。 */
export function reviewTodos(db: DbService): TodoProvider[] {
  return [
    {
      kind: 'review_action',
      name: '行动项',
      module: 'l3.review',
      slaDays: 14,
      async mine(ctx) {
        if (!ctx.employeeId) return [];
        const rows = await db.query<{ id: number; period: string; title: string; status: string; dueDate: string; createdAt: Date }>(
          `SELECT id::int, period, title, status, due_date::text AS "dueDate", created_at AS "createdAt" FROM l3_review.actions
            WHERE owner_id = $1 AND status IN ('open', 'in_progress') ORDER BY due_date`,
          [ctx.employeeId],
        );
        return rows.map((r) => ({
          ref: `review_action:${r.id}`,
          title: r.title,
          detail: `${r.period} 复盘 · ${r.status === 'open' ? '未开始' : '进行中'}`,
          route: `/review/actions?id=${r.id}`,
          createdAt: r.createdAt,
          dueAt: `${r.dueDate}T23:59:59+08:00`,
        }));
      },
      async open() {
        const rows = await db.query<{ createdAt: Date; ownerId: string }>(
          `SELECT created_at AS "createdAt", owner_id AS "ownerId" FROM l3_review.actions WHERE status IN ('open', 'in_progress')`,
        );
        return rows.map((r) => ({ createdAt: r.createdAt, assigneeEmployeeId: r.ownerId, assigneeLabel: '行动项责任人' }));
      },
      completed: (since) => db.query(`SELECT created_at AS "startedAt", done_at AS "endedAt" FROM l3_review.actions WHERE done_at >= $1`, [since]),
    },
    {
      kind: 'review_action_verify',
      name: '行动项验收',
      module: 'l3.review',
      slaDays: 7,
      async mine(ctx) {
        if (!ctx.has('l3.review.manage')) return [];
        const rows = await db.query<{ id: number; title: string; ownerId: string; ownerName: string; doneAt: Date }>(
          `SELECT id::int, title, owner_id AS "ownerId", owner_name AS "ownerName", done_at AS "doneAt" FROM l3_review.actions WHERE status = 'done' ORDER BY done_at`,
        );
        return rows
          .filter((r) => r.ownerId !== ctx.employeeId)
          .map((r) => ({ ref: `review_verify:${r.id}`, title: `验收行动项：${r.title}`, detail: `责任人 ${r.ownerName}`, route: `/review/actions?id=${r.id}`, createdAt: r.doneAt }));
      },
      async open() {
        const rows = await db.query<{ doneAt: Date }>(`SELECT done_at AS "doneAt" FROM l3_review.actions WHERE status = 'done'`);
        return rows.map((r) => ({ createdAt: r.doneAt, assigneeLabel: '复盘组织者（验收）' }));
      },
      completed: (since) => db.query(`SELECT done_at AS "startedAt", verified_at AS "endedAt" FROM l3_review.actions WHERE verified_at >= $1 AND done_at IS NOT NULL`, [since]),
    },
    {
      kind: 'review_pack_publish',
      name: '复盘包发布',
      module: 'l3.review',
      slaDays: 5,
      async mine(ctx) {
        if (!ctx.has('l3.review.manage')) return [];
        const rows = await db.query<{ id: number; period: string; generatedAt: Date }>(
          `SELECT id::int, period, generated_at AS "generatedAt" FROM l3_review.packs WHERE status = 'draft' ORDER BY period`,
        );
        return rows.map((r) => ({ ref: `review_pack:${r.id}`, title: `撰写结论并发布 ${r.period} 月度复盘包`, route: `/review/packs?id=${r.id}`, createdAt: r.generatedAt }));
      },
      async open() {
        const rows = await db.query<{ generatedAt: Date }>(`SELECT generated_at AS "generatedAt" FROM l3_review.packs WHERE status = 'draft'`);
        return rows.map((r) => ({ createdAt: r.generatedAt, assigneeLabel: '复盘组织者' }));
      },
      completed: (since) => db.query(`SELECT generated_at AS "startedAt", published_at AS "endedAt" FROM l3_review.packs WHERE published_at >= $1`, [since]),
    },
  ];
}

@Injectable()
export class ReviewTodos implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly todos: TodoRegistry,
  ) {}
  onModuleInit() {
    this.todos.register(...reviewTodos(this.db));
  }
}
