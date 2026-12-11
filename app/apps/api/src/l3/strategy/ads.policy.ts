import { Injectable, OnModuleInit } from '@nestjs/common';
import { AdPolicyRegistry } from '../../l2/ads/policy.registry';
import { StrategyService } from './strategy.service';

/** 向 L2 广告提供组合角色与月度广告预算（资源额度），用于选择策略包、目标 ACOS 锚点与三本账配比。 */
@Injectable()
export class StrategyAdPolicy implements OnModuleInit {
  constructor(
    private readonly registry: AdPolicyRegistry,
    private readonly strategy: StrategyService,
  ) {}
  onModuleInit() {
    this.registry.register({
      roles: async (period) => new Map([...(await this.strategy.roleMap(period))].map(([k, v]) => [k, v as string])),
      budgets: async (period) => new Map(Object.entries((await this.strategy.quota(period))?.params.ad_budget ?? {})),
    });
  }
}
