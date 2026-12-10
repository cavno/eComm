import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { IngestController } from './ingest.controller';
import { IngestRegistry } from './ingest.registry';
import { IngestService } from './ingest.service';

@Module({ imports: [AuditModule], controllers: [IngestController], providers: [IngestRegistry, IngestService], exports: [IngestRegistry] })
export class IngestModule {}
