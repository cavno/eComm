import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { OrgModule } from '../org/org.module';
import { MdmController } from './mdm.controller';
import { MdmService } from './mdm.service';

@Module({ imports: [OrgModule, AuditModule], controllers: [MdmController], providers: [MdmService], exports: [MdmService] })
export class MdmModule {}
