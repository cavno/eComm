import { Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createApp } from './bootstrap';
import { loadConfig } from './config';

async function main() {
  const config = loadConfig();
  const app = (await createApp(config)) as NestExpressApplication;

  // 生产模式：同一进程托管前端构建产物（apps/web/dist），SPA 路由回退到 index.html
  const webDist = resolve(process.cwd(), process.env.WEB_DIST ?? '../web/dist');
  if (existsSync(join(webDist, 'index.html'))) {
    app.useStaticAssets(webDist, { index: false });
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/toolfiles')) return next();
      res.sendFile(join(webDist, 'index.html'));
    });
  }

  await app.listen(config.port);
  new Logger('eComm OS').log(`已启动 http://localhost:${config.port}  工具目录 ${config.toolsDir}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
