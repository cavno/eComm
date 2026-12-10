import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ConfigController } from './config.controller';
import { ConfigRegistry } from './config.registry';
import { ConfigService } from './config.service';

@Module({ imports: [AuditModule], controllers: [ConfigController], providers: [ConfigRegistry, ConfigService], exports: [ConfigRegistry, ConfigService] })
export class ConfigModule {}
