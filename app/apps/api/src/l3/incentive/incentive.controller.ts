import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { IncentiveService } from './incentive.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/incentive')
export class IncentiveController {
  constructor(private readonly incentive: IncentiveService) {}

  @Post('runs')
  @RequirePermission('l3.incentive.run')
  compute(@Body() body: { period: string }, @Req() req: AuthedRequest) {
    return this.incentive.compute(body?.period, req.user);
  }

  @Post('runs/:id/confirm')
  @RequirePermission('l3.incentive.confirm')
  confirm(@Param('id', ParseIntPipe) id: number, @Req() req: AuthedRequest) {
    return this.incentive.confirm(id, req.user);
  }

  @Get('runs')
  @RequirePermission('l3.incentive.view')
  runs(@Query('period') period?: string) {
    return this.incentive.runs(period || undefined);
  }

  @Get('results')
  @RequirePermission('l3.incentive.view')
  results(@Req() req: AuthedRequest, @Query('period') period: string, @Query('empNo') empNo?: string, @Query('scheme') scheme?: string) {
    return this.incentive.results(req.user, period, { empNo: empNo || undefined, scheme: scheme || undefined });
  }
}
