import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../identity/permissions';
import { GovernanceService } from './governance.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/mdm/governance')
export class GovernanceController {
  constructor(private readonly svc: GovernanceService) {}

  /** 主数据质量检查（平台 + 业务模块登记的检查，按数据范围过滤）。 */
  @Get('quality')
  @RequirePermission('platform.mdm.view')
  quality(@Req() req: AuthedRequest) {
    return this.svc.quality(req.user);
  }

  /** 产品树：SPU → SKU → Listing，以及未映射 SKU、未挂父体 Listing。 */
  @Get('tree')
  @RequirePermission('platform.mdm.view')
  tree(@Req() req: AuthedRequest) {
    return this.svc.tree(req.user);
  }

  @Get('fields')
  @RequirePermission('platform.mdm.view')
  fields() {
    return this.svc.fields();
  }

  @Get('requests')
  @RequirePermission('platform.mdm.view')
  requests(@Req() req: AuthedRequest, @Query('status') status?: string) {
    return this.svc.requests(req.user, { status });
  }

  @Post('requests')
  @RequirePermission('platform.mdm.propose')
  propose(@Req() req: AuthedRequest, @Body() body: { objectType?: string; objectKey?: string; action?: string; changes?: Record<string, unknown>; reason?: string; issueCode?: string }) {
    return this.svc.propose(req.user, body ?? {});
  }

  @Post('requests/:id/decide')
  @RequirePermission('platform.mdm.approve')
  decide(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { approve?: boolean; note?: string }) {
    return this.svc.decide(req.user, id, body ?? {});
  }

  @Post('requests/:id/cancel')
  @RequirePermission('platform.mdm.propose')
  cancel(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.svc.cancel(req.user, id);
  }

  /** 字段级变更日志。 */
  @Get('log')
  @RequirePermission('platform.mdm.view')
  log(@Query() q: { objectType?: string; objectKey?: string }) {
    return this.svc.log(q);
  }
}
