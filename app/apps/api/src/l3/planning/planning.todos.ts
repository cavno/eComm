import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { TodoProvider, TodoRegistry } from '../../platform/todo/todo.registry';
import { BreakdownService } from './breakdown.service';

/** 目标待办：负责人确认当前版本目标（含异议已答复待重新确认）、管理者答复目标异议。 */
export function planningTodos(db: DbService, breakdown: BreakdownService): TodoProvider[] {
  // 当前版本的落点按版本缓存（版本发布后不变；归属规则变化时随新版本重新计算）
  let cache: { version: string; at: number; people: Set<string> } | null = null;
  const people = async (version: string) => {
    if (!cache || cache.version !== version || Date.now() - cache.at > 60_000) cache = { version, at: Date.now(), people: await breakdown.peopleOf(version) };
    return cache.people;
  };
  const versionCreatedAt = async (version: string) =>
    (await db.query<{ at: Date }>(`SELECT min(created_at) AS at FROM l3_planning.targets WHERE scope = $1`, [version]))[0]?.at ?? null;

  return [
    {
      kind: 'target_confirm',
      name: '目标确认',
      module: 'l3.planning',
      slaDays: 5,
      async mine(ctx) {
        if (!ctx.employeeId || !ctx.has('l3.planning.view')) return [];
        const version = await breakdown.currentVersion();
        if (!version || !(await people(version)).has(ctx.employeeId)) return [];
        const [c] = await db.query<{ status: string; reply: string | null; repliedAt: Date | null }>(
          `SELECT status, reply, replied_at AS "repliedAt" FROM l3_planning.confirmations WHERE version = $1 AND employee_id = $2`,
          [version, ctx.employeeId],
        );
        if (c && c.status !== 'answered') return [];
        return [
          {
            ref: `target_confirm:${version}`,
            title: c ? `目标异议已答复，请重新确认 ${version}` : `确认本人目标（${version}）`,
            detail: c?.reply ? `答复：${c.reply}` : '查看落到您名下的父 ASIN × 月目标，确认或提出异议',
            route: `/planning/breakdown?version=${encodeURIComponent(version)}`,
            createdAt: c?.repliedAt ?? (await versionCreatedAt(version)),
          },
        ];
      },
      async open() {
        const version = await breakdown.currentVersion();
        if (!version) return [];
        const done = new Set(
          (await db.query<{ employeeId: string }>(`SELECT employee_id AS "employeeId" FROM l3_planning.confirmations WHERE version = $1 AND status <> 'answered'`, [version])).map(
            (r) => r.employeeId,
          ),
        );
        const at = await versionCreatedAt(version);
        return [...(await people(version))].filter((e) => !done.has(e)).map((e) => ({ createdAt: at, assigneeEmployeeId: e, assigneeLabel: '目标负责人' }));
      },
      completed: (since) =>
        db.query(
          `SELECT (SELECT min(t.created_at) FROM l3_planning.targets t WHERE t.scope = c.version) AS "startedAt", c.updated_at AS "endedAt"
             FROM l3_planning.confirmations c WHERE c.status = 'confirmed' AND c.updated_at >= $1`,
          [since],
        ),
    },
    {
      kind: 'target_dispute',
      name: '目标异议答复',
      module: 'l3.planning',
      slaDays: 3,
      async mine(ctx) {
        if (!ctx.has('l3.planning.manage')) return [];
        const rows = await db.query<{ id: number; version: string; employeeId: string; empName: string; note: string | null; updatedAt: Date }>(
          `SELECT id::int, version, employee_id AS "employeeId", emp_name AS "empName", note, updated_at AS "updatedAt"
             FROM l3_planning.confirmations WHERE status = 'disputed' ORDER BY updated_at`,
        );
        return rows
          .filter((r) => r.employeeId !== ctx.employeeId && (!ctx.visibleEmployees || ctx.visibleEmployees.has(r.employeeId)))
          .map((r) => ({
            ref: `target_dispute:${r.id}`,
            title: `答复 ${r.empName} 的目标异议（${r.version}）`,
            detail: r.note ?? undefined,
            route: `/planning/breakdown?version=${encodeURIComponent(r.version)}&dispute=${r.id}`,
            createdAt: r.updatedAt,
          }));
      },
      async open() {
        const rows = await db.query<{ updatedAt: Date }>(`SELECT updated_at AS "updatedAt" FROM l3_planning.confirmations WHERE status = 'disputed'`);
        return rows.map((r) => ({ createdAt: r.updatedAt, assigneeLabel: '计划/运营管理者' }));
      },
      completed: (since) => db.query(`SELECT created_at AS "startedAt", replied_at AS "endedAt" FROM l3_planning.confirmations WHERE replied_at >= $1`, [since]),
    },
  ];
}

@Injectable()
export class PlanningTodos implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly todos: TodoRegistry,
    private readonly breakdown: BreakdownService,
  ) {}
  onModuleInit() {
    this.todos.register(...planningTodos(this.db, this.breakdown));
  }
}
