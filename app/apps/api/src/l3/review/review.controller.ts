import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { parseCaliber } from '../../platform/metrics/caliber';
import { IncentiveHealthService } from '../incentive/health.service';
import { PackService } from './pack.service';
import { ReviewService } from './review.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/review')
export class ReviewController {
  constructor(
    private readonly review: ReviewService,
    private readonly health: IncentiveHealthService,
    private readonly packs: PackService,
  ) {}

  @Get('cockpit')
  @RequirePermission('l3.review.view')
  cockpit(@Req() req: AuthedRequest, @Query('period') period?: string, @Query('caliber') caliber?: string) {
    return this.review.cockpit(req.user, period || undefined, parseCaliber(caliber));
  }

  /** 口径差异对账表（结算 vs 发货，按人与父 ASIN，按原因分解），按数据范围过滤。 */
  @Get('caliber-diff')
  @RequirePermission('l3.review.view')
  caliberDiff(@Req() req: AuthedRequest, @Query('period') period: string) {
    return this.health.caliberDiffFor(period, req.user);
  }

  @Get('incentive-health')
  @RequirePermission('l3.review.incentive_health')
  incentiveHealth(@Query('period') period: string) {
    return this.health.health(period);
  }

  // ───────── 月度复盘包 ─────────
  @Get('packs')
  @RequirePermission('l3.review.view')
  packList() {
    return this.packs.packs();
  }

  @Post('packs')
  @RequirePermission('l3.review.manage')
  generate(@Body() body: { period: string }, @Req() req: AuthedRequest) {
    return this.packs.generate(body?.period, req.user);
  }

  @Get('packs/:id')
  @RequirePermission('l3.review.view')
  pack(@Param('id', ParseIntPipe) id: number, @Req() req: AuthedRequest) {
    return this.packs.pack(id, req.user);
  }

  @Post('packs/:id/publish')
  @RequirePermission('l3.review.manage')
  publish(@Param('id', ParseIntPipe) id: number, @Body() body: { summary: string }, @Req() req: AuthedRequest) {
    return this.packs.publish(id, req.user, body?.summary);
  }

  // ───────── 行动项 ─────────
  @Get('assignees')
  @RequirePermission('l3.review.assign')
  assignees(@Query('period') period?: string) {
    return this.packs.assignees(period);
  }

  @Get('actions')
  @RequirePermission('l3.review.action')
  actions(@Req() req: AuthedRequest, @Query('scope') scope?: string, @Query('status') status?: string, @Query('period') period?: string) {
    return this.packs.actions(req.user, { scope, status, period });
  }

  @Post('actions')
  @RequirePermission('l3.review.assign')
  createAction(@Body() body: { packId?: number; period?: string; title: string; detail?: string; sourceKind?: string; sourceRef?: string; ownerEmpNo: string; dueDate: string }, @Req() req: AuthedRequest) {
    return this.packs.createAction(body ?? ({} as never), req.user);
  }

  @Get('actions/:id')
  @RequirePermission('l3.review.action')
  action(@Param('id', ParseIntPipe) id: number, @Req() req: AuthedRequest) {
    return this.packs.actionDetail(id, req.user);
  }

  @Post('actions/:id/progress')
  @RequirePermission('l3.review.action')
  progress(@Param('id', ParseIntPipe) id: number, @Body() body: { status?: string; note: string; result?: string }, @Req() req: AuthedRequest) {
    return this.packs.progress(id, body, req.user);
  }

  @Post('actions/:id/verify')
  @RequirePermission('l3.review.manage')
  verify(@Param('id', ParseIntPipe) id: number, @Body() body: { accept: boolean; note: string }, @Req() req: AuthedRequest) {
    return this.packs.verify(id, body, req.user);
  }
}
