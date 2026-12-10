import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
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
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), {
    ...(opts.logger === false ? { logger: false } : {}),
    bodyParser: false,
  });
  // 导入中心以 base64 上传文件，放宽 JSON 请求体上限
  app.useBodyParser('json', { limit: '60mb' });
  app.useBodyParser('urlencoded', { extended: true, limit: '1mb' });
  app.enableShutdownHooks();
  return app;
}
