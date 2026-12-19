import { DynamicModule, Module } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from './config';
import { AuditModule } from './platform/audit/audit.module';
import { DbModule } from './platform/db/db.module';
import { HealthController } from './platform/health/health.controller';
import { IdentityModule } from './platform/identity/identity.module';
import { RegistryModule } from './platform/registry/registry.module';
import { ToolsModule } from './platform/tools/tools.module';
import { OrgModule } from './platform/org/org.module';
import { MdmModule } from './platform/mdm/mdm.module';
import { MdmGovernanceModule } from './platform/mdm/governance/governance.module';
import { OrgSwitchModule } from './platform/org/switch/switch.module';
import { ConfigModule } from './platform/config/config.module';
import { IngestModule } from './platform/ingest/ingest.module';
import { MetricsModule } from './platform/metrics/metrics.module';
import { TodoModule } from './platform/todo/todo.module';
import { TicketModule } from './platform/ticket/ticket.module';
import { RulesModule } from './platform/rules/rules.module';
import { SalesModule } from './l2/sales/sales.module';
import { AdsModule } from './l2/ads/ads.module';
import { ComplianceModule } from './l2/compliance/compliance.module';
import { LifecycleModule } from './l2/lifecycle/lifecycle.module';
import { ForecastModule } from './l2/forecast/forecast.module';
import { KeywordsModule } from './l2/keywords/keywords.module';
import { MarketingModule } from './l2/marketing/marketing.module';
import { FinanceModule } from './l2/finance/finance.module';
import { SupplyModule } from './l2/supply/supply.module';
import { CsModule } from './l2/cs/cs.module';
import { ListingModule } from './l2/listing/listing.module';
import { DiligenceModule } from './l2/diligence/diligence.module';
import { ConnectorModule } from './platform/connector/connector.module';
import { PlanningModule } from './l3/planning/planning.module';
import { StrategyModule } from './l3/strategy/strategy.module';
import { AttributionModule } from './l3/attribution/attribution.module';
import { PerformanceModule } from './l3/performance/performance.module';
import { IncentiveModule } from './l3/incentive/incentive.module';
import { ReviewModule } from './l3/review/review.module';
import { AnalysisModule } from './l3/analysis/analysis.module';

/**
 * 模块化单体根模块。L1 平台模块在此装配；后续 L2 业务域、L3 经营管理域
 * 各自作为独立 Nest 模块（独立 schema、独立 API 前缀）加入 imports。
 */
@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [
        DbModule,
        AuditModule,
        IdentityModule,
        RegistryModule,
        ToolsModule,
        OrgModule,
        MdmModule,
        MdmGovernanceModule,
        OrgSwitchModule,
        ConfigModule,
        IngestModule,
        MetricsModule,
        TodoModule,
        TicketModule,
        RulesModule,
        SalesModule,
        AdsModule,
        ComplianceModule,
        LifecycleModule,
        ForecastModule,
        KeywordsModule,
        MarketingModule,
        FinanceModule,
        SupplyModule,
        CsModule,
        ListingModule,
        DiligenceModule,
        ConnectorModule,
        PlanningModule,
        StrategyModule,
        AttributionModule,
        PerformanceModule,
        IncentiveModule,
        ReviewModule,
        AnalysisModule,
      ],
      controllers: [HealthController],
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
    };
  }
}
