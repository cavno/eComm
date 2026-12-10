import { Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { ConfigModule } from '../../platform/config/config.module';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { OrgModule } from '../../platform/org/org.module';
import { KpiInputRegistry } from './kpi-input.registry';
import { PerformanceController } from './performance.controller';
import { PerformanceService } from './performance.service';

@Module({
  imports: [IngestModule, ConfigModule, MetricsModule, OrgModule, MdmModule, AuditModule],
  controllers: [PerformanceController],
  providers: [PerformanceService, KpiInputRegistry],
  exports: [PerformanceService, KpiInputRegistry],
})
export class PerformanceModule {}
