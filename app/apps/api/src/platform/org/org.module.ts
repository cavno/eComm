import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { IdentityModule } from '../identity/identity.module';
import { OrgController } from './org.controller';
import { OrgService } from './org.service';

@Module({ imports: [IdentityModule, AuditModule], controllers: [OrgController], providers: [OrgService], exports: [OrgService] })
export class OrgModule {}
