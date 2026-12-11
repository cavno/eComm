import { Module } from '@nestjs/common';
import { ConfigModule } from '../../platform/config/config.module';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { SalesModule } from '../sales/sales.module';
import { SettlementController } from './settlement.controller';
import { SettlementQuality } from './settlement.quality';
import { SettlementService } from './settlement.service';

/** D11 财务（阶段 3 ① 只读切片）：结算中心——结算交易导入、费用项归类、与销售明细对账、回款跟踪。 */
@Module({
  imports: [IngestModule, ConfigModule, MdmModule, SalesModule],
  controllers: [SettlementController],
  providers: [SettlementService, SettlementQuality],
  exports: [SettlementService],
})
export class FinanceModule {}
