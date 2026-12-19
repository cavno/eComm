import { Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { ConfigModule } from '../../platform/config/config.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { OrgModule } from '../../platform/org/org.module';
import { TodoModule } from '../../platform/todo/todo.module';
import { LifecycleModule } from '../lifecycle/lifecycle.module';
import { DiligenceController } from './diligence.controller';
import { DiligenceService } from './diligence.service';
import { DiligenceTodos } from './diligence.todos';

/** D1 市场尽调与立项：尽调档案、记分卡（配置治理）、立项评审与开发名额、判决书 → 新品发射项目。 */
@Module({
  imports: [AuditModule, ConfigModule, MdmModule, OrgModule, TodoModule, LifecycleModule],
  controllers: [DiligenceController],
  providers: [DiligenceService, DiligenceTodos],
  exports: [DiligenceService],
})
export class DiligenceModule {}
