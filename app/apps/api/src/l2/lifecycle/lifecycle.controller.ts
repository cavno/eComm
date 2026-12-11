import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { LifecycleService } from './lifecycle.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/lifecycle')
export class LifecycleController {
  constructor(private readonly svc: LifecycleService) {}

  /** 老品档位：判定树、警报与建议角色（按数据范围）。 */
  @Get('gears')
  @RequirePermission('l2.lifecycle.view')
  gears(@Req() req: AuthedRequest, @Query('period') period?: string) {
    return this.svc.gears(req.user, period || undefined);
  }

  @Get('launches')
  @RequirePermission('l2.lifecycle.view')
  launches(@Req() req: AuthedRequest, @Query('status') status?: string) {
    return this.svc.launches(req.user, { status: status || undefined });
  }

  @Post('launches')
  @RequirePermission('l2.lifecycle.manage')
  create(@Req() req: AuthedRequest, @Body() body: Parameters<LifecycleService['createLaunch']>[1]) {
    return this.svc.createLaunch(req.user, body);
  }

  @Get('launches/:id')
  @RequirePermission('l2.lifecycle.view')
  launch(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.svc.launch(req.user, id);
  }

  @Put('launches/:id')
  @RequirePermission('l2.lifecycle.manage')
  update(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: Parameters<LifecycleService['updateLaunch']>[2]) {
    return this.svc.updateLaunch(req.user, id, body);
  }

  @Put('launches/:id/checks')
  @RequirePermission('l2.lifecycle.manage')
  checks(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { checks: boolean[] }) {
    return this.svc.setChecks(req.user, id, body.checks);
  }

  @Post('launches/:id/close')
  @RequirePermission('l2.lifecycle.manage')
  close(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Body() body: { reason?: string }) {
    return this.svc.close(req.user, id, body);
  }

  @Post('launches/:id/gates/:gate')
  @RequirePermission('l2.lifecycle.decide')
  decide(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number, @Param('gate') gate: string, @Body() body: Parameters<LifecycleService['decide']>[3]) {
    return this.svc.decide(req.user, id, gate, body);
  }
}
