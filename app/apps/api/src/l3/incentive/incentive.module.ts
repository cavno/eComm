import { Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { ConfigModule } from '../../platform/config/config.module';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { OrgModule } from '../../platform/org/org.module';
import { SalesModule } from '../../l2/sales/sales.module';
import { AdsModule } from '../../l2/ads/ads.module';
import { AttributionModule } from '../attribution/attribution.module';
import { PerformanceModule } from '../performance/performance.module';
import { StrategyModule } from '../strategy/strategy.module';
import { IncentiveController } from './incentive.controller';
import { IncentiveService } from './incentive.service';
import { PayoutService } from './payout.service';
import { IncentiveHealthService } from './health.service';

@Module({
  imports: [IngestModule, ConfigModule, AttributionModule, SalesModule, AdsModule, MetricsModule, PerformanceModule, StrategyModule, OrgModule, MdmModule, AuditModule],
  controllers: [IncentiveController],
  providers: [IncentiveService, PayoutService, IncentiveHealthService],
  exports: [IncentiveHealthService],
})
export class IncentiveModule {}
