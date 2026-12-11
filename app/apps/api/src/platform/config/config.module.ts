import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ConfigController } from './config.controller';
import { ConfigRegistry } from './config.registry';
import { ConfigService } from './config.service';
import { ConfigTodos } from './config.todos';
import { TodoModule } from '../todo/todo.module';

@Module({ imports: [AuditModule, TodoModule], controllers: [ConfigController], providers: [ConfigRegistry, ConfigService, ConfigTodos], exports: [ConfigRegistry, ConfigService] })
export class ConfigModule {}
