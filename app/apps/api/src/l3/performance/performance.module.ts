import { Module } from '@nestjs/common';
import { TodoModule } from '../../platform/todo/todo.module';
import { PerformanceTodos } from './performance.todos';
import { AuditModule } from '../../platform/audit/audit.module';
import { ConfigModule } from '../../platform/config/config.module';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { OrgModule } from '../../platform/org/org.module';
import { TicketModule } from '../../platform/ticket/ticket.module';
import { KpiInputRegistry } from './kpi-input.registry';
import { TicketKpi } from './ticket.kpi';
import { ForecastKpi } from './forecast.kpi';
import { ForecastModule } from '../../l2/forecast/forecast.module';
import { MarketingKpi } from './marketing.kpi';
import { SupplyKpi } from './supply.kpi';
import { CsKpi } from './cs.kpi';
import { CsModule } from '../../l2/cs/cs.module';
import { SupplyModule } from '../../l2/supply/supply.module';
import { MarketingModule } from '../../l2/marketing/marketing.module';
import { PerformanceController } from './performance.controller';
import { PerformanceService } from './performance.service';

@Module({
  imports: [TodoModule, TicketModule, IngestModule, ConfigModule, MetricsModule, OrgModule, MdmModule, AuditModule, ForecastModule, MarketingModule, SupplyModule, CsModule],
  controllers: [PerformanceController],
  providers: [PerformanceTodos, PerformanceService, KpiInputRegistry, TicketKpi, ForecastKpi, MarketingKpi, SupplyKpi, CsKpi],
  exports: [PerformanceService, KpiInputRegistry],
})
export class PerformanceModule {}
