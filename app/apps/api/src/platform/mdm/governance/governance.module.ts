import { Module } from '@nestjs/common';
import { AuditModule } from '../../audit/audit.module';
import { OrgModule } from '../../org/org.module';
import { TodoModule } from '../../todo/todo.module';
import { MdmModule } from '../mdm.module';
import { GovernanceController } from './governance.controller';
import { GovernanceService } from './governance.service';
import { GovernanceTodos } from './governance.todos';

/** 产品主数据治理（schema platform_mdm，迁移随 platform/mdm）：质量检查、产品树、变更申请与审批、变更日志。 */
@Module({
  imports: [MdmModule, OrgModule, AuditModule, TodoModule],
  controllers: [GovernanceController],
  providers: [GovernanceService, GovernanceTodos],
})
export class MdmGovernanceModule {}
