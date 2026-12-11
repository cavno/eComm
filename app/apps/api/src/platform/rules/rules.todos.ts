import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigRegistry } from '../config/config.registry';
import { DbService } from '../db/db.service';
import { TodoProvider, TodoRegistry } from '../todo/todo.registry';
import { RULE_SET, ruleSetValidator } from './rules.config';
import { RuleSubjectRegistry } from './rules.registry';

interface RunTodo {
  runId: number;
  setCode: string;
  ruleCode: string;
  ruleName: string;
  asOf: string;
  n: number;
  createdAt: Date;
}

/** 规则待办：审核模式的待审核建议（按运行汇总一条）；已建议 / 已采纳待执行回报。 */
export function rulesTodos(db: DbService): TodoProvider[] {
  const byRun = (statuses: string[]) =>
    db.query<RunTodo>(
      `SELECT r.id::int AS "runId", r.set_code AS "setCode", r.rule_code AS "ruleCode", r.rule->>'name' AS "ruleName", r.as_of::text AS "asOf",
              count(*)::int AS n, r.created_at AS "createdAt"
         FROM platform_rules.hits h JOIN platform_rules.runs r ON r.id = h.run_id
        WHERE h.status = ANY($1) GROUP BY r.id ORDER BY r.as_of`,
      [statuses],
    );
  return [
    {
      kind: 'rule_review',
      name: '规则建议待审核',
      module: 'platform.rules',
      slaDays: 2,
      async mine(ctx) {
        if (!ctx.has('platform.rules.review')) return [];
        return (await byRun(['pending'])).map((r) => ({
          ref: `rule_review:${r.runId}`,
          title: `审核规则建议：${r.ruleName}（${r.n} 条）`,
          detail: `${r.setCode} · ${r.ruleCode} · 截至 ${r.asOf}`,
          route: `/rules?tab=hits&run=${r.runId}`,
          createdAt: r.createdAt,
        }));
      },
      async open() {
        return (await byRun(['pending'])).map((r) => ({ createdAt: r.createdAt, assigneeLabel: '规则审核人' }));
      },
      completed: (since) =>
        db.query(
          `SELECT h.created_at AS "startedAt", h.decided_at AS "endedAt" FROM platform_rules.hits h
            WHERE h.mode = 'review' AND h.status NOT IN ('pending', 'holdout') AND h.decided_at >= $1 AND h.decided_by IS NOT NULL`,
          [since],
        ),
    },
    {
      kind: 'rule_adopt',
      name: '规则建议待执行回报',
      module: 'platform.rules',
      slaDays: 3,
      async mine(ctx) {
        if (!ctx.has('platform.rules.adopt')) return [];
        return (await byRun(['suggested', 'accepted'])).map((r) => ({
          ref: `rule_adopt:${r.runId}`,
          title: `回报规则建议执行情况：${r.ruleName}（${r.n} 条）`,
          detail: `${r.setCode} · ${r.ruleCode} · 截至 ${r.asOf}；执行或说明不执行原因，用于评估规则效果`,
          route: `/rules?tab=hits&run=${r.runId}`,
          createdAt: r.createdAt,
        }));
      },
      async open() {
        return (await byRun(['suggested', 'accepted'])).map((r) => ({ createdAt: r.createdAt, assigneeLabel: '广告 / 运营（执行回报）' }));
      },
    },
  ];
}

@Injectable()
export class RulesSetup implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly todos: TodoRegistry,
    private readonly configTypes: ConfigRegistry,
    private readonly subjects: RuleSubjectRegistry,
  ) {}
  onModuleInit() {
    this.configTypes.register({
      code: RULE_SET,
      name: '业务规则集',
      module: 'platform.rules',
      description: '条件（安全表达式）+ 动作 + 执行模式（自动 / 审核 / 仅建议）+ 对照组留出比例 + 观察指标；自动模式只允许关联已检验“支持”的假设',
      lockByPeriod: false,
      validate: ruleSetValidator(this.subjects, this.db),
    });
    this.todos.register(...rulesTodos(this.db));
  }
}
