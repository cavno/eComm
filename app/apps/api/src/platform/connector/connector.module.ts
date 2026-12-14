import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { IngestModule } from '../ingest/ingest.module';
import { ConnectorController } from './connector.controller';
import { ConnectorService } from './connector.service';
import { SpApiClient } from './spapi.client';

/** 外部数据连接器：亚马逊 SP-API 报告 → 导入中心的同一批导入器（SP-API 接入评估 §4）。 */
@Module({ imports: [IngestModule, AuditModule], controllers: [ConnectorController], providers: [SpApiClient, ConnectorService], exports: [ConnectorService, SpApiClient] })
export class ConnectorModule {}
