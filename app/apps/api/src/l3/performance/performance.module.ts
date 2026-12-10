import { Module } from '@nestjs/common';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { PerformanceService } from './performance.service';

@Module({ imports: [IngestModule], providers: [PerformanceService], exports: [PerformanceService] })
export class PerformanceModule {}
