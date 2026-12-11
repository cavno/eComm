import { Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { ConfigModule } from '../../platform/config/config.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { OrgModule } from '../../platform/org/org.module';
import { SalesModule } from '../../l2/sales/sales.module';
import { AttributionController } from './attribution.controller';
import { AttributionService } from './attribution.service';
import { CaliberDiffService } from './caliber-diff.service';

@Module({
  imports: [MdmModule, OrgModule, MetricsModule, SalesModule, ConfigModule, AuditModule],
  controllers: [AttributionController],
  providers: [AttributionService, CaliberDiffService],
  exports: [AttributionService, CaliberDiffService],
})
export class AttributionModule {}
