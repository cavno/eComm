import { Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { ConfigModule } from '../../platform/config/config.module';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { TodoModule } from '../../platform/todo/todo.module';
import { AdsModule } from '../ads/ads.module';
import { LifecycleController } from './lifecycle.controller';
import { LifecycleService } from './lifecycle.service';
import { LifecycleTodos } from './lifecycle.todos';

/** D5 运营生命周期：建议角色以 LifecycleService.suggestions 对外提供，供 L3 组合评审使用。 */
@Module({
  imports: [IngestModule, ConfigModule, MdmModule, AuditModule, TodoModule, AdsModule],
  controllers: [LifecycleController],
  providers: [LifecycleService, LifecycleTodos],
  exports: [LifecycleService],
})
export class LifecycleModule {}
