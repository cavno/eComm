import { Injectable, OnModuleInit } from '@nestjs/common';
import { TodoRegistry } from '../../platform/todo/todo.registry';
import { LifecycleService } from './lifecycle.service';

/** 新品阶段门待签字：下一道门已到审理周且系统可判决，派给有签字权限、父 ASIN 在数据范围内的人。 */
@Injectable()
export class LifecycleTodos implements OnModuleInit {
  constructor(
    private readonly s: LifecycleService,
    private readonly todos: TodoRegistry,
  ) {}
  onModuleInit() {
    const s = this.s;
    this.todos.register({
      kind: 'launch_gate',
      name: '新品阶段门待签字',
      module: 'l2.lifecycle',
      slaDays: 3,
      async mine(ctx) {
        if (!ctx.has('l2.lifecycle.decide')) return [];
        const due = await s.dueGates(ctx.user);
        return due.map((l) => ({
          ref: `launch_gate:${l.id}:${l.gate}`,
          title: `${l.parentName} ${l.gate} 待签字`,
          detail: `${l.name} · 第 ${l.week} 周 · 系统判决：${l.nextGate?.verdict ?? ''}`,
          route: `/lifecycle/launches/${l.id}`,
          createdAt: l.nextGate?.dueSince ? `${l.nextGate.dueSince}T00:00:00+08:00` : null,
        }));
      },
      async open() {
        return (await s.openGates()).map((l) => ({ createdAt: l.nextGate?.dueSince ? `${l.nextGate.dueSince}T00:00:00+08:00` : null, assigneeLabel: '运营经理（阶段门签字）' }));
      },
    });
  }
}
