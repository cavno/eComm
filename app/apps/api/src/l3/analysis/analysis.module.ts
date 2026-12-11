import { Module } from '@nestjs/common';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { OrgModule } from '../../platform/org/org.module';
import { SalesModule } from '../../l2/sales/sales.module';
import { AttributionModule } from '../attribution/attribution.module';
import { AnalysisController } from './analysis.controller';
import { AnalysisService } from './analysis.service';

/** L3 自助分析（schema l3_analysis：保存的视图）。 */
@Module({
  imports: [MetricsModule, MdmModule, OrgModule, SalesModule, AttributionModule],
  controllers: [AnalysisController],
  providers: [AnalysisService],
})
export class AnalysisModule {}
