import { Body, Controller, Get, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { caliberOf, SalesRebuildService } from './rebuild.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/finance/sales-rebuild')
export class SalesRebuildController {
  constructor(private readonly svc: SalesRebuildService) {}

  /** 重建结果与现有销售明细逐列对照（店铺层、父 ASIN 层），附分摊方式、成本来源、沿用列与提示。 */
  @Get()
  @RequirePermission('l2.finance.settlement.view')
  compare(@Query('period') period?: string, @Query('caliber') caliber?: string) {
    return this.svc.compare(period || undefined, caliberOf(caliber));
  }

  /** 重建出的 42 列明细行（不含对照）。 */
  @Get('rows')
  @RequirePermission('l2.finance.settlement.view')
  async rows(@Query('period') period?: string, @Query('shop') shop?: string, @Query('parent') parent?: string, @Query('caliber') caliber?: string) {
    const b = await this.svc.build(period || undefined, caliberOf(caliber));
    return b.rows.filter((r) => (!shop || r.shop === shop) && (parent == null || parent === '' ? true : r.parentAsin === parent));
  }

  @Get('export')
  @RequirePermission('l2.finance.settlement.view')
  async export(@Query('period') period: string | undefined, @Query('caliber') caliber: string | undefined, @Res() res: Response) {
    const { fileName, buffer } = await this.svc.exportXlsx(period || undefined, caliberOf(caliber));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="sales-rebuild.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    res.send(buffer);
  }

  /** 发布为本月该口径的销售明细（导入中心批次，可回滚）。 */
  @Post('publish')
  @RequirePermission('l2.finance.sales_rebuild.publish')
  publish(@Req() req: AuthedRequest, @Body() body: { period?: string; caliber?: string }) {
    return this.svc.publish(req.user, body?.period ?? '', caliberOf(body?.caliber));
  }
}
