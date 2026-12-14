import { Controller, Get, Query } from '@nestjs/common';
import { RequirePermission } from '../../platform/identity/permissions';
import { AccrualService } from './accrual.service';
import { ReimbursementService } from './reimbursement.service';
import { SettlementService } from './settlement.service';

@Controller('api/finance/settlement')
export class SettlementController {
  constructor(
    private readonly svc: SettlementService,
    private readonly accrual: AccrualService,
    private readonly reimb: ReimbursementService,
  ) {}

  /** FBA 赔偿：按店铺 / 原因 / 父 ASIN 汇总，与结算交易逐笔对账。 */
  @Get('reimbursements')
  @RequirePermission('l2.finance.settlement.view')
  reimbursements(@Query('period') period?: string) {
    return this.reimb.summary(period || undefined);
  }

  @Get('reimbursements/lines')
  @RequirePermission('l2.finance.settlement.view')
  reimbursementLines(@Query() q: { period?: string; shop?: string; group?: string; orderId?: string; msku?: string }) {
    return this.reimb.list(q);
  }

  /** 待索赔线索：FBA 退款后未退货、也没有赔偿的订单。 */
  @Get('reimbursements/leads')
  @RequirePermission('l2.finance.settlement.view')
  reimbursementLeads(@Query('shop') shop?: string, @Query('status') status?: string) {
    return this.reimb.leads({ shop: shop || undefined, status: status || undefined });
  }

  /** 逐单计提台账：月度计提滚动、发货口径 → 结算口径桥接、状态分布。 */
  @Get('accrual')
  @RequirePermission('l2.finance.settlement.view')
  accrualSummary(@Query('period') period?: string) {
    return this.accrual.summary(period || undefined);
  }

  @Get('ledger')
  @RequirePermission('l2.finance.settlement.view')
  ledger(@Query() q: { status?: string; shop?: string; shipMonth?: string; postMonth?: string; msku?: string; orderId?: string; limit?: string; offset?: string }) {
    return this.accrual.lines(q);
  }

  @Get('periods')
  @RequirePermission('l2.finance.settlement.view')
  periods() {
    return this.svc.periods();
  }

  /** 月度对账：店铺层 + 父 ASIN 层的费用项比较、未匹配 MSKU、未分类交易、行合计校验。 */
  @Get('reconcile')
  @RequirePermission('l2.finance.settlement.view')
  reconcile(@Query('period') period?: string) {
    return this.svc.reconcile(period || undefined);
  }

  @Get('breakdown')
  @RequirePermission('l2.finance.settlement.view')
  breakdown(@Query('period') period?: string, @Query('shop') shop?: string) {
    return this.svc.breakdown(period || undefined, shop || undefined);
  }

  /** 结算批次与回款。 */
  @Get('settlements')
  @RequirePermission('l2.finance.settlement.view')
  settlements(@Query('shop') shop?: string) {
    return this.svc.settlements(shop || undefined);
  }

  @Get('txns')
  @RequirePermission('l2.finance.settlement.view')
  txns(@Query() q: { period?: string; shop?: string; settlementId?: string; orderId?: string; msku?: string; type?: string; limit?: string; offset?: string }) {
    return this.svc.txns(q);
  }

  @Get('settings')
  @RequirePermission('l2.finance.settlement.view')
  settings() {
    return this.svc.settings();
  }
}
