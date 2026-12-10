import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppConfig } from './config';
import { AppModule } from './app.module';
import { runMigrations } from './platform/db/migrator';
import { migrationModules } from './platform/db/modules';

/** 先执行迁移，再创建应用（启动时同步注册表、初始化管理员）。 */
export async function createApp(config: AppConfig, opts: { logger?: false } = {}): Promise<INestApplication> {
  const pool = new Pool({ connectionString: config.databaseUrl });
  try {
    await runMigrations(pool, migrationModules(), opts.logger === false ? () => undefined : console.log);
  } finally {
    await pool.end();
  }
  const app = await NestFactory.create(AppModule.forRoot(config), opts.logger === false ? { logger: false } : {});
  app.enableShutdownHooks();
  return app;
}
