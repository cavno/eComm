import { Module } from '@nestjs/common';
import { ConfigModule } from '../../platform/config/config.module';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { TodoModule } from '../../platform/todo/todo.module';
import { ListingController } from './listing.controller';
import { ListingService } from './listing.service';
import { ListingTodos } from './listing.todos';

/** D2 Listing 变更日志（SP-API S3）：每日全部 Listing 报告快照，相邻快照逐字段比较，系统外改动可见化。 */
@Module({
  imports: [IngestModule, ConfigModule, TodoModule, MdmModule],
  controllers: [ListingController],
  providers: [ListingService, ListingTodos],
  exports: [ListingService],
})
export class ListingModule {}
