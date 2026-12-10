import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { PerformanceService } from './performance.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/performance')
export class PerformanceController {
  constructor(private readonly perf: PerformanceService) {}

  @Post('periods/:period/generate')
  @RequirePermission('l3.performance.manage')
  generate(@Param('period') period: string, @Req() req: AuthedRequest) {
    return this.perf.generate(period, req.user);
  }

  @Post('periods/:period/release')
  @RequirePermission('l3.performance.manage')
  release(@Param('period') period: string, @Req() req: AuthedRequest) {
    return this.perf.release(period, req.user);
  }

  @Post('periods/:period/archive')
  @RequirePermission('l3.performance.manage')
  archive(@Param('period') period: string, @Req() req: AuthedRequest) {
    return this.perf.archive(period, req.user);
  }

  @Get('periods/:period/summary')
  @RequirePermission('l3.performance.view')
  summary(@Param('period') period: string) {
    return this.perf.summary(period);
  }

  @Get('appraisals')
  @RequirePermission('l3.performance.view')
  list(@Req() req: AuthedRequest, @Query('period') period: string) {
    return this.perf.list(req.user, period);
  }

  @Get('appraisals/:id')
  @RequirePermission('l3.performance.view')
  detail(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.perf.detail(req.user, id);
  }

  @Put('appraisals/:id/self')
  @RequirePermission('l3.performance.view')
  self(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { comment?: string; items?: { code: string; selfScore: number | null }[] }) {
    return this.perf.selfAssess(req.user, id, body ?? {});
  }

  @Put('appraisals/:id/review')
  @RequirePermission('l3.performance.score')
  review(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { comment?: string; items?: { code: string; actual?: number | null; score?: number | null; note?: string }[] }) {
    return this.perf.review(req.user, id, body ?? {});
  }

  @Post('appraisals/:id/calibrate')
  @RequirePermission('l3.performance.manage')
  calibrate(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { grade: string | null; note?: string }) {
    return this.perf.calibrate(req.user, id, body ?? { grade: null });
  }

  @Post('appraisals/:id/confirm')
  @RequirePermission('l3.performance.view')
  confirm(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.perf.confirm(req.user, id);
  }

  @Post('appraisals/:id/appeal')
  @RequirePermission('l3.performance.view')
  appeal(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { reason: string }) {
    return this.perf.appeal(req.user, id, body?.reason);
  }

  @Post('appeals/:id/resolve')
  @RequirePermission('l3.performance.manage')
  resolve(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { accept: boolean; grade?: string; note: string }) {
    return this.perf.resolveAppeal(req.user, id, body);
  }
}
