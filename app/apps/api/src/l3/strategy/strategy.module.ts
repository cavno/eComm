import { Module } from '@nestjs/common';
import { TodoModule } from '../../platform/todo/todo.module';
import { StrategyTodos } from './strategy.todos';
import { AuditModule } from '../../platform/audit/audit.module';
import { ConfigModule } from '../../platform/config/config.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { PlanningModule } from '../planning/planning.module';
import { AdsModule } from '../../l2/ads/ads.module';
import { LifecycleModule } from '../../l2/lifecycle/lifecycle.module';
import { ForecastModule } from '../../l2/forecast/forecast.module';
import { StrategyAdPolicy } from './ads.policy';
import { StrategyController } from './strategy.controller';
import { StrategyService } from './strategy.service';

@Module({
  imports: [TodoModule, ConfigModule, MdmModule, MetricsModule, PlanningModule, AuditModule, AdsModule, LifecycleModule, ForecastModule],
  controllers: [StrategyController],
  providers: [StrategyTodos, StrategyService, StrategyAdPolicy],
  exports: [StrategyService],
})
export class StrategyModule {}
