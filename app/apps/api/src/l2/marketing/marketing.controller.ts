import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { CampaignInput, MarketingService } from './marketing.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/marketing')
export class MarketingController {
  constructor(private readonly svc: MarketingService) {}

  /** 月度总览：渠道汇总、按人指标、会员平台、未归属标识。 */
  @Get('overview')
  @RequirePermission('l2.marketing.view')
  overview(@Query('period') period?: string) {
    return this.svc.overview(period);
  }

  @Get('campaigns')
  @RequirePermission('l2.marketing.view')
  campaigns(@Req() req: AuthedRequest, @Query() q: { status?: string; channel?: string; owner?: string }) {
    return this.svc.campaigns(req.user, q);
  }

  @Get('campaigns/:id')
  @RequirePermission('l2.marketing.view')
  campaign(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.svc.campaign(req.user, id);
  }

  @Post('campaigns')
  @RequirePermission('l2.marketing.manage')
  create(@Req() req: AuthedRequest, @Body() body: CampaignInput) {
    return this.svc.create(req.user, body ?? {});
  }

  @Put('campaigns/:id')
  @RequirePermission('l2.marketing.manage')
  update(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: CampaignInput) {
    return this.svc.update(req.user, id, body ?? {});
  }

  @Post('campaigns/:id/submit')
  @RequirePermission('l2.marketing.manage')
  submit(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.svc.submit(req.user, id);
  }

  @Post('campaigns/:id/decide')
  @RequirePermission('l2.marketing.approve')
  decide(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { approve?: boolean; note?: string }) {
    return this.svc.decide(req.user, id, body ?? {});
  }

  @Post('campaigns/:id/close')
  @RequirePermission('l2.marketing.manage')
  close(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { actualCost?: number; reviewNote?: string }) {
    return this.svc.close(req.user, id, body ?? {});
  }
}
