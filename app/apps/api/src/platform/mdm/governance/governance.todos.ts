import { Injectable, OnModuleInit } from '@nestjs/common';
import { TodoRegistry } from '../../todo/todo.registry';
import { GovernanceService, OBJECT_NAMES } from './governance.service';

/**
 * 待办：主数据变更待审批（按数据范围、非申请人）；主数据质量问题（必须修的 error 级问题，派给有发起变更权限、数据范围覆盖的人；
 * 已有待审批申请的问题不再提醒）。
 */
@Injectable()
export class GovernanceTodos implements OnModuleInit {
  constructor(
    private readonly s: GovernanceService,
    private readonly todos: TodoRegistry,
  ) {}
  onModuleInit() {
    const { s } = this;
    this.todos.register(
      {
        kind: 'mdm_change_approve',
        name: '主数据变更待审批',
        module: 'platform.mdm',
        slaDays: 2,
        async mine(ctx) {
          if (!ctx.has('platform.mdm.approve')) return [];
          return (await s.pendingFor(ctx.user)).map((r) => ({
            ref: `mdm_change:${r.id}`,
            title: `${OBJECT_NAMES[r.objectType]} ${r.objectKey} 的主数据变更待审批`,
            detail: `${r.requestedName}：${Object.entries(r.changes).map(([f, x]) => `${f} ${x.from ?? '空'} → ${x.to ?? '空'}`).join('；')}（${r.reason}）`,
            route: `/products/governance?tab=requests&request=${r.id}`,
            createdAt: r.requestedAt,
          }));
        },
        async open() {
          return (await s.pendingAll()).map((r) => ({ createdAt: r.requestedAt, assigneeLabel: '运营经理 / 计划（主数据审批）' }));
        },
      },
      {
        kind: 'mdm_quality',
        name: '主数据质量问题待修正',
        module: 'platform.mdm',
        slaDays: 5,
        async mine(ctx) {
          if (!ctx.has('platform.mdm.propose')) return [];
          const q = await s.quality(ctx.user, { todo: true });
          return q.checks
            .filter((c) => c.severity === 'error')
            .map((c) => ({ c, open: c.issues.filter((i) => !i.pendingRequest) }))
            .filter((x) => x.open.length)
            .map(({ c, open }) => ({
              ref: `mdm_quality:${c.code}`,
              title: `${c.name}：${open.length} 条待修正`,
              detail: open.slice(0, 3).map((i) => i.title).join('；'),
              route: `/products/governance?check=${c.code}`,
              createdAt: null,
            }));
        },
        async open() {
          return [];
        },
      },
    );
  }
}
