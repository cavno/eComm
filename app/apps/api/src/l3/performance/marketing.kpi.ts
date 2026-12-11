import { Injectable, OnModuleInit } from '@nestjs/common';
import { MarketingService } from '../../l2/marketing/marketing.service';
import { KpiInputRegistry } from './kpi-input.registry';

/**
 * EDM 邮件营销 / 社区运营岗位的专项指标来自站外营销模块：类型“营销”，
 * 指标键：邮件打开率、邮件点击率、退订率、EDM归因销售额、会员净增长、会员活跃率、活动归因销售额、获客成本。
 */
@Injectable()
export class MarketingKpi implements OnModuleInit {
  constructor(
    private readonly marketing: MarketingService,
    private readonly registry: KpiInputRegistry,
  ) {}
  onModuleInit() {
    this.registry.register((period) => this.marketing.kpiInputs(period));
  }
}
