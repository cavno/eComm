import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ConfigModule } from '../config/config.module';
import { MdmModule } from '../mdm/mdm.module';
import { TodoModule } from '../todo/todo.module';
import { RulesController } from './rules.controller';
import { RuleSubjectRegistry } from './rules.registry';
import { RulesService } from './rules.service';
import { RulesSetup } from './rules.todos';

@Module({
  imports: [ConfigModule, MdmModule, AuditModule, TodoModule],
  controllers: [RulesController],
  providers: [RuleSubjectRegistry, RulesService, RulesSetup],
  exports: [RuleSubjectRegistry, RulesService],
})
export class RulesModule {}
