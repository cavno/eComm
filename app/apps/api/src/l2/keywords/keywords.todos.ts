import { Injectable, OnModuleInit } from '@nestjs/common';
import { MdmService } from '../../platform/mdm/mdm.service';
import { TodoRegistry } from '../../platform/todo/todo.registry';
import { AdsService } from '../ads/ads.service';
import { KeywordsService } from './keywords.service';

const SYSTEM = { id: '', username: 'system', displayName: '系统', roles: [], permissions: ['*'] };

/** 待办：关键词建议待审核（数据范围内、有审核权限，每个作业 × 父 ASIN 一条）；批处理作业待运行（有新一月的搜索词报告，派给广告投放岗或数据范围覆盖全部父 ASIN 的人）。 */
@Injectable()
export class KeywordsTodos implements OnModuleInit {
  constructor(
    private readonly s: KeywordsService,
    private readonly ads: AdsService,
    private readonly todos: TodoRegistry,
    private readonly mdm: MdmService,
  ) {}
  onModuleInit() {
    const { s, ads, mdm } = this;
    this.todos.register(
      {
        kind: 'keyword_review',
        name: '关键词建议待审核',
        module: 'l2.keywords',
        slaDays: 3,
        async mine(ctx) {
          if (!ctx.has('l2.keywords.decide')) return [];
          return (await s.pendingGroups(ctx.user)).map((g) => ({
            ref: `keyword_review:${g.runId}:${g.parentAsin}`,
            title: `${g.name} 有 ${g.n} 条关键词建议待审核`,
            detail: `批处理作业 #${g.runId}（${g.period} 搜索词报告）：否定、收割建组与出价调整，通过后导出 Bulk 表`,
            route: `/keywords?parent=${g.parentAsin}&tab=review`,
            createdAt: g.createdAt,
          }));
        },
        async open() {
          return (await s.pendingGroups(SYSTEM)).map((g) => ({ createdAt: g.createdAt, assigneeLabel: '广告 / 运营（关键词审核）' }));
        },
      },
      {
        kind: 'keyword_run_due',
        name: '关键词批处理待运行',
        module: 'l2.keywords',
        slaDays: 3,
        async mine(ctx) {
          if (!ctx.has('l2.keywords.run')) return [];
          const due = await s.runDue();
          if (!due) return [];
          if (!ctx.user.roles.includes('advertiser')) {
            const visible = await ads.visibleParents(ctx.user, due.period);
            if (visible && visible.size < (await mdm.parentList()).length) return [];
          }
          return [{ ref: `keyword_run:${due.period}`, title: `${due.period} 搜索词报告已导入，运行关键词批处理`, detail: due.lastRunPeriod ? `上次作业 ${due.lastRunPeriod}` : '尚未运行过关键词批处理', route: '/keywords', createdAt: null }];
        },
        async open() {
          const due = await s.runDue();
          return due ? [{ createdAt: null, assigneeLabel: '广告投放（关键词批处理）' }] : [];
        },
      },
    );
  }
}
