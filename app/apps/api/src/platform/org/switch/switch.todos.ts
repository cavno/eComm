import { Injectable, OnModuleInit } from '@nestjs/common';
import { TodoRegistry } from '../../todo/todo.registry';
import { OrgSwitchService } from './switch.service';

/** 待办：组织切换方案待审批（审批人不能是编制人）。 */
@Injectable()
export class OrgSwitchTodos implements OnModuleInit {
  constructor(
    private readonly s: OrgSwitchService,
    private readonly todos: TodoRegistry,
  ) {}
  onModuleInit() {
    const { s } = this;
    this.todos.register({
      kind: 'org_switch_approve',
      name: '组织切换方案待审批',
      module: 'platform.org',
      slaDays: 5,
      async mine(ctx) {
        if (!ctx.has('platform.org.switch.approve')) return [];
        return (await s.pendingFor(ctx.user)).map((p) => {
          const sm = (p.impact as { summary?: { moved: number; scopeLost: number; approvalGaps: number } } | null)?.summary;
          return {
            ref: `org_switch:${p.id}`,
            title: `组织切换方案「${p.name}」待审批（${p.effectiveDate} 生效）`,
            detail: sm ? `调整 ${sm.moved} 人，${sm.scopeLost} 人失去部分数据权限，审批缺口 ${sm.approvalGaps} 处；编制人 ${p.createdName}` : `编制人 ${p.createdName}`,
            route: `/org/switch?plan=${p.id}`,
            createdAt: p.submittedAt,
          };
        });
      },
      async open() {
        return (await s.pendingAll()).map((p) => ({ createdAt: p.submittedAt, assigneeLabel: '配置审批人（组织切换）' }));
      },
    });
  }
}
