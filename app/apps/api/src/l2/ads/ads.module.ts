import { Module } from '@nestjs/common';
import { AdsQuality } from './ads.quality';
import { AuditModule } from '../../platform/audit/audit.module';
import { ConfigModule } from '../../platform/config/config.module';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { RulesModule } from '../../platform/rules/rules.module';
import { TodoModule } from '../../platform/todo/todo.module';
import { SalesModule } from '../sales/sales.module';
import { AdsController } from './ads.controller';
import { AdsService } from './ads.service';
import { AdsRuleSubjects } from './ads.subjects';
import { AdPolicyRegistry } from './policy.registry';
import { AdStrategyController } from './strategy.controller';
import { AdStrategyService } from './strategy.service';
import { AdStrategySetup } from './strategy.todos';

@Module({
  imports: [IngestModule, MdmModule, MetricsModule, SalesModule, RulesModule, ConfigModule, AuditModule, TodoModule],
  controllers: [AdsController, AdStrategyController],
  providers: [AdsQuality, AdsService, AdsRuleSubjects, AdPolicyRegistry, AdStrategyService, AdStrategySetup],
  exports: [AdsService, AdPolicyRegistry, AdStrategyService],
})
export class AdsModule {}
