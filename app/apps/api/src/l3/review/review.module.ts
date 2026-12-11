import { Module } from '@nestjs/common';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { OrgModule } from '../../platform/org/org.module';
import { AuditModule } from '../../platform/audit/audit.module';
import { IncentiveModule } from '../incentive/incentive.module';
import { StrategyModule } from '../strategy/strategy.module';
import { ReviewController } from './review.controller';
import { PackService } from './pack.service';
import { ReviewService } from './review.service';

@Module({
  imports: [MetricsModule, MdmModule, OrgModule, AuditModule, StrategyModule, IncentiveModule],
  controllers: [ReviewController],
  providers: [ReviewService, PackService],
})
export class ReviewModule {}
