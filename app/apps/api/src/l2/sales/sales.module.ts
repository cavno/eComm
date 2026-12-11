import { Module } from '@nestjs/common';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { SalesQuality } from './sales.quality';
import { SalesService } from './sales.service';

@Module({ imports: [IngestModule, MetricsModule, MdmModule], providers: [SalesService, SalesQuality], exports: [SalesService] })
export class SalesModule {}
