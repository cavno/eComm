import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';

/**
 * 按模块的迁移执行器。
 * 迁移文件位于 src/<层>/<模块>/migrations/NNN_name.sql，构建时被复制到 dist。
 * 每个模块独立记版本，模块之间互不依赖迁移顺序（平台模块优先）。
 */
export interface ModuleMigrations {
  module: string;
  dir: string;
}

export async function runMigrations(pool: Pool, modules: ModuleMigrations[], log = console.log): Promise<number> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS platform_meta`);
  await pool.query(`CREATE TABLE IF NOT EXISTS platform_meta.schema_migrations (
    module text NOT NULL,
    version text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (module, version)
  )`);
  let applied = 0;
  for (const m of modules) {
    if (!existsSync(m.dir)) continue;
    const files = readdirSync(m.dir).filter((f) => f.endsWith('.sql')).sort();
    const done = new Set(
      (await pool.query<{ version: string }>(`SELECT version FROM platform_meta.schema_migrations WHERE module = $1`, [m.module])).rows.map(
        (r) => r.version,
      ),
    );
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = readFileSync(join(m.dir, f), 'utf8');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query(`INSERT INTO platform_meta.schema_migrations(module, version) VALUES ($1, $2)`, [m.module, f]);
        await client.query('COMMIT');
        applied++;
        log(`[migrate] ${m.module}/${f}`);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`迁移失败 ${m.module}/${f}: ${(e as Error).message}`);
      } finally {
        client.release();
      }
    }
  }
  return applied;
}
