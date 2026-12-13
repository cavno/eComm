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
import { MarketingModule } from '../../l2/marketing/marketing.module';
import { SupplyModule } from '../../l2/supply/supply.module';
import { ComplianceModule } from '../../l2/compliance/compliance.module';
import { OrgModule } from '../../platform/org/org.module';
import { RulesModule } from '../../platform/rules/rules.module';
import { StrategyAdPolicy } from './ads.policy';
import { StrategyMapService } from './strategy-map.service';
import { StrategyController } from './strategy.controller';
import { StrategyService } from './strategy.service';

@Module({
  imports: [TodoModule, ConfigModule, MdmModule, MetricsModule, PlanningModule, AuditModule, AdsModule, LifecycleModule, ForecastModule, MarketingModule, ComplianceModule, OrgModule, RulesModule, SupplyModule],
  controllers: [StrategyController],
  providers: [StrategyTodos, StrategyService, StrategyAdPolicy, StrategyMapService],
  exports: [StrategyService],
})
export class StrategyModule {}
