import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { TodoProvider, TodoRegistry } from '../../platform/todo/todo.registry';

/** 提成待办：核算确认（确认人≠核算人）、提成申诉处理、本人提成待核对、发放批次审批与发放。 */
export function incentiveTodos(db: DbService): TodoProvider[] {
  return [
    {
      kind: 'incentive_confirm',
      name: '提成核算确认',
      module: 'l3.incentive',
      slaDays: 3,
      async mine(ctx) {
        if (!ctx.has('l3.incentive.confirm')) return [];
        const rows = await db.query<{ id: number; period: string; computedAt: Date; final: number; open: number }>(
          `SELECT r.id::int, r.period, r.computed_at AS "computedAt", (r.stats->>'final')::float8 AS final,
                  (SELECT count(*)::int FROM l3_incentive.appeals a WHERE a.period = r.period AND a.status = 'open') AS open
             FROM l3_incentive.runs r WHERE r.status = 'computed' AND $1::uuid IS DISTINCT FROM r.computed_by ORDER BY r.period`,
          [ctx.user.id],
        );
        return rows.map((r) => ({
          ref: `incentive_run:${r.id}`,
          title: `确认 ${r.period} 提成核算`,
          detail: `应发合计 ${r.final?.toLocaleString('zh-CN', { minimumFractionDigits: 2 }) ?? '—'}${r.open ? `；还有 ${r.open} 条申诉未处理，处理后才能确认` : ''}`,
          route: `/incentive/runs?period=${r.period}`,
          createdAt: r.computedAt,
        }));
      },
      async open() {
        const rows = await db.query<{ computedAt: Date }>(`SELECT computed_at AS "computedAt" FROM l3_incentive.runs WHERE status = 'computed'`);
        return rows.map((r) => ({ createdAt: r.computedAt, assigneeLabel: '提成确认人' }));
      },
      completed: (since) => db.query(`SELECT computed_at AS "startedAt", confirmed_at AS "endedAt" FROM l3_incentive.runs WHERE confirmed_at >= $1`, [since]),
    },
    {
      kind: 'incentive_appeal',
      name: '提成申诉处理',
      module: 'l3.incentive',
      slaDays: 5,
      async mine(ctx) {
        if (!ctx.has('l3.incentive.run')) return [];
        const rows = await db.query<{ id: number; period: string; empNo: string; name: string; scheme: string; reason: string; createdAt: Date; employeeId: string }>(
          `SELECT id::int, period, emp_no AS "empNo", emp_name AS name, scheme_code AS scheme, reason, created_at AS "createdAt", employee_id AS "employeeId"
             FROM l3_incentive.appeals WHERE status = 'open' ORDER BY created_at`,
        );
        return rows
          .filter((r) => r.employeeId !== ctx.employeeId)
          .map((r) => ({
            ref: `incentive_appeal:${r.id}`,
            title: `处理提成申诉：${r.name} ${r.period} ${r.scheme}`,
            detail: r.reason,
            route: `/incentive/detail?period=${r.period}&empNo=${r.empNo}`,
            createdAt: r.createdAt,
          }));
      },
      async open() {
        const rows = await db.query<{ createdAt: Date }>(`SELECT created_at AS "createdAt" FROM l3_incentive.appeals WHERE status = 'open'`);
        return rows.map((r) => ({ createdAt: r.createdAt, assigneeLabel: '提成核算（财务）' }));
      },
      completed: (since) => db.query(`SELECT created_at AS "startedAt", resolved_at AS "endedAt" FROM l3_incentive.appeals WHERE resolved_at >= $1`, [since]),
    },
    {
      kind: 'incentive_review_own',
      name: '本人提成待核对',
      module: 'l3.incentive',
      slaDays: 3,
      async mine(ctx) {
        if (!ctx.employeeId) return [];
        const rows = await db.query<{ period: string; empNo: string; final: number; computedAt: Date; appealed: number }>(
          `SELECT r.period, min(x.emp_no) AS "empNo", sum(x.final)::float8 AS final, r.computed_at AS "computedAt",
                  (SELECT count(*)::int FROM l3_incentive.appeals a WHERE a.period = r.period AND a.employee_id = $1 AND a.status = 'open') AS appealed
             FROM l3_incentive.runs r JOIN l3_incentive.results x ON x.run_id = r.id
            WHERE r.status = 'computed' AND x.employee_id = $1 GROUP BY r.period, r.computed_at ORDER BY r.period`,
          [ctx.employeeId],
        );
        return rows
          .filter((r) => !r.appealed)
          .map((r) => ({
            ref: `incentive_own:${r.period}`,
            title: `核对本人 ${r.period} 提成明细`,
            detail: `应发 ${r.final.toLocaleString('zh-CN', { minimumFractionDigits: 2 })}；有异议请在核算确认前申诉`,
            route: `/incentive/detail?period=${r.period}&empNo=${r.empNo}`,
            createdAt: r.computedAt,
          }));
      },
      async open() {
        const rows = await db.query<{ computedAt: Date; employeeId: string }>(
          `SELECT DISTINCT r.computed_at AS "computedAt", x.employee_id AS "employeeId" FROM l3_incentive.runs r JOIN l3_incentive.results x ON x.run_id = r.id WHERE r.status = 'computed'`,
        );
        return rows.map((r) => ({ createdAt: r.computedAt, assigneeEmployeeId: r.employeeId, assigneeLabel: '员工本人' }));
      },
    },
    {
      kind: 'payout_approve',
      name: '提成发放审批',
      module: 'l3.incentive',
      slaDays: 3,
      async mine(ctx) {
        if (!ctx.has('l3.incentive.payout_approve')) return [];
        const rows = await db.query<{ id: number; period: string; createdAt: Date; total: number | null }>(
          `SELECT id::int, period, created_at AS "createdAt", (totals->>'total')::float8 AS total FROM l3_incentive.payouts
            WHERE status = 'pending' AND $1::uuid IS DISTINCT FROM created_by ORDER BY period`,
          [ctx.user.id],
        );
        return rows.map((r) => ({
          ref: `payout:${r.id}`,
          title: `审批 ${r.period} 提成发放批次`,
          detail: r.total == null ? '' : `合计 ${r.total.toLocaleString('zh-CN', { minimumFractionDigits: 2 })}`,
          route: `/incentive/payouts?period=${r.period}`,
          createdAt: r.createdAt,
        }));
      },
      async open() {
        const rows = await db.query<{ createdAt: Date }>(`SELECT created_at AS "createdAt" FROM l3_incentive.payouts WHERE status = 'pending'`);
        return rows.map((r) => ({ createdAt: r.createdAt, assigneeLabel: '发放审批人' }));
      },
      completed: (since) => db.query(`SELECT created_at AS "startedAt", approved_at AS "endedAt" FROM l3_incentive.payouts WHERE approved_at >= $1`, [since]),
    },
    {
      kind: 'payout_pay',
      name: '提成发放（标记已发放）',
      module: 'l3.incentive',
      slaDays: 5,
      async mine(ctx) {
        if (!ctx.has('l3.incentive.payout')) return [];
        const rows = await db.query<{ id: number; period: string; approvedAt: Date }>(
          `SELECT id::int, period, approved_at AS "approvedAt" FROM l3_incentive.payouts WHERE status = 'approved' ORDER BY period`,
        );
        return rows.map((r) => ({ ref: `payout_pay:${r.id}`, title: `发放 ${r.period} 提成并导出`, route: `/incentive/payouts?period=${r.period}`, createdAt: r.approvedAt }));
      },
      async open() {
        const rows = await db.query<{ approvedAt: Date }>(`SELECT approved_at AS "approvedAt" FROM l3_incentive.payouts WHERE status = 'approved'`);
        return rows.map((r) => ({ createdAt: r.approvedAt, assigneeLabel: '财务（发放）' }));
      },
      completed: (since) => db.query(`SELECT approved_at AS "startedAt", paid_at AS "endedAt" FROM l3_incentive.payouts WHERE paid_at >= $1`, [since]),
    },
  ];
}

@Injectable()
export class IncentiveTodos implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly todos: TodoRegistry,
  ) {}
  onModuleInit() {
    this.todos.register(...incentiveTodos(this.db));
  }
}
