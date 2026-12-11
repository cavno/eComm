import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { TodoProvider, TodoRegistry } from '../../platform/todo/todo.registry';

const route = (period: string, id?: number) => `/performance/appraisal?period=${period}${id ? `&id=${id}` : ''}`;

/** 绩效待办：自评、上级评分（所辖范围，不评自己）、发布、结果确认 / 申诉、申诉处理。 */
export function performanceTodos(db: DbService): TodoProvider[] {
  return [
    {
      kind: 'appraisal_self',
      name: '绩效自评',
      module: 'l3.performance',
      slaDays: 5,
      async mine(ctx) {
        if (!ctx.employeeId) return [];
        const rows = await db.query<{ id: number; period: string; scheme: string; createdAt: Date }>(
          `SELECT id::int, period, scheme_code AS scheme, created_at AS "createdAt" FROM l3_performance.appraisals
            WHERE status = 'scoring' AND self_at IS NULL AND employee_id = $1 ORDER BY period`,
          [ctx.employeeId],
        );
        return rows.map((r) => ({ ref: `appraisal_self:${r.id}`, title: `填写 ${r.period} 绩效自评`, detail: r.scheme, route: route(r.period, r.id), createdAt: r.createdAt }));
      },
      async open() {
        const rows = await db.query<{ createdAt: Date; employeeId: string }>(
          `SELECT created_at AS "createdAt", employee_id AS "employeeId" FROM l3_performance.appraisals WHERE status = 'scoring' AND self_at IS NULL`,
        );
        return rows.map((r) => ({ createdAt: r.createdAt, assigneeEmployeeId: r.employeeId, assigneeLabel: '员工本人' }));
      },
      completed: (since) => db.query(`SELECT created_at AS "startedAt", self_at AS "endedAt" FROM l3_performance.appraisals WHERE self_at >= $1`, [since]),
    },
    {
      kind: 'appraisal_review',
      name: '绩效评分',
      module: 'l3.performance',
      slaDays: 5,
      async mine(ctx) {
        const manage = ctx.has('l3.performance.manage');
        if (!manage && !ctx.has('l3.performance.score')) return [];
        const all = manage || ctx.has('l3.performance.view_all');
        const rows = await db.query<{ id: number; period: string; employeeId: string; name: string; pending: number; createdAt: Date }>(
          `SELECT a.id::int, a.period, a.employee_id AS "employeeId", a.emp_name AS name, a.created_at AS "createdAt",
                  (SELECT count(*)::int FROM l3_performance.appraisal_items i WHERE i.appraisal_id = a.id AND i.score IS NULL) AS pending
             FROM l3_performance.appraisals a WHERE a.status = 'scoring' ORDER BY a.period, a.emp_no`,
        );
        return rows
          .filter((r) => r.pending > 0 && r.employeeId !== ctx.employeeId && (all || !ctx.visibleEmployees || ctx.visibleEmployees.has(r.employeeId)))
          .map((r) => ({ ref: `appraisal_review:${r.id}`, title: `为 ${r.name} 评分（${r.period}）`, detail: `${r.pending} 项待评分`, route: route(r.period, r.id), createdAt: r.createdAt }));
      },
      async open() {
        const rows = await db.query<{ createdAt: Date }>(
          `SELECT a.created_at AS "createdAt" FROM l3_performance.appraisals a
            WHERE a.status = 'scoring' AND EXISTS (SELECT 1 FROM l3_performance.appraisal_items i WHERE i.appraisal_id = a.id AND i.score IS NULL)`,
        );
        return rows.map((r) => ({ createdAt: r.createdAt, assigneeLabel: '上级（评分人）' }));
      },
      completed: (since) => db.query(`SELECT created_at AS "startedAt", reviewed_at AS "endedAt" FROM l3_performance.appraisals WHERE reviewed_at >= $1`, [since]),
    },
    {
      kind: 'appraisal_release',
      name: '绩效结果发布',
      module: 'l3.performance',
      slaDays: 3,
      async mine(ctx) {
        if (!ctx.has('l3.performance.manage')) return [];
        const rows = await db.query<{ period: string; n: number; since: Date }>(
          `SELECT a.period, count(*)::int AS n, max(a.reviewed_at) AS since FROM l3_performance.appraisals a WHERE a.status = 'scoring' GROUP BY a.period
           HAVING bool_and(a.total_score IS NOT NULL) ORDER BY a.period`,
        );
        return rows.map((r) => ({ ref: `appraisal_release:${r.period}`, title: `校准并发布 ${r.period} 考核结果`, detail: `${r.n} 张考核单已全部评分`, route: route(r.period), createdAt: r.since }));
      },
      async open() {
        const rows = await db.query<{ since: Date }>(
          `SELECT max(reviewed_at) AS since FROM l3_performance.appraisals WHERE status = 'scoring' GROUP BY period HAVING bool_and(total_score IS NOT NULL)`,
        );
        return rows.map((r) => ({ createdAt: r.since, assigneeLabel: 'HR（绩效组织）' }));
      },
    },
    {
      kind: 'appraisal_confirm',
      name: '绩效结果确认',
      module: 'l3.performance',
      slaDays: 5,
      async mine(ctx) {
        if (!ctx.employeeId) return [];
        const rows = await db.query<{ id: number; period: string; grade: string; releasedAt: Date }>(
          `SELECT id::int, period, final_grade AS grade, released_at AS "releasedAt" FROM l3_performance.appraisals WHERE status = 'released' AND employee_id = $1`,
          [ctx.employeeId],
        );
        return rows.map((r) => ({ ref: `appraisal_confirm:${r.id}`, title: `确认 ${r.period} 绩效结果`, detail: `等级 ${r.grade ?? '—'}；有异议可申诉`, route: route(r.period, r.id), createdAt: r.releasedAt }));
      },
      async open() {
        const rows = await db.query<{ releasedAt: Date; employeeId: string }>(
          `SELECT released_at AS "releasedAt", employee_id AS "employeeId" FROM l3_performance.appraisals WHERE status = 'released'`,
        );
        return rows.map((r) => ({ createdAt: r.releasedAt, assigneeEmployeeId: r.employeeId, assigneeLabel: '员工本人' }));
      },
      completed: (since) => db.query(`SELECT released_at AS "startedAt", confirmed_at AS "endedAt" FROM l3_performance.appraisals WHERE confirmed_at >= $1`, [since]),
    },
    {
      kind: 'appraisal_appeal',
      name: '绩效申诉处理',
      module: 'l3.performance',
      slaDays: 5,
      async mine(ctx) {
        if (!ctx.has('l3.performance.manage')) return [];
        const rows = await db.query<{ id: number; appraisalId: number; period: string; name: string; employeeId: string; reason: string; createdAt: Date }>(
          `SELECT p.id::int, a.id::int AS "appraisalId", a.period, a.emp_name AS name, a.employee_id AS "employeeId", p.reason, p.created_at AS "createdAt"
             FROM l3_performance.appeals p JOIN l3_performance.appraisals a ON a.id = p.appraisal_id WHERE p.status = 'open' ORDER BY p.created_at`,
        );
        return rows
          .filter((r) => r.employeeId !== ctx.employeeId)
          .map((r) => ({ ref: `appraisal_appeal:${r.id}`, title: `处理绩效申诉：${r.name}（${r.period}）`, detail: r.reason, route: route(r.period, r.appraisalId), createdAt: r.createdAt }));
      },
      async open() {
        const rows = await db.query<{ createdAt: Date }>(`SELECT created_at AS "createdAt" FROM l3_performance.appeals WHERE status = 'open'`);
        return rows.map((r) => ({ createdAt: r.createdAt, assigneeLabel: 'HR（绩效组织）' }));
      },
      completed: (since) => db.query(`SELECT created_at AS "startedAt", resolved_at AS "endedAt" FROM l3_performance.appeals WHERE resolved_at >= $1`, [since]),
    },
  ];
}

@Injectable()
export class PerformanceTodos implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly todos: TodoRegistry,
  ) {}
  onModuleInit() {
    this.todos.register(...performanceTodos(this.db));
  }
}
