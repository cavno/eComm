import { Controller, Get, Post, Body, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { parseCaliber } from '../../platform/metrics/caliber';
import { AttributionService } from './attribution.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/attribution')
export class AttributionController {
  constructor(private readonly attribution: AttributionService) {}

  @Post('runs')
  @RequirePermission('l3.attribution.run')
  compute(@Body() body: { period: string; caliber?: string }, @Req() req: AuthedRequest) {
    return this.attribution.compute(body?.period, req.user, parseCaliber(body?.caliber));
  }

  @Get('runs')
  @RequirePermission('platform.metrics.view')
  runs(@Query('period') period?: string) {
    return this.attribution.runs(period || undefined);
  }

  @Get('lines')
  @RequirePermission('platform.metrics.view')
  lines(@Req() req: AuthedRequest, @Query('period') period: string, @Query('empNo') empNo?: string, @Query('parentAsin') parentAsin?: string) {
    return this.attribution.lines(req.user, period, { empNo: empNo || undefined, parentAsin: parentAsin || undefined });
  }

  @Get('summary')
  @RequirePermission('platform.metrics.view')
  summary(@Req() req: AuthedRequest, @Query('period') period: string) {
    return this.attribution.summary(req.user, period);
  }
}
