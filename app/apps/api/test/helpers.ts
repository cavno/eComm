import { Pool } from 'pg';
import { migrationModules } from '../src/platform/db/modules';

/** 清空测试库：删除迁移台账与所有已登记模块的 schema（模块名即 schema 名）。 */
export async function resetDb(url: string) {
  const pool = new Pool({ connectionString: url });
  try {
    const schemas = ['platform_meta', ...migrationModules().map((m) => m.module)];
    await pool.query(`DROP SCHEMA IF EXISTS ${schemas.join(', ')} CASCADE`);
  } finally {
    await pool.end();
  }
}
