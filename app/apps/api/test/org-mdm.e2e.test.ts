import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { seedDemo } from '../src/seed/demo-seed';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
// 测试从 dist-test/test 运行，向上找到仓库根目录
const REPO = resolve(__dirname, '../../../../..');

describe('M2 组织 · 岗位 · 职责 · 主数据 · 责任归属', () => {
  let app: INestApplication;
  let admin: string;
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) =>
    (await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token as string;

  before(async () => {
    const pool = new Pool({ connectionString: DB_URL });
    await pool.query(`DROP SCHEMA IF EXISTS platform_meta, platform_identity, platform_registry, platform_audit, platform_org, platform_mdm CASCADE`);
    await pool.end();
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    const seedPool = new Pool({ connectionString: DB_URL });
    const paths = { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: join(REPO, 'eComm-OS-handoff/04_demo_data') };
    assert.equal(await seedDemo(seedPool, paths, () => undefined), true);
    assert.equal(await seedDemo(seedPool, paths, () => undefined), false, '种子数据应幂等');
    await seedPool.end();
    admin = await login('admin', 'pw-test');
  });

  after(async () => {
    await app?.close();
  });

  it('组织版本 V1 生效，12 个组织单元、19 个岗位、26 名员工', async () => {
    const auth = { Authorization: `Bearer ${admin}` };
    const versions = (await request(server()).get('/api/org/versions').set(auth).expect(200)).body;
    assert.equal(versions.filter((v: { status: string }) => v.status === 'active').length, 1);
    assert.equal((await request(server()).get('/api/org/units').set(auth).expect(200)).body.length, 12);
    assert.equal((await request(server()).get('/api/org/positions').set(auth).expect(200)).body.length, 19);
    assert.equal((await request(server()).get('/api/org/employees').set(auth).expect(200)).body.length, 26);
  });

  it('职责覆盖矩阵：每个岗位都有职责，按落点计算覆盖率', async () => {
    const cov = (await request(server()).get('/api/org/coverage').set({ Authorization: `Bearer ${admin}` }).expect(200)).body;
    assert.equal(cov.positions.length, 19);
    for (const p of cov.positions) assert.ok(p.total > 0, p.code);
    const ops = cov.positions.find((p: { code: string }) => p.code === 'POS-02');
    assert.equal(ops.total, 4);
    assert.equal(ops.covered, 1);
    assert.ok(ops.belowThreshold);
    assert.ok(cov.rate > 0 && cov.rate < 1);
  });

  it('RACI 由职责流程落点自动生成', async () => {
    const raci = (await request(server()).get('/api/org/raci').set({ Authorization: `Bearer ${admin}` }).expect(200)).body;
    const review = raci.find((r: { process: string }) => r.process === 'portfolio_review');
    const letters = Object.fromEntries(review.parties.map((p: { position: string; raci: string }) => [p.position, p.raci]));
    assert.equal(letters['POS-20'], 'A');
    assert.equal(letters['POS-01'], 'R');
    assert.equal(letters['POS-05'], 'C');
  });

  it('交接按日拆分：L03 在 2026-11-15 归赵六，2026-11-16 起归孙七', async () => {
    const auth = { Authorization: `Bearer ${admin}` };
    const before = (await request(server()).get('/api/mdm/parent-asins?on=2026-11-15').set(auth).expect(200)).body;
    const after = (await request(server()).get('/api/mdm/parent-asins?on=2026-11-16').set(auth).expect(200)).body;
    const main = (rows: { asin: string; owners: { role: string; name: string }[] }[]) =>
      rows.find((r) => r.asin === 'B0LGTL0300')!.owners.find((o) => o.role === '主运营')!.name;
    assert.equal(main(before), '赵六');
    assert.equal(main(after), '孙七');
  });

  it('员工开通账号后，岗位权限包生效，数据范围仅限本人负责，且看不到薪资', async () => {
    const auth = { Authorization: `Bearer ${admin}` };
    await request(server()).post('/api/org/employees/E102/account').set(auth).send({ username: 'zhangsan', password: 'zhangsan-pw' }).expect(201);
    await request(server()).post('/api/org/employees/E102/account').set(auth).send({ username: 'zs2', password: 'zhangsan-pw' }).expect(400);
    const t = await login('zhangsan', 'zhangsan-pw');
    const me = (await request(server()).get('/api/auth/me').set({ Authorization: `Bearer ${t}` }).expect(200)).body;
    assert.deepEqual(me.roles, ['employee', 'operator']);
    const asins = (await request(server()).get('/api/mdm/parent-asins').set({ Authorization: `Bearer ${t}` }).expect(200)).body;
    assert.deepEqual(asins.map((a: { asin: string }) => a.asin).sort(), ['B0TOYT0100', 'B0TOYT0300']);
    const emps = (await request(server()).get('/api/org/employees').set({ Authorization: `Bearer ${t}` }).expect(200)).body;
    assert.ok(emps.every((e: Record<string, unknown>) => !('monthlySalary' in e)));
    const adminEmps = (await request(server()).get('/api/org/employees').set(auth).expect(200)).body;
    assert.equal(adminEmps.find((e: { empNo: string }) => e.empNo === 'E102').monthlySalary, '6000.00');
    // 运营不能维护责任归属
    await request(server()).post('/api/mdm/ownerships/handover').set({ Authorization: `Bearer ${t}` }).send({}).expect(403);
  });

  it('经理按部门数据范围看到整个事业部', async () => {
    await request(server()).post('/api/org/employees/E201/account').set({ Authorization: `Bearer ${admin}` }).send({ username: 'chen', password: 'chen-pw-123' }).expect(201);
    const t = await login('chen', 'chen-pw-123');
    const asins = (await request(server()).get('/api/mdm/parent-asins').set({ Authorization: `Bearer ${t}` }).expect(200)).body;
    assert.deepEqual(asins.map((a: { asin: string }) => a.asin).sort(), ['B0LGTL0100', 'B0LGTL0200', 'B0LGTL0300']);
  });

  it('责任归属：同角色比例超过 100% 被拒绝；交接生成前后两段记录', async () => {
    const auth = { Authorization: `Bearer ${admin}` };
    await request(server())
      .post('/api/mdm/ownerships')
      .set(auth)
      .send({ objectType: 'parent_asin', objectId: 'B0TOYT0100', role: '主运营', empNo: 'E103', ratio: 0.3, validFrom: '2026-12-01' })
      .expect(400);
    await request(server())
      .post('/api/mdm/ownerships/handover')
      .set(auth)
      .send({ objectType: 'parent_asin', objectId: 'B0LGTL0100', role: '主运营', fromEmpNo: 'E202', toEmpNo: 'E203', date: '2026-12-01' })
      .expect(201);
    const hist = (await request(server()).get('/api/mdm/ownerships?objectType=parent_asin&objectId=B0LGTL0100').set(auth).expect(200)).body;
    const mains = hist.filter((h: { role: string }) => h.role === '主运营');
    assert.deepEqual(
      mains.map((m: { name: string; validFrom: string; validTo: string | null }) => [m.name, m.validFrom, m.validTo]),
      [
        ['赵六', '2023-06-01', '2026-11-30'],
        ['孙七', '2026-12-01', null],
      ],
    );
    const audit = (await request(server()).get('/api/platform/audit?action=mdm.ownership_handover').set(auth).expect(200)).body;
    assert.equal(audit.length, 1);
  });
});
