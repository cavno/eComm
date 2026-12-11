import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { ForecastService, RunParams } from './forecast.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/forecast')
export class ForecastController {
  constructor(private readonly svc: ForecastService) {}

  @Get('runs')
  @RequirePermission('l2.forecast.view')
  runs() {
    return this.svc.runs();
  }

  /** 运行预测作业（全部父 ASIN）。 */
  @Post('runs')
  @RequirePermission('l2.forecast.run')
  run(@Req() req: AuthedRequest, @Body() body: RunParams) {
    return this.svc.run(req.user, body ?? {});
  }

  @Get('runs/latest')
  @RequirePermission('l2.forecast.view')
  latest(@Req() req: AuthedRequest) {
    return this.svc.runDetail(req.user);
  }

  @Get('runs/:id')
  @RequirePermission('l2.forecast.view')
  detail(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.svc.runDetail(req.user, id);
  }

  @Get('replenishments/pending')
  @RequirePermission('l2.forecast.view')
  pending(@Req() req: AuthedRequest) {
    return this.svc.pending(req.user);
  }

  @Post('replenishments/:id/decide')
  @RequirePermission('l2.forecast.confirm')
  decide(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { qty?: number; note?: string; dismiss?: boolean }) {
    return this.svc.decide(req.user, id, body ?? {});
  }

  @Get('accuracy')
  @RequirePermission('l2.forecast.view')
  accuracy(@Query('period') period: string) {
    return this.svc.accuracy(period);
  }
}
