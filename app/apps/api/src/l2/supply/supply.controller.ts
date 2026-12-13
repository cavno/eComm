import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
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

  /** 补货建议采纳：已确认的补货建议与确认后窗口内的采购单对照。 */
  @Get('adoption')
  @RequirePermission('l2.supply.view')
  adoption(@Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.adoption({ from: from || undefined, to: to || undefined });
  }

  /** 库存资金占用（在库 + 在途 + 已下单）按父 ASIN。 */
  @Get('capital')
  @RequirePermission('l2.supply.view')
  capital(@Query('snap') snap?: string) {
    return this.svc.capital(snap || undefined);
  }

  /** 「供应链」专项指标预览（按人，考核单生成时同样取这份数）。 */
  @Get('kpi')
  @RequirePermission('l2.supply.view')
  async kpi(@Query('period') period: string) {
    if (!/^\d{4}-\d{2}$/.test(period ?? '')) throw new BadRequestException('period 应为 YYYY-MM');
    return { period, rows: await this.svc.kpiPreview(period) };
  }
}
