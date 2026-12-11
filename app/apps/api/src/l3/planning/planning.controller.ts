import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { BreakdownService } from './breakdown.service';
import { PlanningService } from './planning.service';

type AuthedRequest = Request & { user: AuthUser };
type AllocBody = Parameters<BreakdownService['allocate']>[1];

@Controller('api/planning')
export class PlanningController {
  constructor(
    private readonly planning: PlanningService,
    private readonly breakdownSvc: BreakdownService,
  ) {}

  @Get('targets')
  @RequirePermission('platform.metrics.view_all')
  targets(@Query('version') version?: string, @Query('period') period?: string) {
    return this.planning.targets(version || undefined, period || undefined);
  }

  @Get('breakdown')
  @RequirePermission('l3.planning.view')
  breakdown(@Req() req: AuthedRequest, @Query('version') version?: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.breakdownSvc.breakdown(req.user, { version: version || undefined, from: from || undefined, to: to || undefined });
  }

  @Post('breakdown/allocate')
  @RequirePermission('l3.planning.manage')
  allocate(@Req() req: AuthedRequest, @Body() body: AllocBody) {
    return this.breakdownSvc.allocate(req.user, body);
  }

  @Post('breakdown/publish')
  @RequirePermission('l3.planning.manage')
  publish(@Req() req: AuthedRequest, @Body() body: AllocBody & { name: string; note?: string }) {
    return this.breakdownSvc.publish(req.user, body);
  }

  @Post('breakdown/confirm')
  @RequirePermission('l3.planning.view')
  confirm(@Req() req: AuthedRequest, @Body() body: { version: string; action: 'confirm' | 'dispute'; note?: string }) {
    return this.breakdownSvc.confirm(req.user, body);
  }

  @Post('breakdown/confirmations/:id/reply')
  @RequirePermission('l3.planning.manage')
  reply(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { reply: string }) {
    return this.breakdownSvc.reply(req.user, id, body);
  }
}
