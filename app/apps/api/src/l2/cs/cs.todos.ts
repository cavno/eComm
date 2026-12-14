import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { TodoRegistry } from '../../platform/todo/todo.registry';
import { CsService } from './cs.service';
import { ReviewService } from './review.service';

/**
 * 待办：差评 / 中评未回复（按店铺一条），派给该店铺的负责客服（客服参数 shop_agents）；店铺没有登记负责人时派给全体客服。
 * 回复在 Seller Central 完成，下一份 Feedback 报告带回“你的回复”后待办自动消失。
 */
@Injectable()
export class CsTodos implements OnModuleInit {
  constructor(
    private readonly cs: CsService,
    private readonly db: DbService,
    private readonly todos: TodoRegistry,
    private readonly reviews: ReviewService,
  ) {}
  onModuleInit() {
    const { cs, db } = this;
    const groups = async () => {
      const [{ n }] = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM l2_cs.feedback WHERE active`);
      if (!n) return [];
      const open = await cs.openFeedback();
      const by = new Map<string, { shop: string; n: number; neg: number; oldest: string; newest: string }>();
      for (const o of open) {
        const g = by.get(o.shop) ?? { shop: o.shop, n: 0, neg: 0, oldest: o.date, newest: o.date };
        g.n++;
        if (o.rating <= 2) g.neg++;
        if (o.date < g.oldest) g.oldest = o.date;
        if (o.date > g.newest) g.newest = o.date;
        by.set(o.shop, g);
      }
      return [...by.values()];
    };
    this.todos.register({
      kind: 'cs_feedback_open',
      name: '差评 / 中评待回复',
      module: 'l2.cs',
      slaDays: 2,
      async mine(ctx) {
        if (!ctx.has('l2.cs.view') || !ctx.user.roles.includes('customer_service')) return [];
        const { params } = await cs.settings();
        const [me] = ctx.employeeId ? await db.query<{ empNo: string }>(`SELECT emp_no AS "empNo" FROM platform_org.employees WHERE id = $1`, [ctx.employeeId]) : [];
        return (await groups())
          .filter((g) => {
            const agents = params.shop_agents[g.shop] ?? [];
            return !agents.length || (!!me && agents.includes(me.empNo));
          })
          .map((g) => ({
            ref: `cs_feedback_open:${g.shop}:${g.oldest}`,
            title: `${g.shop} 有 ${g.n} 条差评 / 中评未回复${g.neg ? `（其中差评 ${g.neg} 条）` : ''}`,
            detail: `最早 ${g.oldest}，最新 ${g.newest}；在 Seller Central 回复或申请移除，下一份 Feedback 报告导入后自动消除`,
            route: `/cs?tab=feedback&status=open&shop=${encodeURIComponent(g.shop)}`,
            createdAt: g.oldest,
          }));
      },
      async open() {
        const { params } = await cs.settings();
        return (await groups()).map((g) => ({ createdAt: g.oldest, assigneeLabel: (params.shop_agents[g.shop] ?? []).join('、') || '客服（未指定店铺负责人）' }));
      },
    });
    // 负面 Review 主题上升：派给客服（反馈给开发 / 供应商质量）和数据范围覆盖该父 ASIN 的运营经理；下一次主题快照不再上升时自动消除
    const reviews = this.reviews;
    this.todos.register({
      kind: 'cs_review_rising',
      name: '负面 Review 主题上升',
      module: 'l2.cs',
      slaDays: 7,
      async mine(ctx) {
        if (!ctx.has('l2.cs.view')) return [];
        const isCs = ctx.user.roles.includes('customer_service');
        if (!isCs && !ctx.user.roles.includes('ops_manager')) return [];
        const list = await reviews.rising();
        if (!list.length) return [];
        const visible = isCs ? null : await reviews.visibleParents(ctx.user);
        return list
          .filter((r) => !visible || (r.mapped && visible.has(r.parentAsin)))
          .map((r) => ({
            ref: `cs_review_rising:${r.parentAsin}:${r.marketplace}:${r.snapDate}`,
            title: `${r.parentName}（${r.marketplace}）负面 Review 主题上升：${r.rising.map((x) => x.topic).join('、')}`,
            detail: r.rising.map((x) => `${x.topic} ${x.month} 提及占比 ${x.occurrence}%（+${x.rise} 个百分点）`).join('；') + '；查看评论摘录，反馈给开发 / 供应商质量',
            route: `/cs?tab=reviews&parent=${encodeURIComponent(r.parentAsin)}`,
            createdAt: r.snapDate,
          }));
      },
      async open() {
        return (await reviews.rising()).map((r) => ({ createdAt: r.snapDate, assigneeLabel: '客服 / 运营经理' }));
      },
    });
  }
}
