import { Injectable, OnModuleInit } from '@nestjs/common';
import { TodoRegistry } from '../../platform/todo/todo.registry';
import { AccrualService } from './accrual.service';
import { ReimbursementService } from './reimbursement.service';

/** 待办：发货后超期仍未结算的订单（按店铺一条），派给财务追查（丢件、漏结算、被扣留的款项）。 */
@Injectable()
export class FinanceTodos implements OnModuleInit {
  constructor(
    private readonly accrual: AccrualService,
    private readonly todos: TodoRegistry,
    private readonly reimb: ReimbursementService,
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
    // 待索赔：退款满期限、买家未退货也没有赔偿的 FBA 订单，按店铺一条派给财务，在卖家后台提交赔偿申请
    const reimb = this.reimb;
    const claimable = async () => {
      if (!(await reimb.hasRefunds())) return [];
      const l = await reimb.leads({ status: 'eligible' });
      return l.shops.filter((g) => g.eligible > 0).map((g) => ({ ...g, today: l.today }));
    };
    this.todos.register({
      kind: 'reimbursement_claim',
      name: 'FBA 退款未退货待索赔',
      module: 'l2.finance',
      slaDays: 7,
      async mine(ctx) {
        if (!ctx.has('l2.finance.settlement.view') || !ctx.user.roles.includes('finance')) return [];
        return (await claimable()).map((g) => ({
          ref: `reimbursement_claim:${g.shop}:${g.today}`,
          title: `${g.shop} 有 ${g.eligible} 笔 FBA 退款买家未退货、也未赔偿，可申请赔偿`,
          detail: `退款金额合计 ${g.eligibleAmount}（站点币种）；在卖家后台提交退货赔偿申请，赔偿报告导入后自动消除`,
          route: `/finance/settlement?tab=reimbursements&leads=eligible&shop=${encodeURIComponent(g.shop)}`,
          createdAt: g.today,
        }));
      },
      async open() {
        return (await claimable()).map((g) => ({ createdAt: g.today, assigneeLabel: '财务（赔偿申请）' }));
      },
    });
  }
}
