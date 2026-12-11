import { Module } from '@nestjs/common';
import { TodoModule } from '../../platform/todo/todo.module';
import { StrategyTodos } from './strategy.todos';
import { AuditModule } from '../../platform/audit/audit.module';
import { ConfigModule } from '../../platform/config/config.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { MetricsModule } from '../../platform/metrics/metrics.module';
import { PlanningModule } from '../planning/planning.module';
import { StrategyController } from './strategy.controller';
import { StrategyService } from './strategy.service';

@Module({
  imports: [TodoModule, ConfigModule, MdmModule, MetricsModule, PlanningModule, AuditModule],
  controllers: [StrategyController],
  providers: [StrategyTodos, StrategyService],
  exports: [StrategyService],
})
export class StrategyModule {}
