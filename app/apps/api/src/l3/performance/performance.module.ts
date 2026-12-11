import { Module } from '@nestjs/common';
import { TodoModule } from '../../platform/todo/todo.module';
import { PerformanceTodos } from './performance.todos';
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
  imports: [TodoModule, IngestModule, ConfigModule, MetricsModule, OrgModule, MdmModule, AuditModule],
  controllers: [PerformanceController],
  providers: [PerformanceTodos, PerformanceService, KpiInputRegistry],
  exports: [PerformanceService, KpiInputRegistry],
})
export class PerformanceModule {}
