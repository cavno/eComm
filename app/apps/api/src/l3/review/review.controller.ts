import { Controller, Get, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthUser, RequirePermission } from '../../platform/identity/permissions';
import { IncentiveHealthService } from '../incentive/health.service';
import { ReviewService } from './review.service';

type AuthedRequest = Request & { user: AuthUser };

@Controller('api/review')
export class ReviewController {
  constructor(
    private readonly review: ReviewService,
    private readonly health: IncentiveHealthService,
  ) {}

  @Get('cockpit')
  @RequirePermission('l3.review.view')
  cockpit(@Req() req: AuthedRequest, @Query('period') period?: string) {
    return this.review.cockpit(req.user, period || undefined);
  }

  @Get('incentive-health')
  @RequirePermission('l3.review.incentive_health')
  incentiveHealth(@Query('period') period: string) {
    return this.health.health(period);
  }
}
