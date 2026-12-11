import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { TodoProvider, TodoRegistry } from '../../platform/todo/todo.registry';

/** 战略待办：已提交的月度组合评审待批准（事业部级 = 运营总监，跨事业部 / 追溯 = 总经理；发起人不能批自己的）。 */
export function strategyTodos(db: DbService): TodoProvider[] {
  return [
    {
      kind: 'portfolio_review',
      name: '组合评审批准',
      module: 'l3.strategy',
      slaDays: 3,
      async mine(ctx) {
        const gm = ctx.has('l3.strategy.approve_gm');
        if (!gm && !ctx.has('l3.strategy.approve')) return [];
        const rows = await db.query<{ id: number; period: string; level: string; reason: string | null; submittedAt: Date; createdBy: string | null; items: number }>(
          `SELECT r.id::int, r.period, r.level, r.level_reason AS reason, r.submitted_at AS "submittedAt", r.created_by AS "createdBy",
                  (SELECT count(*)::int FROM l3_strategy.review_items i WHERE i.review_id = r.id) AS items
             FROM l3_strategy.reviews r WHERE r.status = 'submitted' ORDER BY r.submitted_at`,
        );
        return rows
          .filter((r) => r.createdBy !== ctx.user.id && (gm || r.level === 'bu'))
          .map((r) => ({
            ref: `portfolio_review:${r.id}`,
            title: `批准 ${r.period} 组合评审（${r.level === 'gm' ? '总经理级' : '事业部级'}）`,
            detail: `${r.items} 项角色调整${r.reason ? `；${r.reason}` : ''}`,
            route: `/strategy/portfolio?review=${r.id}`,
            createdAt: r.submittedAt,
          }));
      },
      async open() {
        const rows = await db.query<{ submittedAt: Date; level: string }>(`SELECT submitted_at AS "submittedAt", level FROM l3_strategy.reviews WHERE status = 'submitted'`);
        return rows.map((r) => ({ createdAt: r.submittedAt, assigneeLabel: r.level === 'gm' ? '总经理' : '运营总监' }));
      },
      completed: (since) => db.query(`SELECT submitted_at AS "startedAt", decided_at AS "endedAt" FROM l3_strategy.reviews WHERE decided_at >= $1 AND submitted_at IS NOT NULL`, [since]),
    },
  ];
}

@Injectable()
export class StrategyTodos implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly todos: TodoRegistry,
  ) {}
  onModuleInit() {
    this.todos.register(...strategyTodos(this.db));
  }
}
