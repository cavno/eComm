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
 */
export function migrationModules(): ModuleMigrations[] {
  const src = join(packageRoot(__dirname), 'src');
  return [
    { module: 'platform_identity', dir: join(src, 'platform', 'identity', 'migrations') },
    { module: 'platform_registry', dir: join(src, 'platform', 'registry', 'migrations') },
    { module: 'platform_audit', dir: join(src, 'platform', 'audit', 'migrations') },
    { module: 'platform_org', dir: join(src, 'platform', 'org', 'migrations') },
    { module: 'platform_mdm', dir: join(src, 'platform', 'mdm', 'migrations') },
  ];
}
