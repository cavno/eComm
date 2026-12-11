import { Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { ConfigModule } from '../../platform/config/config.module';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { TodoModule } from '../../platform/todo/todo.module';
import { AdsModule } from '../ads/ads.module';
import { KeywordsController } from './keywords.controller';
import { KeywordsService } from './keywords.service';
import { KeywordsTodos } from './keywords.todos';

/** D3 流量与关键词：搜索词报告、关键词规则包、批处理作业、建议审核与 Bulk 导出。 */
@Module({
  imports: [IngestModule, ConfigModule, MdmModule, AuditModule, TodoModule, AdsModule],
  controllers: [KeywordsController],
  providers: [KeywordsService, KeywordsTodos],
  exports: [KeywordsService],
})
export class KeywordsModule {}
