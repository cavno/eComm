import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { OrgModule } from '../org/org.module';
import { MdmController } from './mdm.controller';
import { MdmService } from './mdm.service';
import { MdmQualityRegistry } from './quality.registry';

@Module({ imports: [OrgModule, AuditModule], controllers: [MdmController], providers: [MdmService, MdmQualityRegistry], exports: [MdmService, MdmQualityRegistry] })
export class MdmModule {}
