import { Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { OrgModule } from '../../platform/org/org.module';
import { TodoModule } from '../../platform/todo/todo.module';
import { AttributionModule } from '../attribution/attribution.module';
import { BreakdownService } from './breakdown.service';
import { PlanningController } from './planning.controller';
import { PlanningService } from './planning.service';
import { PlanningTodos } from './planning.todos';

@Module({
  imports: [IngestModule, MetricsModule, MdmModule, OrgModule, AuditModule, TodoModule, AttributionModule],
  controllers: [PlanningController],
  providers: [PlanningService, BreakdownService, PlanningTodos],
  exports: [PlanningService, BreakdownService],
})
export class PlanningModule {}
