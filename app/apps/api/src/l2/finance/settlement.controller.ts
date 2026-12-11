import { Controller, Get, Query } from '@nestjs/common';
import { RequirePermission } from '../../platform/identity/permissions';
import { SettlementService } from './settlement.service';

@Controller('api/finance/settlement')
export class SettlementController {
  constructor(private readonly svc: SettlementService) {}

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
