import { Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { AuthUser, hasPermission } from '../identity/permissions';
import { resolveCatalog, ResolvedApp } from './catalog';

const LAYER_ORDER = ['L4', 'L3', 'L2', 'L1'] as const;
const LAYER_NAMES: Record<string, string> = {
  L4: '体验层',
  L3: '经营管理域',
  L2: '业务域应用',
  L1: '平台底座（PaaS）',
};

@Injectable()
export class RegistryService implements OnModuleInit {
  constructor(private readonly db: DbService) {}

  /** 把代码中的应用清单同步进注册表：新增 / 更新 / 删除已下线的应用。 */
  async onModuleInit() {
    await this.sync();
  }

  async sync(): Promise<void> {
    const { domains, apps } = resolveCatalog();
    await this.db.tx(async (c) => {
      for (const [i, d] of domains.entries()) {
        await c.query(
          `INSERT INTO platform_registry.domains(code, name, layer, description, prd_ref, sort) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (code) DO UPDATE SET name=$2, layer=$3, description=$4, prd_ref=$5, sort=$6`,
          [d.code, d.name, d.layer, d.description, d.prdRef, i],
        );
      }
      for (const a of apps) {
        await c.query(
          `INSERT INTO platform_registry.apps(code, domain_code, name, kind, route, tool_path, permission, phase, status, description, sort)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (code) DO UPDATE SET domain_code=$2, name=$3, kind=$4, route=$5, tool_path=$6, permission=$7,
             phase=$8, status=$9, description=$10, sort=$11, synced_at=now()`,
          [a.code, a.domainCode, a.name, a.kind, a.route, a.toolPath, a.permission, a.phase, a.status, a.description, a.sort],
        );
      }
      await c.query(`DELETE FROM platform_registry.apps WHERE NOT (code = ANY($1))`, [apps.map((a) => a.code)]);
      await c.query(`DELETE FROM platform_registry.domains WHERE NOT (code = ANY($1))`, [domains.map((d) => d.code)]);
    });
  }

  async allApps(): Promise<(ResolvedApp & { domainName: string; layer: string })[]> {
    return this.db.query(
      `SELECT a.code, a.name, a.kind, a.route, a.tool_path AS "toolPath", a.permission, a.phase, a.status, a.description,
              a.sort, a.domain_code AS "domainCode", d.name AS "domainName", d.layer
         FROM platform_registry.apps a JOIN platform_registry.domains d ON d.code = a.domain_code
        ORDER BY d.sort, a.sort`,
    );
  }

  async findTool(code: string): Promise<{ toolPath: string; permission: string } | null> {
    const rows = await this.db.query<{ toolPath: string; permission: string }>(
      `SELECT tool_path AS "toolPath", permission FROM platform_registry.apps WHERE code = $1 AND kind = 'tool'`,
      [code],
    );
    return rows[0] ?? null;
  }

  /** 当前用户可见的分层菜单：已实现 / 已挂载的应用按权限过滤，规划中的应用对所有人展示（只读介绍页）。 */
  async menu(user: AuthUser) {
    const domains = await this.db.query<{ code: string; name: string; layer: string; description: string; prdRef: string }>(
      `SELECT code, name, layer, description, prd_ref AS "prdRef" FROM platform_registry.domains ORDER BY sort`,
    );
    const apps = (await this.allApps()).filter((a) => a.status === 'planned' || hasPermission(user.permissions, a.permission));
    return LAYER_ORDER.map((layer) => ({
      layer,
      name: LAYER_NAMES[layer],
      domains: domains
        .filter((d) => d.layer === layer)
        .map((d) => ({ ...d, apps: apps.filter((a) => a.domainCode === d.code) }))
        .filter((d) => d.apps.length > 0),
    }));
  }
}
