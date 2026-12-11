import { Module } from '@nestjs/common';
import { AuditModule } from '../../audit/audit.module';
import { ConfigModule } from '../../config/config.module';
import { TodoModule } from '../../todo/todo.module';
import { OrgSwitchController } from './switch.controller';
import { OrgSwitchService } from './switch.service';
import { OrgSwitchTodos } from './switch.todos';

/** 组织切换预演（schema platform_org，迁移随 platform/org）：草稿组织 → 人员映射 → 影响预演 → 审批 → 定时生效。 */
@Module({
  imports: [AuditModule, ConfigModule, TodoModule],
  controllers: [OrgSwitchController],
  providers: [OrgSwitchService, OrgSwitchTodos],
  exports: [OrgSwitchService],
})
export class OrgSwitchModule {}
