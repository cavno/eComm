import { Injectable } from '@nestjs/common';

/**
 * 广告策略所需的经营上下文（依赖倒置）：组合角色与广告预算额度由 L3 战略模块提供，
 * L2 广告只依赖这个接口，不引用 L3 代码。未登记时角色视为未定、预算视为未配置。
 */
export interface AdPolicyContext {
  roles(period: string): Promise<Map<string, string>>;
  budgets(period: string): Promise<Map<string, number>>;
}

@Injectable()
export class AdPolicyRegistry {
  private ctx: AdPolicyContext | null = null;
  register(ctx: AdPolicyContext) {
    this.ctx = ctx;
  }
  async roles(period: string) {
    return (await this.ctx?.roles(period)) ?? new Map<string, string>();
  }
  async budgets(period: string) {
    return (await this.ctx?.budgets(period)) ?? new Map<string, number>();
  }
}
