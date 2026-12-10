import { Controller, Get, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../identity/permissions';
import { MetricsService } from './metrics.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/metrics')
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  /** 指标注册表：编码、公式、口径参数、方向、护栏指标、Owner。 */
  @Get('defs')
  @RequirePermission('platform.metrics.view')
  defs() {
    return this.metrics.defs();
  }

  @Get('periods')
  @RequirePermission('platform.metrics.view')
  periods() {
    return this.metrics.periods();
  }

  /** 经营指标看板：?period=YYYY-MM&version=规划版本 */
  @Get('board')
  @RequirePermission('platform.metrics.view')
  board(@Req() req: AuthedRequest, @Query('period') period: string, @Query('version') version?: string) {
    return this.metrics.board(req.user, period, version || undefined);
  }
}
