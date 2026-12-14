import { Injectable, OnModuleInit } from '@nestjs/common';
import { MdmService } from '../../platform/mdm/mdm.service';
import { TodoRegistry } from '../../platform/todo/todo.registry';
import { ListingService } from './listing.service';

/**
 * 待办：最近一份 Listing 快照里变为不可售（或从报告中消失）的 Listing，按店铺 × 父 ASIN 一条，
 * 派给数据范围覆盖该父 ASIN 的运营与运营经理；恢复可售后自动消除，持续不可售超过 7 天不再提醒。
 */
@Injectable()
export class ListingTodos implements OnModuleInit {
  constructor(
    private readonly svc: ListingService,
    private readonly mdm: MdmService,
    private readonly todos: TodoRegistry,
  ) {}
  onModuleInit() {
    const { svc, mdm } = this;
    this.todos.register({
      kind: 'listing_inactive',
      name: 'Listing 变为不可售',
      module: 'l2.listing',
      slaDays: 1,
      async mine(ctx) {
        if (!ctx.has('l2.listing.view')) return [];
        if (!ctx.user.roles.includes('operator') && !ctx.user.roles.includes('ops_manager')) return [];
        const list = await svc.inactiveLatest();
        if (!list.length) return [];
        const visible = await mdm.parentsInScope(ctx.user);
        return list
          .filter((g) => !visible || (g.parentAsin != null && visible.has(g.parentAsin)))
          .map((g) => ({
            ref: `listing_inactive:${g.shop}:${g.parentAsin ?? ''}:${g.day}`,
            title: `${g.shop} ${g.parentName ?? g.parentAsin ?? '未登记父 ASIN'} 有 ${g.mskus.length} 个 Listing 变为不可售`,
            detail: `${g.mskus.join('、')}；${g.since} 的快照里还可售，${g.day} 的快照里不可售；在 Seller Central 查看原因（缺货、合规、价格异常等）并处理`,
            route: `/listing/changes?flag=inactive&shop=${encodeURIComponent(g.shop)}${g.parentAsin ? `&parent=${encodeURIComponent(g.parentAsin)}` : ''}`,
            createdAt: g.day,
          }));
      },
      async open() {
        return (await svc.inactiveLatest()).map((g) => ({ createdAt: g.day, assigneeLabel: '运营 / 运营经理' }));
      },
    });
  }
}
