import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { AuthUser, hasPermission } from '../identity/permissions';
import { MdmService } from '../mdm/mdm.service';
import { OrgService } from '../org/org.service';
import { TodoContext, TodoRegistry } from './todo.registry';

const DAY = 86400000;
const iso = (v: string | Date | null | undefined) => (v == null ? null : new Date(v).toISOString());
const round1 = (v: number) => Math.round(v * 10) / 10;

/**
 * 待办中心：汇总各模块登记的待办类型，派发到当前用户；超过截止日（或 SLA）为逾期。
 * 待办阻塞时长（PRD v2.0 §5.5）= 未完成待办的等待天数，按待办类型与承办岗位统计。
 */
@Injectable()
export class TodoService {
  constructor(
    private readonly db: DbService,
    private readonly registry: TodoRegistry,
    private readonly mdm: MdmService,
    private readonly org: OrgService,
  ) {}

  private async context(user: AuthUser): Promise<TodoContext> {
    const ctx = await this.org.contextForUser(user.id);
    const scope = await this.mdm.scopeFor(user, 'platform.metrics.view_all');
    let visible: Set<string> | null = null;
    if (!scope.all) {
      visible = await this.org.employeeIdsInUnits(scope.units);
      if (ctx?.employeeId) visible.add(ctx.employeeId);
    }
    return { user, employeeId: ctx?.employeeId ?? null, has: (p) => hasPermission(user.permissions, p), visibleEmployees: visible };
  }

  async mine(user: AuthUser) {
    const ctx = await this.context(user);
    const now = Date.now();
    const items = [];
    const errors: string[] = [];
    for (const p of this.registry.list()) {
      let rows;
      try {
        rows = await p.mine(ctx);
      } catch (e) {
        errors.push(`${p.name}：${(e as Error).message}`);
        continue;
      }
      for (const r of rows) {
        const createdAt = iso(r.createdAt);
        const dueAt = iso(r.dueAt) ?? (createdAt ? new Date(new Date(createdAt).getTime() + p.slaDays * DAY).toISOString() : null);
        items.push({
          kind: p.kind,
          kindName: p.name,
          module: p.module,
          ref: r.ref,
          title: r.title,
          detail: r.detail ?? '',
          route: r.route,
          createdAt,
          dueAt,
          ageDays: createdAt ? round1((now - new Date(createdAt).getTime()) / DAY) : null,
          overdue: dueAt ? new Date(dueAt).getTime() < now : false,
        });
      }
    }
    items.sort((a, b) => Number(b.overdue) - Number(a.overdue) || String(a.dueAt ?? '9').localeCompare(String(b.dueAt ?? '9')));
    const byKind = new Map<string, { kind: string; name: string; module: string; count: number; overdue: number }>();
    for (const i of items) {
      const k = byKind.get(i.kind) ?? { kind: i.kind, name: i.kindName, module: i.module, count: 0, overdue: 0 };
      k.count++;
      if (i.overdue) k.overdue++;
      byKind.set(i.kind, k);
    }
    return { total: items.length, overdue: items.filter((i) => i.overdue).length, byKind: [...byKind.values()], items, errors };
  }

  async count(user: AuthUser) {
    const m = await this.mine(user);
    return { total: m.total, overdue: m.overdue };
  }

  /** 待办阻塞时长：按待办类型（未完成数、平均 / 最长等待、逾期数、近 90 天平均办理时长）与承办岗位。 */
  async stats() {
    const now = Date.now();
    const since = new Date(now - 90 * DAY).toISOString();
    const positions = new Map(
      (
        await this.db.query<{ employeeId: string; position: string }>(
          `SELECT DISTINCT ON (a.employee_id) a.employee_id AS "employeeId", p.name AS position
             FROM platform_org.assignments a JOIN platform_org.positions p ON p.code = a.position_code
            WHERE a.valid_from <= current_date AND (a.valid_to IS NULL OR a.valid_to >= current_date)
            ORDER BY a.employee_id, a.is_primary DESC`,
        )
      ).map((r) => [r.employeeId, r.position]),
    );
    const kinds = [];
    const byPos = new Map<string, { assignee: string; open: number; ageSum: number; maxAge: number; overdue: number }>();
    for (const p of this.registry.list()) {
      const open = await p.open();
      const ages = open.map((o) => (o.createdAt ? (now - new Date(o.createdAt).getTime()) / DAY : 0));
      const done = p.completed ? await p.completed(since) : [];
      const cycles = done.map((d) => (new Date(d.endedAt).getTime() - new Date(d.startedAt).getTime()) / DAY).filter((x) => x >= 0);
      kinds.push({
        kind: p.kind,
        name: p.name,
        module: p.module,
        slaDays: p.slaDays,
        open: open.length,
        avgAgeDays: ages.length ? round1(ages.reduce((s, v) => s + v, 0) / ages.length) : null,
        maxAgeDays: ages.length ? round1(Math.max(...ages)) : null,
        overdue: ages.filter((a) => a > p.slaDays).length,
        completed90: cycles.length,
        avgCycleDays: cycles.length ? round1(cycles.reduce((s, v) => s + v, 0) / cycles.length) : null,
      });
      open.forEach((o, i) => {
        const label = (o.assigneeEmployeeId && positions.get(o.assigneeEmployeeId)) || o.assigneeLabel;
        const x = byPos.get(label) ?? { assignee: label, open: 0, ageSum: 0, maxAge: 0, overdue: 0 };
        x.open++;
        x.ageSum += ages[i];
        x.maxAge = Math.max(x.maxAge, ages[i]);
        if (ages[i] > p.slaDays) x.overdue++;
        byPos.set(label, x);
      });
    }
    return {
      kinds,
      byAssignee: [...byPos.values()]
        .map((x) => ({ assignee: x.assignee, open: x.open, avgAgeDays: round1(x.ageSum / x.open), maxAgeDays: round1(x.maxAge), overdue: x.overdue }))
        .sort((a, b) => b.avgAgeDays - a.avgAgeDays),
    };
  }
}
