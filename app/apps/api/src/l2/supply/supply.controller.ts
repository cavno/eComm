import { Controller, Get, Query } from '@nestjs/common';
import { RequirePermission } from '../../platform/identity/permissions';
import { SupplyService } from './supply.service';

@Controller('api/supply')
export class SupplyController {
  constructor(private readonly svc: SupplyService) {}

  /** 供应商绩效（默认最近 3 个月）：按供应商、按采购员，迟到 / 应到未到明细。 */
  @Get('performance')
  @RequirePermission('l2.supply.view')
  performance(@Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.performance({ from: from || undefined, to: to || undefined });
  }

  @Get('orders')
  @RequirePermission('l2.supply.view')
  orders(@Query() q: { period?: string; supplier?: string; buyer?: string; status?: string; limit?: string; offset?: string }) {
    return this.svc.orders(q);
  }

  /** 库存镜像：FBA 按父 ASIN（库龄、冗余、可售天数、周转），本地 / 海外仓按仓库。 */
  @Get('inventory')
  @RequirePermission('l2.supply.view')
  inventory(@Query('snap') snap?: string) {
    return this.svc.inventory(snap || undefined);
  }
}
