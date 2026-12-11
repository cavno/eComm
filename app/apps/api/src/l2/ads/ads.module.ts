import { Module } from '@nestjs/common';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { RulesModule } from '../../platform/rules/rules.module';
import { SalesModule } from '../sales/sales.module';
import { AdsController } from './ads.controller';
import { AdsService } from './ads.service';
import { AdsRuleSubjects } from './ads.subjects';

@Module({
  imports: [IngestModule, MdmModule, MetricsModule, SalesModule, RulesModule],
  controllers: [AdsController],
  providers: [AdsService, AdsRuleSubjects],
  exports: [AdsService],
})
export class AdsModule {}
