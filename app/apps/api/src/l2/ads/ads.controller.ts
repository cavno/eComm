import { Controller, Get, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { AdsService } from './ads.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/ads')
export class AdsController {
  constructor(private readonly ads: AdsService) {}

  @Get('periods')
  @RequirePermission('l2.ads.view')
  periods() {
    return this.ads.periods();
  }

  /** 广告日报：?period=YYYY-MM（默认最近一个有数据的月份），按数据范围过滤。 */
  @Get('daily')
  @RequirePermission('l2.ads.view')
  daily(@Req() req: AuthedRequest, @Query('period') period?: string) {
    return this.ads.report(req.user, period || undefined);
  }
}
