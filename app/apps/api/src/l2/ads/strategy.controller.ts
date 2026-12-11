import { Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { AdStrategyService } from './strategy.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/ads/strategy')
export class AdStrategyController {
  constructor(private readonly s: AdStrategyService) {}

  @Get('packs')
  @RequirePermission('l2.ads.view')
  packs(@Req() req: AuthedRequest, @Query('asOf') asOf?: string) {
    return this.s.packs(req.user, asOf || undefined);
  }

  @Get('diagnosis')
  @RequirePermission('l2.ads.view')
  diagnosis(@Req() req: AuthedRequest, @Query('asOf') asOf?: string) {
    return this.s.diagnose(req.user, asOf || undefined);
  }

  @Get('books')
  @RequirePermission('l2.ads.view')
  books(@Req() req: AuthedRequest, @Query('period') period?: string) {
    return this.s.books(req.user, period || undefined);
  }

  @Get('optimizations')
  @RequirePermission('l2.ads.view')
  optimizations(@Req() req: AuthedRequest) {
    return this.s.optimizations(req.user);
  }

  @Post('optimizations')
  @RequirePermission('l2.ads.optimize')
  record(@Req() req: AuthedRequest, @Body() body: { asOf: string; items: { subjectKey: string; executed: boolean; note?: string }[] }) {
    return this.s.record(req.user, body);
  }
}
