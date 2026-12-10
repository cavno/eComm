import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../identity/permissions';
import { OrgService } from './org.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/org')
export class OrgController {
  constructor(private readonly org: OrgService) {}

  @Get('versions')
  @RequirePermission('platform.org.view')
  versions() {
    return this.org.versions();
  }

  @Get('units')
  @RequirePermission('platform.org.view')
  units(@Query('version') version?: string) {
    return this.org.units(version || undefined);
  }

  @Get('positions')
  @RequirePermission('platform.org.view')
  positions() {
    return this.org.positions();
  }

  @Get('positions/:code')
  @RequirePermission('platform.org.view')
  position(@Param('code') code: string) {
    return this.org.position(code);
  }

  @Get('coverage')
  @RequirePermission('platform.org.view')
  coverage(@Query('threshold') threshold?: string) {
    const t = Number(threshold);
    return this.org.coverage(t > 0 && t <= 1 ? t : undefined);
  }

  @Get('raci')
  @RequirePermission('platform.org.view')
  raci() {
    return this.org.raci();
  }

  @Get('employees')
  @RequirePermission('platform.org.view')
  employees(@Req() req: AuthedRequest) {
    return this.org.employees(req.user);
  }

  @Get('me')
  me(@Req() req: AuthedRequest) {
    return this.org.contextForUser(req.user.id);
  }

  @Post('employees/:empNo/account')
  @RequirePermission('platform.org.edit')
  createAccount(@Param('empNo') empNo: string, @Body() body: { username?: string; password?: string }, @Req() req: AuthedRequest) {
    return this.org.createAccount(empNo, body?.username ?? '', body?.password ?? '', req.user);
  }
}
