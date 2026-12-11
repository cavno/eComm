import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { TodoProvider, TodoRegistry } from '../todo/todo.registry';
import { ConfigRegistry } from './config.registry';

/** 配置治理待办：待审批的配置版本（审批人≠创建 / 编辑 / 提交人）。 */
export function configTodos(db: DbService, types: ConfigRegistry): TodoProvider[] {
  const typeName = (t: string) => types.get(t)?.name ?? t;
  return [
    {
      kind: 'config_approval',
      name: '配置审批',
      module: 'platform.config',
      slaDays: 3,
      async mine(ctx) {
        if (!ctx.has('platform.config.approve')) return [];
        const rows = await db.query<{ id: number; type: string; code: string; name: string; versionNo: number; effectiveFrom: string; submittedAt: Date; note: string | null }>(
          `SELECT v.id::int, s.type, s.code, s.name, v.version_no AS "versionNo", v.effective_from::text AS "effectiveFrom", v.submitted_at AS "submittedAt", v.note
             FROM platform_config.versions v JOIN platform_config.schemes s ON s.id = v.scheme_id
            WHERE v.status = 'pending' AND $1::uuid IS DISTINCT FROM v.created_by AND $1::uuid IS DISTINCT FROM v.edited_by AND $1::uuid IS DISTINCT FROM v.submitted_by
            ORDER BY v.submitted_at`,
          [ctx.user.id],
        );
        return rows.map((r) => ({
          ref: `config_version:${r.id}`,
          title: `审批${typeName(r.type)}：${r.code} ${r.name} v${r.versionNo}`,
          detail: `生效自 ${r.effectiveFrom}${r.note ? `；${r.note}` : ''}`,
          route: `/platform/config?type=${r.type}`,
          createdAt: r.submittedAt,
        }));
      },
      async open() {
        const rows = await db.query<{ submittedAt: Date }>(`SELECT submitted_at AS "submittedAt" FROM platform_config.versions WHERE status = 'pending'`);
        return rows.map((r) => ({ createdAt: r.submittedAt, assigneeLabel: '配置审批人' }));
      },
      completed: (since) =>
        db.query(
          `SELECT submitted_at AS "startedAt", decided_at AS "endedAt" FROM platform_config.versions WHERE decided_at >= $1 AND submitted_at IS NOT NULL`,
          [since],
        ),
    },
  ];
}

@Injectable()
export class ConfigTodos implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly types: ConfigRegistry,
    private readonly todos: TodoRegistry,
  ) {}
  onModuleInit() {
    this.todos.register(...configTodos(this.db, this.types));
  }
}
