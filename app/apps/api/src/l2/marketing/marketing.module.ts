import { Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { OrgModule } from '../../platform/org/org.module';
import { TodoModule } from '../../platform/todo/todo.module';
import { MarketingController } from './marketing.controller';
import { MarketingService } from './marketing.service';
import { MarketingTodos } from './marketing.todos';

/** D13 站外营销与品牌：营销活动、归因、邮件与会员 / 私域、按人指标。 */
@Module({
  imports: [IngestModule, MdmModule, OrgModule, AuditModule, TodoModule],
  controllers: [MarketingController],
  providers: [MarketingService, MarketingTodos],
  exports: [MarketingService],
})
export class MarketingModule {}
