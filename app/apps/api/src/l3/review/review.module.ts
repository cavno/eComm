import { Module } from '@nestjs/common';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { IncentiveModule } from '../incentive/incentive.module';
import { StrategyModule } from '../strategy/strategy.module';
import { ReviewController } from './review.controller';
import { ReviewService } from './review.service';

@Module({
  imports: [MetricsModule, MdmModule, StrategyModule, IncentiveModule],
  controllers: [ReviewController],
  providers: [ReviewService],
})
export class ReviewModule {}
