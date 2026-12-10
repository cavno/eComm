import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { importDemoFacts, seedDemo } from '../src/seed/demo-seed';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');

describe('M6 下：经营驾驶舱与激励健康度', () => {
  let app: INestApplication;
  type H = { Authorization: string };
  let admin: H, chen: H, zhou: H;
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  const account = async (empNo: string, username: string) => {
    await request(server()).post(`/api/org/employees/${empNo}/account`).set(admin).send({ username, password: `${username}-pw-123` }).expect(201);
    return login(username, `${username}-pw-123`);
  };

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    const pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await pool.end();
    admin = await login('admin', 'pw-test');
    chen = await account('E201', 'chen');
    zhou = await account('E001', 'zhou');
    for (const m of ['2026-09', '2026-10', '2026-11']) await request(server()).post('/api/incentive/runs').set(admin).send({ period: m }).expect(201);
  });

  after(async () => {
    await app?.close();
  });

  it('驾驶舱：事业部达成与趋势、战略边界、假设检验、角色执行偏差', async () => {
    const c = (await request(server()).get('/api/review/cockpit?period=2026-11').set(zhou).expect(200)).body;
    const units = c.units.map((u: { unitCode: string }) => u.unitCode).sort();
    assert.deepEqual(units, ['ORG-OPS', 'ORG-OPS-BU1', 'ORG-OPS-BU2']);
    assert.equal(c.trend.length, 9); // 3 个月 × (BU1、BU2、合计)
    const nov = c.trend.find((t: { period: string; unit: string }) => t.period === '2026-11' && t.unit === '合计');
    assert.ok(Math.abs(nov.ad / nov.sales - 0.1121) < 0.001, String(nov.ad / nov.sales));
    assert.equal(c.bounds[0].ok, true); // 11.2% ≤ 12%
    const h = Object.fromEntries(c.hypotheses.map((x: { code: string }) => [x.code, x]));
    assert.equal(h.H1.verdict, '支持'); // 灯具 11 月较 9 月 +54%
    assert.ok(h.H1.actual > 0.5 && h.H1.actual < 0.6, String(h.H1.actual));
    assert.equal(h.H2.verdict, '支持'); // 玩具广告占比 11.3%
    assert.ok(c.deviations.some((d: { parentAsin: string; kind: string }) => d.parentAsin === 'B0TOYT0100' && d.kind === '超预算'));
    assert.equal(c.incentive.available, true);
    assert.ok(Array.isArray(c.incentive.costRate));
  });

  it('权限：事业部经理看驾驶舱（只看本事业部），看不到激励健康度', async () => {
    const c = (await request(server()).get('/api/review/cockpit?period=2026-11').set(chen).expect(200)).body;
    assert.equal(c.incentive.available, false);
    assert.ok(c.units.every((u: { unitCode: string }) => u.unitCode !== 'ORG-OPS-BU1'));
    await request(server()).get('/api/review/incentive-health?period=2026-11').set(chen).expect(403);
  });

  it('激励健康度：成本率、零发放与原因、封顶、月末动作与口径差异的数据可用性', async () => {
    const h = (await request(server()).get('/api/review/incentive-health?period=2026-10').set(zhou).expect(200)).body;
    assert.equal(h.thresholdSource.includes('默认'), true);
    const dept = h.costRate[0];
    assert.ok(Math.abs(dept.profit - 349827.42) < 0.01);
    assert.ok(Math.abs(dept.rate - dept.incentive / dept.profit) < 1e-9);
    assert.equal(h.costRate.length, 3);
    const bu = h.costRate.slice(1).reduce((t: number, c: { incentive: number }) => t + c.incentive, 0);
    assert.ok(bu < dept.incentive); // 运营总监与支持岗不在事业部内
    const s = Object.fromEntries(h.schemes.map((x: { schemeCode: string }) => [x.schemeCode, x]));
    assert.equal(s['DEMO-PUR-01'].zero, 2);
    assert.deepEqual(Object.keys(s['DEMO-PUR-01'].zeroReasons), ['门槛未达']);
    assert.deepEqual(Object.keys(s['DEMO-OPS-01'].zeroReasons).sort(), ['一票否决', '门槛未达']);
    assert.ok(h.alerts.some((a: { topic: string; text: string }) => a.topic === '零发放' && /采购降本奖/.test(a.text)));
    assert.equal(h.monthEnd.available, false);
    assert.equal(h.caliberDiff.available, false);
    assert.equal(h.appeals.total, 0);
    await request(server()).get('/api/review/incentive-health?period=2026-12').set(zhou).expect(400);
  });
});
