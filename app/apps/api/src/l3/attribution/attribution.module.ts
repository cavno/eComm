import { Module } from '@nestjs/common';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { AttributionService } from './attribution.service';

@Module({ imports: [MdmModule, MetricsModule], providers: [AttributionService], exports: [AttributionService] })
export class AttributionModule {}
