import { Injectable, OnModuleInit } from '@nestjs/common';
import { TodoRegistry } from '../../platform/todo/todo.registry';
import { AccrualService } from './accrual.service';

/** 待办：发货后超期仍未结算的订单（按店铺一条），派给财务追查（丢件、漏结算、被扣留的款项）。 */
@Injectable()
export class FinanceTodos implements OnModuleInit {
  constructor(
    private readonly accrual: AccrualService,
    private readonly todos: TodoRegistry,
  ) {}
  onModuleInit() {
    const { accrual } = this;
    const groups = async () => ((await accrual.hasShipments()) ? accrual.overdueByShop() : []);
    this.todos.register({
      kind: 'settlement_overdue',
      name: '超期未结算订单待追查',
      module: 'l2.finance',
      slaDays: 7,
      async mine(ctx) {
        if (!ctx.has('l2.finance.settlement.view') || !ctx.user.roles.includes('finance')) return [];
        return (await groups()).map((g) => ({
          ref: `settlement_overdue:${g.shop}:${g.cutoff}`,
          title: `${g.shop} 有 ${g.n} 个订单行发货后超期未结算`,
          detail: `最早发货 ${g.first}，结算数据截至 ${g.cutoff}；估计金额 ${Math.round(g.value)}（站点币种）`,
          route: `/finance/settlement?tab=ledger&status=overdue&shop=${encodeURIComponent(g.shop)}`,
          createdAt: g.cutoff,
        }));
      },
      async open() {
        return (await groups()).map((g) => ({ createdAt: g.cutoff, assigneeLabel: '财务（追查未结算订单）' }));
      },
    });
  }
}
