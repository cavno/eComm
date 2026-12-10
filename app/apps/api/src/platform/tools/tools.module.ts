import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { RegistryModule } from '../registry/registry.module';
import { ToolsController } from './tools.controller';

@Module({ imports: [RegistryModule, AuditModule], controllers: [ToolsController] })
export class ToolsModule {}
