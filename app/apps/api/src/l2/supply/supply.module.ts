import { Module } from '@nestjs/common';
import { ConfigModule } from '../../platform/config/config.module';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { SalesModule } from '../sales/sales.module';
import { ForecastModule } from '../forecast/forecast.module';
import { SupplyController } from './supply.controller';
import { SupplyService } from './supply.service';

/** D7 采购 / D8 仓储（阶段 3 ② 只读镜像）：领星采购单、入库单、供应商、库存快照；供应商绩效与库存指标。 */
@Module({
  imports: [IngestModule, ConfigModule, SalesModule, ForecastModule],
  controllers: [SupplyController],
  providers: [SupplyService],
  exports: [SupplyService],
})
export class SupplyModule {}
