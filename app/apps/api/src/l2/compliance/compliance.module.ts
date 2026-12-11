import { Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { ConfigModule } from '../../platform/config/config.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { TodoModule } from '../../platform/todo/todo.module';
import { ComplianceController } from './compliance.controller';
import { ComplianceService } from './compliance.service';
import { ComplianceSetup } from './compliance.todos';

/** 认证阻断以 ComplianceService.gate 对外提供（CertGate），供计划 / 采购 / 发货模块在审批前调用。 */
@Module({ imports: [ConfigModule, MdmModule, AuditModule, TodoModule], controllers: [ComplianceController], providers: [ComplianceService, ComplianceSetup], exports: [ComplianceService] })
export class ComplianceModule {}
