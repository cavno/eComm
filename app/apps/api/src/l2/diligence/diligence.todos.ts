import { Injectable, OnModuleInit } from '@nestjs/common';
import { TodoRegistry } from '../../platform/todo/todo.registry';
import { DiligenceService } from './diligence.service';

/**
 * 待办：
 *   diligence_review  待立项评审的尽调档案 → 有评审权限、数据范围覆盖目标事业部、非本人提交的运营经理 / 总监；
 *   diligence_launch  已立项未生成发射项目的档案 → 负责人 / 创建人（立项后 14 天内应排定发射）。
 */
@Injectable()
export class DiligenceTodos implements OnModuleInit {
  constructor(
    private readonly svc: DiligenceService,
    private readonly todos: TodoRegistry,
  ) {}
  onModuleInit() {
    const { svc } = this;
    this.todos.register({
      kind: 'diligence_review',
      name: '立项评审',
      module: 'l2.diligence',
      slaDays: 3,
      async mine(ctx) {
        if (!ctx.has('l2.diligence.decide')) return [];
        const out = [];
        for (const d of await svc.pendingReview()) {
          if (!(await svc.canDecideRow(ctx.user, d))) continue;
          out.push({
            ref: `diligence_review:${d.id}:${d.submittedAt}`,
            title: `立项评审：${d.name}（${d.code}）`,
            detail: `${d.ownerName} 提交 · 目标 ${d.buName ?? d.buUnit} · 系统判决 ${d.snapshot?.result.verdictName ?? ''} ${d.total ?? ''} 分`,
            route: `/product/diligence?id=${d.id}`,
            createdAt: d.submittedAt!,
          });
        }
        return out;
      },
      async open() {
        return (await svc.pendingReview()).map((d) => ({ createdAt: d.submittedAt!, assigneeLabel: '运营经理 / 总监' }));
      },
    });
    this.todos.register({
      kind: 'diligence_launch',
      name: '立项后排定发射',
      module: 'l2.diligence',
      slaDays: 14,
      async mine(ctx) {
        if (!ctx.has('l2.diligence.manage')) return [];
        const out = [];
        for (const d of await svc.approvedNotLaunched()) {
          if (!(await svc.isMineRow(ctx.user, d))) continue;
          out.push({
            ref: `diligence_launch:${d.id}`,
            title: `已立项，生成新品发射项目：${d.name}`,
            detail: `${d.decidedName ?? ''} 批准（占用 ${d.slotQuarter ?? ''} 开发名额）；在主数据登记父 ASIN 后生成发射项目，判决书参数自动带入`,
            route: `/product/diligence?id=${d.id}`,
            createdAt: d.decidedAt!,
          });
        }
        return out;
      },
      async open() {
        return (await svc.approvedNotLaunched()).map((d) => ({ createdAt: d.decidedAt!, assigneeLabel: d.ownerName }));
      },
    });
  }
}
