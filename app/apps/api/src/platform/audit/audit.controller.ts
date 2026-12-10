import { Controller, Get, Query } from '@nestjs/common';
import { RequirePermission } from '../identity/permissions';
import { AuditService } from './audit.service';

@Controller('api/platform/audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermission('platform.audit.view')
  list(@Query('limit') limit?: string, @Query('action') action?: string) {
    const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
    return this.audit.list(n, action || undefined);
  }
}
