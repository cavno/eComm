import { Injectable, OnModuleInit } from '@nestjs/common';
import { MdmService } from '../../platform/mdm/mdm.service';
import { TodoRegistry } from '../../platform/todo/todo.registry';
import { AdsService } from '../ads/ads.service';
import { ForecastService } from './forecast.service';

/** 待办：补货建议待确认（数据范围内、有确认权限）；预测作业待运行（有更新的需求数据，派给计划岗或数据范围覆盖全部父 ASIN 的人）。 */
@Injectable()
export class ForecastTodos implements OnModuleInit {
  constructor(
    private readonly s: ForecastService,
    private readonly ads: AdsService,
    private readonly todos: TodoRegistry,
    private readonly mdm: MdmService,
  ) {}
  onModuleInit() {
    const { s, ads, mdm } = this;
    this.todos.register(
      {
        kind: 'replenish_confirm',
        name: '补货建议待确认',
        module: 'l2.forecast',
        slaDays: 3,
        async mine(ctx) {
          if (!ctx.has('l2.forecast.confirm')) return [];
          return (await s.pending(ctx.user))
            .filter((r) => r.suggestedQty > 0)
            .map((r) => ({
              ref: `replenishment:${r.id}`,
              title: `${r.parentName} 建议补货 ${r.suggestedQty} 件`,
              detail: `再订货点 ${Math.round(r.calc.rop)} − 可售 ${Math.round(r.calc.onhand)} − 在途 ${Math.round(r.calc.inbound)} · 服务水平 ${(r.calc.serviceLevel * 100).toFixed(0)}%`,
              route: `/forecast?parent=${r.parentAsin}`,
              createdAt: r.createdAt,
            }));
        },
        async open() {
          return (await s.pending({ id: '', username: 'system', displayName: '系统', roles: [], permissions: ['*'] }))
            .filter((r) => r.suggestedQty > 0)
            .map((r) => ({ createdAt: r.createdAt, assigneeLabel: '运营（补货确认）' }));
        },
      },
      {
        kind: 'forecast_run_due',
        name: '预测作业待运行',
        module: 'l2.forecast',
        slaDays: 3,
        async mine(ctx) {
          if (!ctx.has('l2.forecast.run')) return [];
          const due = await s.runDue();
          if (!due) return [];
          // 计划岗，或数据范围覆盖全部父 ASIN 的运营总监 / 经理
          if (!ctx.user.roles.includes('planner')) {
            const visible = await ads.visibleParents(ctx.user, due.month);
            if (visible && visible.size < (await mdm.parentList()).length) return [];
          }
          return [{ ref: `forecast_run:${due.month}`, title: `${due.month} 需求数据已导入，运行月销预测`, detail: due.lastRunAsOf ? `上次作业截止 ${due.lastRunAsOf}` : '尚未运行过预测作业', route: '/forecast', createdAt: null }];
        },
        async open() {
          const due = await s.runDue();
          return due ? [{ createdAt: null, assigneeLabel: '计划（预测作业）' }] : [];
        },
      },
    );
  }
}
