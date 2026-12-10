import { Module } from '@nestjs/common';
import { MdmModule } from '../mdm/mdm.module';
import { OrgModule } from '../org/org.module';
import { MetricsController } from './metrics.controller';
import { MetricsRegistry } from './metrics.registry';
import { MetricsService } from './metrics.service';

@Module({ imports: [MdmModule, OrgModule], controllers: [MetricsController], providers: [MetricsRegistry, MetricsService], exports: [MetricsRegistry, MetricsService] })
export class MetricsModule {}
