import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigRegistry } from '../../platform/config/config.registry';
import { AuthUser } from '../../platform/identity/permissions';
import { TodoProvider, TodoRegistry } from '../../platform/todo/todo.registry';
import { AD_STRATEGY, validateAdStrategy } from './strategy.config';
import { AdStrategyService } from './strategy.service';

const SYSTEM: AuthUser = { id: '00000000-0000-0000-0000-000000000000', username: 'system', displayName: '系统', roles: [], permissions: ['*'] };

/** 广告熔断待办：最新数据日触发熔断的投放，按父 ASIN 汇总派给有优化权限且在数据范围内的人。 */
export function adTodos(s: AdStrategyService): TodoProvider[] {
  const group = (trips: Awaited<ReturnType<AdStrategyService['breakerTrips']>>['trips']) => {
    const by = new Map<string, typeof trips>();
    for (const t of trips) by.set(t.parentAsin, [...(by.get(t.parentAsin) ?? []), t]);
    return by;
  };
  return [
    {
      kind: 'ad_breaker',
      name: '广告熔断待处理',
      module: 'l2.ads',
      slaDays: 3,
      async mine(ctx) {
        if (!ctx.has('l2.ads.optimize')) return [];
        const { asOf, trips } = await s.breakerTrips(ctx.user);
        return [...group(trips)].map(([asin, ts]) => ({
          ref: `ad_breaker:${asin}:${asOf}`,
          title: `广告熔断：${ts[0].parentName}（${ts.length} 个投放）`,
          detail: `点击充足但 CVR 远低于父 ASIN 基准，停止加价并做 Listing 诊断 · 数据截至 ${asOf}`,
          route: `/ads/strategy?tab=diagnosis&parent=${asin}`,
          createdAt: asOf ? `${asOf}T00:00:00+08:00` : null,
        }));
      },
      async open() {
        const { asOf, trips } = await s.breakerTrips(SYSTEM);
        return [...group(trips)].map(() => ({ createdAt: asOf ? `${asOf}T00:00:00+08:00` : null, assigneeLabel: '广告投放（熔断处理）' }));
      },
    },
  ];
}

@Injectable()
export class AdStrategySetup implements OnModuleInit {
  constructor(
    private readonly s: AdStrategyService,
    private readonly todos: TodoRegistry,
    private readonly configTypes: ConfigRegistry,
  ) {}
  onModuleInit() {
    this.configTypes.register({
      code: AD_STRATEGY,
      name: '广告策略包',
      module: 'l2.ads',
      description: '保守 / 敏捷两套预设（窗口、最少点击、优化间隔、调价护栏与阻尼）、角色 → 策略包、数据准入与大促日历、熔断器、目标 ACOS 锚点、老品三本账配比与舱位归账；准入 / 大数定律 / 熔断不可关闭',
      lockByPeriod: false,
      validate: validateAdStrategy,
    });
    this.todos.register(...adTodos(this.s));
  }
}
