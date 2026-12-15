import { Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { ConfigModule } from '../../platform/config/config.module';
import { IngestModule } from '../../platform/ingest/ingest.module';
import { MdmModule } from '../../platform/mdm/mdm.module';
import { TodoModule } from '../../platform/todo/todo.module';
import { SalesModule } from '../sales/sales.module';
import { AccrualService } from './accrual.service';
import { FinanceTodos } from './finance.todos';
import { ReimbursementService } from './reimbursement.service';
import { SalesRebuildController } from './rebuild.controller';
import { SalesRebuildService } from './rebuild.service';
import { SettlementController } from './settlement.controller';
import { SettlementQuality } from './settlement.quality';
import { SettlementService } from './settlement.service';

/** D11 财务（阶段 3 ① 只读切片）：结算中心——结算交易导入、费用项归类、与销售明细对账、回款跟踪；逐单计提台账（发货 ↔ 结算）；FBA 赔偿（与结算逐笔对账、待索赔线索）；销售明细重建（SP-API S4）。 */
@Module({
  imports: [IngestModule, ConfigModule, MdmModule, SalesModule, TodoModule, AuditModule],
  controllers: [SettlementController, SalesRebuildController],
  providers: [SettlementService, AccrualService, ReimbursementService, SalesRebuildService, SettlementQuality, FinanceTodos],
  exports: [SettlementService, AccrualService, ReimbursementService, SalesRebuildService],
})
export class FinanceModule {}
