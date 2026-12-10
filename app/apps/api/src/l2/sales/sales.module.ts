import { Module } from '@nestjs/common';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { SalesService } from './sales.service';

@Module({ imports: [IngestModule, MetricsModule], providers: [SalesService], exports: [SalesService] })
export class SalesModule {}
