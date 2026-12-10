import { Module } from '@nestjs/common';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { PlanningController } from './planning.controller';
import { PlanningService } from './planning.service';

@Module({ imports: [IngestModule, MetricsModule], controllers: [PlanningController], providers: [PlanningService], exports: [PlanningService] })
export class PlanningModule {}
