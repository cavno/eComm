import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ModuleMigrations } from './migrator';

/** 向上查找 @ecomm/api 包根目录（dist 与 dist-test 两种构建输出都适用）。 */
function packageRoot(from: string): string {
  let dir = from;
  while (!existsSync(join(dir, 'package.json'))) {
    const up = dirname(dir);
    if (up === dir) throw new Error('找不到 api 包根目录');
    dir = up;
  }
  return dir;
}

/**
 * 已注册的模块迁移目录：SQL 文件随模块源码存放（src/<层>/<模块>/migrations），
 * 新增域模块时在此登记即可。
 * 约定：module 名即该模块的 PostgreSQL schema 名。
 */
export function migrationModules(): ModuleMigrations[] {
  const src = join(packageRoot(__dirname), 'src');
  return [
    { module: 'platform_identity', dir: join(src, 'platform', 'identity', 'migrations') },
    { module: 'platform_registry', dir: join(src, 'platform', 'registry', 'migrations') },
    { module: 'platform_audit', dir: join(src, 'platform', 'audit', 'migrations') },
    { module: 'platform_org', dir: join(src, 'platform', 'org', 'migrations') },
    { module: 'platform_mdm', dir: join(src, 'platform', 'mdm', 'migrations') },
    { module: 'platform_config', dir: join(src, 'platform', 'config', 'migrations') },
    { module: 'platform_ingest', dir: join(src, 'platform', 'ingest', 'migrations') },
    { module: 'platform_metrics', dir: join(src, 'platform', 'metrics', 'migrations') },
    { module: 'platform_todo', dir: join(src, 'platform', 'todo', 'migrations') },
    { module: 'platform_ticket', dir: join(src, 'platform', 'ticket', 'migrations') },
    { module: 'platform_rules', dir: join(src, 'platform', 'rules', 'migrations') },
    { module: 'platform_connector', dir: join(src, 'platform', 'connector', 'migrations') },
    { module: 'l2_sales', dir: join(src, 'l2', 'sales', 'migrations') },
    { module: 'l2_ads', dir: join(src, 'l2', 'ads', 'migrations') },
    { module: 'l2_compliance', dir: join(src, 'l2', 'compliance', 'migrations') },
    { module: 'l2_lifecycle', dir: join(src, 'l2', 'lifecycle', 'migrations') },
    { module: 'l2_forecast', dir: join(src, 'l2', 'forecast', 'migrations') },
    { module: 'l2_keywords', dir: join(src, 'l2', 'keywords', 'migrations') },
    { module: 'l2_marketing', dir: join(src, 'l2', 'marketing', 'migrations') },
    { module: 'l2_finance', dir: join(src, 'l2', 'finance', 'migrations') },
    { module: 'l2_supply', dir: join(src, 'l2', 'supply', 'migrations') },
    { module: 'l2_cs', dir: join(src, 'l2', 'cs', 'migrations') },
    { module: 'l2_listing', dir: join(src, 'l2', 'listing', 'migrations') },
    { module: 'l2_diligence', dir: join(src, 'l2', 'diligence', 'migrations') },
    { module: 'l3_planning', dir: join(src, 'l3', 'planning', 'migrations') },
    { module: 'l3_strategy', dir: join(src, 'l3', 'strategy', 'migrations') },
    { module: 'l3_attribution', dir: join(src, 'l3', 'attribution', 'migrations') },
    { module: 'l3_performance', dir: join(src, 'l3', 'performance', 'migrations') },
    { module: 'l3_incentive', dir: join(src, 'l3', 'incentive', 'migrations') },
    { module: 'l3_review', dir: join(src, 'l3', 'review', 'migrations') },
    { module: 'l3_analysis', dir: join(src, 'l3', 'analysis', 'migrations') },
  ];
}
