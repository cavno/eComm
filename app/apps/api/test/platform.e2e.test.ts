import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { CATALOG, resolveCatalog } from '../src/platform/registry/catalog';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';

describe('M1 平台内核', () => {
  let app: INestApplication;
  let token: string;

  before(async () => {
    // 每次测试从空库开始
    const pool = new Pool({ connectionString: DB_URL });
    await pool.query(`DROP SCHEMA IF EXISTS platform_meta, platform_identity, platform_registry, platform_audit, platform_org, platform_mdm CASCADE`);
    await pool.end();
    // 临时工具目录：一个已注册工具 + 一个工具目录外的“敏感”文件
    const root = mkdtempSync(join(tmpdir(), 'ecomm-tools-'));
    mkdirSync(join(root, 'ad_logic_lab'));
    writeFileSync(join(root, 'ad_logic_lab', 'index.html'), '<html>ad</html>');
    writeFileSync(join(root, 'secret.txt'), 'secret');
    const config = { ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: root };
    app = await createApp(config, { logger: false });
    await app.init();
    const res = await request(app.getHttpServer()).post('/api/auth/login').send({ username: 'admin', password: 'pw-test' });
    assert.equal(res.status, 200);
    token = res.body.token;
  });

  after(async () => {
    await app?.close();
  });

  it('目录清单：应用编码唯一，tool 类都有目录', () => {
    const { apps } = resolveCatalog(CATALOG);
    assert.ok(apps.length > 20);
    for (const a of apps.filter((x) => x.kind === 'tool')) assert.ok(a.toolPath, a.code);
  });

  it('健康检查无需登录', async () => {
    const res = await request(app.getHttpServer()).get('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
  });

  it('未登录访问受保护接口返回 401', async () => {
    const res = await request(app.getHttpServer()).get('/api/auth/me');
    assert.equal(res.status, 401);
  });

  it('错误密码返回 401 并记录审计', async () => {
    const res = await request(app.getHttpServer()).post('/api/auth/login').send({ username: 'admin', password: 'wrong' });
    assert.equal(res.status, 401);
    const audit = await request(app.getHttpServer()).get('/api/platform/audit?action=auth.login_failed').set('Authorization', `Bearer ${token}`);
    assert.equal(audit.status, 200);
    assert.ok(audit.body.length >= 1);
  });

  it('菜单按 L4 → L1 分层，并包含挂载的工具', async () => {
    const res = await request(app.getHttpServer()).get('/api/platform/registry/menu').set('Authorization', `Bearer ${token}`);
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.map((l: { layer: string }) => l.layer),
      ['L4', 'L3', 'L2', 'L1'],
    );
    const apps = res.body.flatMap((l: { domains: { apps: { code: string; status: string }[] }[] }) => l.domains.flatMap((d) => d.apps));
    assert.ok(apps.some((a: { code: string; status: string }) => a.code === 'ad_logic_lab' && a.status === 'mounted'));
  });

  it('工具挂载：登录后可访问，禁止路径穿越，未注册返回 404', async () => {
    const server = app.getHttpServer();
    const auth = { Authorization: `Bearer ${token}` };
    assert.equal((await request(server).get('/toolfiles/ad_logic_lab/')).status, 401);
    const ok = await request(server).get('/toolfiles/ad_logic_lab/').set(auth);
    assert.equal(ok.status, 200);
    assert.match(ok.text, /ad/);
    assert.equal((await request(server).get('/toolfiles/ad_logic_lab').set(auth)).status, 302);
    assert.equal((await request(server).get('/toolfiles/ad_logic_lab/..%2fsecret.txt').set(auth)).status, 403);
    assert.equal((await request(server).get('/toolfiles/not_registered/').set(auth)).status, 404);
  });

  it('普通员工没有平台管理权限', async () => {
    const pool = new Pool({ connectionString: DB_URL });
    try {
      const { rows } = await pool.query(
        `INSERT INTO platform_identity.users(username, display_name, password_hash) VALUES ('emp1', '员工一', 'x') RETURNING id`,
      );
      await pool.query(`INSERT INTO platform_identity.user_roles(user_id, role_code) VALUES ($1, 'employee')`, [rows[0].id]);
      const jwt = app.get((await import('@nestjs/jwt')).JwtService);
      const empToken = await jwt.signAsync({ sub: rows[0].id }, { secret: 'test' });
      const server = app.getHttpServer();
      assert.equal((await request(server).get('/api/platform/audit').set('Authorization', `Bearer ${empToken}`)).status, 403);
      assert.equal((await request(server).get('/api/platform/registry/menu').set('Authorization', `Bearer ${empToken}`)).status, 200);
      assert.equal((await request(server).get('/toolfiles/ad_logic_lab/').set('Authorization', `Bearer ${empToken}`)).status, 200);
    } finally {
      await pool.end();
    }
  });
});
