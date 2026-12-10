import { resolve } from 'node:path';

/** 运行时配置：全部来自环境变量，代码中不写业务参数。 */
export interface AppConfig {
  databaseUrl: string;
  jwtSecret: string;
  jwtExpiresInSeconds: number;
  adminUsername: string;
  adminPassword: string;
  port: number;
  toolsDir: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    databaseUrl: env.DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm',
    jwtSecret: env.JWT_SECRET ?? 'dev-only-secret',
    jwtExpiresInSeconds: Number(env.JWT_EXPIRES_IN_SECONDS ?? 8 * 3600),
    adminUsername: env.ADMIN_USERNAME ?? 'admin',
    adminPassword: env.ADMIN_PASSWORD ?? 'admin123',
    port: Number(env.API_PORT ?? 3000),
    toolsDir: resolve(process.cwd(), env.TOOLS_DIR ?? '../../..'),
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
