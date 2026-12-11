import { Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { ConfigModule } from '../../platform/config/config.module';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { OrgModule } from '../../platform/org/org.module';
import { TodoModule } from '../../platform/todo/todo.module';
import { AdsModule } from '../ads/ads.module';
import { ComplianceModule } from '../compliance/compliance.module';
import { LifecycleModule } from '../lifecycle/lifecycle.module';
import { SalesModule } from '../sales/sales.module';
import { ForecastController } from './forecast.controller';
import { ForecastService } from './forecast.service';
import { ForecastTodos } from './forecast.todos';

/** D6 计划与预测：ForecastService.summary 供 L3 组合评审（S&OP），kpiInputs 供绩效专项指标。 */
@Module({
  imports: [IngestModule, ConfigModule, MdmModule, OrgModule, AuditModule, TodoModule, AdsModule, ComplianceModule, LifecycleModule, SalesModule],
  controllers: [ForecastController],
  providers: [ForecastService, ForecastTodos],
  exports: [ForecastService],
})
export class ForecastModule {}
