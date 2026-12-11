import { Injectable, OnModuleInit } from '@nestjs/common';
import { OrgService } from '../../platform/org/org.service';
import { TodoRegistry } from '../../platform/todo/todo.registry';
import { MarketingService } from './marketing.service';

/**
 * 待办：营销活动待审批（有审批权限、非本人、数据范围覆盖）；活动已结束待结案复盘（负责人）；
 * 归因标识未关联活动（最近一月归因明细里有标识不属于任何活动的归因窗口，派给有营销管理权限的人）。
 */
@Injectable()
export class MarketingTodos implements OnModuleInit {
  constructor(
    private readonly s: MarketingService,
    private readonly todos: TodoRegistry,
    private readonly org: OrgService,
  ) {}
  onModuleInit() {
    const { s, org } = this;
    this.todos.register(
      {
        kind: 'mkt_campaign_approve',
        name: '营销活动待审批',
        module: 'l2.marketing',
        slaDays: 2,
        async mine(ctx) {
          if (!ctx.has('l2.marketing.approve')) return [];
          return (await s.pendingApprovals(ctx.user)).map((c) => ({
            ref: `mkt_campaign:${c.id}`,
            title: `营销活动「${c.name}」待审批`,
            detail: `${c.ownerName} · ${c.startDate} ~ ${c.endDate} · 预算 ¥${c.budget.toLocaleString('zh-CN')}`,
            route: `/marketing?campaign=${c.id}`,
            createdAt: c.submittedAt,
          }));
        },
        async open() {
          return (await s.allPending()).map((c) => ({ createdAt: c.submittedAt, assigneeLabel: '运营经理 / 总监（营销审批）' }));
        },
      },
      {
        kind: 'mkt_campaign_close',
        name: '营销活动待结案复盘',
        module: 'l2.marketing',
        slaDays: 7,
        async mine(ctx) {
          if (!ctx.has('l2.marketing.manage')) return [];
          const me = await org.contextForUser(ctx.user.id);
          if (!me) return [];
          return (await s.dueClose(me.employeeId)).map((c) => ({
            ref: `mkt_close:${c.id}`,
            title: `营销活动「${c.name}」已结束，填写实际成本与复盘`,
            detail: `${c.endDate} 结束；未结案的活动不计入获客成本考核`,
            route: `/marketing?campaign=${c.id}`,
            createdAt: c.endDate,
          }));
        },
        async open() {
          return (await s.dueClose(null)).map((c) => ({ createdAt: c.endDate, assigneeLabel: c.ownerName }));
        },
      },
      {
        kind: 'mkt_untracked',
        name: '归因标识未关联活动',
        module: 'l2.marketing',
        slaDays: 5,
        async mine(ctx) {
          if (!ctx.has('l2.marketing.manage')) return [];
          const [period] = await s.periods();
          if (!period) return [];
          const rows = await s.unlinked(period);
          if (!rows.length) return [];
          const sales = rows.reduce((t, r) => t + r.sales, 0);
          return [{
            ref: `mkt_untracked:${period}`,
            title: `${period} 有 ${rows.length} 个归因标识未关联营销活动`,
            detail: `${rows.map((r) => r.ident).slice(0, 4).join('、')}${rows.length > 4 ? ' 等' : ''}，归因销售额 ¥${Math.round(sales).toLocaleString('zh-CN')} 未计入任何人`,
            route: `/marketing?tab=unlinked&period=${period}`,
            createdAt: null,
          }];
        },
        async open() {
          const [period] = await s.periods();
          return period && (await s.unlinked(period)).length ? [{ createdAt: null, assigneeLabel: 'EDM / 社区运营' }] : [];
        },
      },
    );
  }
}
