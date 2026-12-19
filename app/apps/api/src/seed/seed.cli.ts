import { resolve } from 'node:path';
import { Pool } from 'pg';
import { loadConfig } from '../config';
import { runMigrations } from '../platform/db/migrator';
import { migrationModules } from '../platform/db/modules';
import { importDemoFacts, importStage2bDemo, importStage2cDemo, importStage2dDemo, importStage2eDemo, importStage2fDemo, importStage2Demo, importStage3aDemo, importStage3cDemo, importStage3dDemo, importStage3eDemo, importStage3fDemo, importStage4aDemo, importDiligenceDemo, seedDemo } from './demo-seed';

/** pnpm seed:demo —— 在 apps/api 目录下运行；路径可用 ORG_SEED / DEMO_DIR 覆盖。 */
async function main() {
  const pool = new Pool({ connectionString: loadConfig().databaseUrl });
  try {
    await runMigrations(pool, migrationModules());
    const demoDir = resolve(process.cwd(), process.env.DEMO_DIR ?? '../../../eComm-OS-handoff/04_demo_data');
    const orgSeed = resolve(process.cwd(), process.env.ORG_SEED ?? '../../seed/org_v1.json');
    await seedDemo(pool, { orgSeed, demoDir });
    if (process.env.SEED_FACTS !== '0') {
      await importDemoFacts(pool, demoDir);
      await importStage2Demo(pool, resolve(orgSeed, '..', 'demo'));
      await importStage2bDemo(pool, resolve(orgSeed, '..', 'demo'));
      await importStage2cDemo(pool, resolve(orgSeed, '..', 'demo'));
      await importStage2dDemo(pool, resolve(orgSeed, '..', 'demo'));
      await importStage2eDemo(pool, resolve(orgSeed, '..', 'demo'));
      await importStage2fDemo(pool);
      await importStage3aDemo(pool, resolve(orgSeed, '..', 'demo'));
      await importStage3cDemo(pool, resolve(orgSeed, '..', 'demo'));
      await importStage3dDemo(pool, resolve(orgSeed, '..', 'demo'));
      await importStage3eDemo(pool, resolve(orgSeed, '..', 'demo'));
      await importStage3fDemo(pool, resolve(orgSeed, '..', 'demo'));
      await importStage4aDemo(pool, resolve(orgSeed, '..', 'demo'));
      await importDiligenceDemo(pool, resolve(orgSeed, '..', 'demo'));
    }
  } finally {
    await pool.end();
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
