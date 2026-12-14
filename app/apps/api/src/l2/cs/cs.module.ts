import { Module } from '@nestjs/common';
import { ConfigModule } from '../../platform/config/config.module';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { TodoModule } from '../../platform/todo/todo.module';
import { CsController } from './cs.controller';
import { CsService } from './cs.service';
import { CsTodos } from './cs.todos';

/** D10 客服与账户健康（阶段 3 ③）：SP-API 报告原格式导入，店铺 Feedback、退货、账户健康与回复时效，客服岗位考核取数。 */
@Module({
  imports: [IngestModule, ConfigModule, TodoModule],
  controllers: [CsController],
  providers: [CsService, CsTodos],
  exports: [CsService],
})
export class CsModule {}
