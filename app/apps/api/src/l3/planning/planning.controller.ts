import { Controller, Get, Query } from '@nestjs/common';
import { RequirePermission } from '../../platform/identity/permissions';
import { PlanningService } from './planning.service';

@Controller('api/planning')
export class PlanningController {
  constructor(private readonly planning: PlanningService) {}

  @Get('targets')
  @RequirePermission('platform.metrics.view_all')
  targets(@Query('version') version?: string, @Query('period') period?: string) {
    return this.planning.targets(version || undefined, period || undefined);
  }
}
