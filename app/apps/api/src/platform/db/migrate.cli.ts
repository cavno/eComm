import { Pool } from 'pg';
import { loadConfig } from '../../config';
import { runMigrations } from './migrator';
import { migrationModules } from './modules';

async function main() {
  const pool = new Pool({ connectionString: loadConfig().databaseUrl });
  try {
    const n = await runMigrations(pool, migrationModules());
    console.log(`[migrate] 完成，本次执行 ${n} 个迁移`);
  } finally {
    await pool.end();
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
