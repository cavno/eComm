import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../identity/permissions';
import { ConfigService } from './config.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/config')
export class ConfigController {
  constructor(private readonly config: ConfigService) {}

  @Get('types')
  @RequirePermission('platform.config.view')
  types() {
    return this.config.types();
  }

  @Get('schemes')
  @RequirePermission('platform.config.view')
  schemes(@Query('type') type?: string) {
    return this.config.schemes(type || undefined);
  }

  @Post('schemes')
  @RequirePermission('platform.config.edit')
  create(@Body() body: { type: string; code: string; name: string; description?: string; params: unknown; effectiveFrom: string; note?: string }, @Req() req: AuthedRequest) {
    return this.config.createScheme(body, req.user);
  }

  @Get('versions/:id')
  @RequirePermission('platform.config.view')
  version(@Param('id', ParseIntPipe) id: number) {
    return this.config.versionDetail(id);
  }

  @Post('versions/:id/copy')
  @RequirePermission('platform.config.edit')
  copy(@Param('id', ParseIntPipe) id: number, @Body() body: { effectiveFrom?: string; note?: string }, @Req() req: AuthedRequest) {
    return this.config.copyVersion(id, req.user, body ?? {});
  }

  @Put('versions/:id')
  @RequirePermission('platform.config.edit')
  update(@Param('id', ParseIntPipe) id: number, @Body() body: { params?: unknown; effectiveFrom?: string; note?: string; reason?: string }, @Req() req: AuthedRequest) {
    return this.config.updateDraft(id, body ?? {}, req.user);
  }

  @Post('versions/:id/validate')
  @RequirePermission('platform.config.edit')
  validate(@Param('id', ParseIntPipe) id: number, @Req() req: AuthedRequest) {
    return this.config.validate(id, req.user);
  }

  @Post('versions/:id/simulate')
  @RequirePermission('platform.config.edit')
  simulate(@Param('id', ParseIntPipe) id: number, @Body() body: { period: string }, @Req() req: AuthedRequest) {
    return this.config.simulate(id, body?.period, req.user);
  }

  @Post('versions/:id/submit')
  @RequirePermission('platform.config.edit')
  submit(@Param('id', ParseIntPipe) id: number, @Req() req: AuthedRequest) {
    return this.config.submit(id, req.user);
  }

  @Post('versions/:id/approve')
  @RequirePermission('platform.config.approve')
  approve(@Param('id', ParseIntPipe) id: number, @Body() body: { note?: string }, @Req() req: AuthedRequest) {
    return this.config.approve(id, req.user, body?.note);
  }

  @Post('versions/:id/reject')
  @RequirePermission('platform.config.approve')
  reject(@Param('id', ParseIntPipe) id: number, @Body() body: { note?: string }, @Req() req: AuthedRequest) {
    return this.config.reject(id, req.user, body?.note);
  }

  @Get('period-locks')
  @RequirePermission('platform.config.view')
  locks() {
    return this.config.locks();
  }

  @Post('period-locks')
  @RequirePermission('platform.config.lock')
  lock(@Body() body: { period: string; reason: string }, @Req() req: AuthedRequest) {
    return this.config.lock(body?.period, body?.reason, 'manual', req.user);
  }

  @Delete('period-locks/:period')
  @RequirePermission('platform.config.lock')
  unlock(@Param('period') period: string, @Query('reason') reason: string, @Req() req: AuthedRequest) {
    return this.config.unlock(period, reason, req.user);
  }
}
