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

describe('月度复盘包与行动项闭环', () => {
  let app: INestApplication;
  type H = { Authorization: string };
  let admin: H, chen: H, zhou: H, zhang: H;
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  const account = async (empNo: string, username: string) => {
    await request(server()).post(`/api/org/employees/${empNo}/account`).set(admin).send({ username, password: `${username}-pw-123` }).expect(201);
    return login(username, `${username}-pw-123`);
  };
  let packId = 0;
  let actionId = 0;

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
    zhang = await account('E102', 'zhang');
    for (const m of ['2026-09', '2026-10', '2026-11']) await request(server()).post('/api/incentive/runs').set(admin).send({ period: m }).expect(201);
  });

  after(async () => {
    await app?.close();
  });

  it('生成复盘包：偏差 Top N 的量 / 率因子相加等于毛利偏差；异常 ASIN 与建议行动项指派到主运营', async () => {
    await request(server()).post('/api/review/packs').set(chen).send({ period: '2026-10' }).expect(403);
    const g = (await request(server()).post('/api/review/packs').set(zhou).send({ period: '2026-10' }).expect(201)).body;
    packId = g.id;
    assert.ok(g.signals > 0);
    const p = (await request(server()).get(`/api/review/packs/${packId}`).set(zhou).expect(200)).body;
    const s = p.snapshot;
    assert.equal(p.status, 'draft');
    assert.ok(s.variance.length > 0 && s.variance.length <= 5);
    for (const v of s.variance) assert.ok(Math.abs(v.grossGap - (v.volumeEffect + v.rateEffect)) < 0.05, JSON.stringify(v));
    const sorted = [...s.variance].sort((a, b) => Math.abs(b.grossGap) - Math.abs(a.grossGap));
    assert.deepEqual(s.variance.map((v: { parentAsin: string }) => v.parentAsin), sorted.map((v: { parentAsin: string }) => v.parentAsin));
    const toy3 = s.anomalies.find((a: { parentAsin: string }) => a.parentAsin === 'B0TOYT0300');
    assert.ok(toy3 && toy3.reasons.some((r: string) => /毛利率/.test(r)), JSON.stringify(s.anomalies));
    assert.equal(toy3.owner.empNo, 'E102');
    const sug = s.suggestions.find((x: { kind: string; ref: string }) => x.kind === 'anomaly' && x.ref === 'B0TOYT0300');
    assert.equal(sug.ownerEmpNo, 'E102');
    assert.ok(s.suggestions.some((x: { kind: string; detail: string }) => x.kind === 'incentive' && /采购降本奖/.test(x.detail)));
    assert.equal(s.hypotheses.length, 2);
    // 事业部经理看不到激励健康度（含个人零发放原因）
    const pc = (await request(server()).get(`/api/review/packs/${packId}`).set(chen).expect(200)).body;
    assert.equal(pc.snapshot.incentive.available, false);
    assert.ok(pc.snapshot.suggestions.every((x: { kind: string }) => x.kind !== 'incentive'));
  });

  it('行动项：指派 → 责任人推进 → 完成须写结果 → 验收（不通过退回）→ 验收通过', async () => {
    const pk = (await request(server()).get(`/api/review/packs/${packId}`).set(zhou).expect(200)).body;
    const sug = pk.snapshot.suggestions.find((x: { kind: string; ref: string }) => x.kind === 'anomaly' && x.ref === 'B0TOYT0300');
    await request(server()).post('/api/review/actions').set(zhang).send({ packId, title: 'x', ownerEmpNo: 'E102', dueDate: '2026-11-15' }).expect(403);
    await request(server()).post('/api/review/actions').set(chen).send({ packId, title: sug.title, ownerEmpNo: 'E102', dueDate: '2026-09-15' }).expect(400);
    const a = (await request(server())
      .post('/api/review/actions')
      .set(chen)
      .send({ packId, title: sug.title, detail: '拆解磁性画板毛利率：退货、头程、广告', sourceKind: 'anomaly', sourceRef: 'B0TOYT0300', ownerEmpNo: 'E102', dueDate: '2026-11-15' })
      .expect(201)).body;
    actionId = a.id;
    assert.equal(a.status, 'open');
    assert.equal(a.period, '2026-10');
    const mine = (await request(server()).get('/api/review/actions').set(zhang).expect(200)).body;
    assert.deepEqual(mine.map((x: { id: number }) => x.id), [actionId]);
    const all = (await request(server()).get('/api/review/actions?scope=all').set(zhang).expect(200)).body;
    assert.equal(all.length, 1); // 普通员工即使要求 all 也只看到本人
    await request(server()).get(`/api/review/actions/${actionId}`).set(await account('E103', 'li')).expect(403);

    await request(server()).post(`/api/review/actions/${actionId}/progress`).set(zhang).send({ status: 'in_progress', note: '' }).expect(400);
    await request(server()).post(`/api/review/actions/${actionId}/progress`).set(zhang).send({ status: 'in_progress', note: '已拉 10 月费用明细' }).expect(201);
    await request(server()).post(`/api/review/actions/${actionId}/progress`).set(zhang).send({ status: 'dropped', note: '不做了' }).expect(403);
    await request(server()).post(`/api/review/actions/${actionId}/progress`).set(zhang).send({ status: 'done', note: '完成' }).expect(400);
    await request(server()).post(`/api/review/actions/${actionId}/progress`).set(zhang).send({ status: 'done', note: '完成', result: '头程单价偏高，已换货代' }).expect(201);
    await request(server()).post(`/api/review/actions/${actionId}/verify`).set(zhang).send({ accept: true, note: 'x' }).expect(403);
    await request(server()).post(`/api/review/actions/${actionId}/verify`).set(chen).send({ accept: true, note: 'x' }).expect(403);
    const back = (await request(server()).post(`/api/review/actions/${actionId}/verify`).set(zhou).send({ accept: false, note: '还要看 11 月毛利率是否回到 5% 以上' }).expect(201)).body;
    assert.equal(back.status, 'in_progress');
    await request(server()).post(`/api/review/actions/${actionId}/progress`).set(zhang).send({ status: 'done', note: '11 月数据出来了', result: '头程单价下降 12%' }).expect(201);
    const ok = (await request(server()).post(`/api/review/actions/${actionId}/verify`).set(zhou).send({ accept: true, note: '通过' }).expect(201)).body;
    assert.equal(ok.status, 'verified');
    assert.deepEqual(ok.updates.map((u: { statusTo: string }) => u.statusTo), ['open', 'in_progress', 'done', 'in_progress', 'done', 'verified']);
  });

  it('发布须写结论，发布后快照冻结；下月复盘包回顾未关闭的往期行动项并标出逾期', async () => {
    await request(server()).post(`/api/review/packs/${packId}/publish`).set(zhou).send({ summary: '' }).expect(400);
    await request(server()).post(`/api/review/packs/${packId}/publish`).set(zhou).send({ summary: '10 月销售未达成主因是磁性画板与采购交付；已指派 2 项行动' }).expect(201);
    await request(server()).post('/api/review/packs').set(zhou).send({ period: '2026-10' }).expect(400);
    const open = (await request(server())
      .post('/api/review/actions')
      .set(chen)
      .send({ packId, title: '采购准时交付率改善方案', sourceKind: 'incentive', ownerEmpNo: 'E901', dueDate: '2026-11-10' })
      .expect(201)).body;
    const nov = (await request(server()).post('/api/review/packs').set(zhou).send({ period: '2026-11' }).expect(201)).body;
    const p = (await request(server()).get(`/api/review/packs/${nov.id}`).set(zhou).expect(200)).body;
    const r = p.snapshot.actionsReview;
    assert.deepEqual(r.map((x: { id: number }) => x.id), [open.id]); // 已验收的行动项不再回顾
    assert.equal(r[0].overdue, true);
    const list = (await request(server()).get('/api/review/packs').set(chen).expect(200)).body;
    assert.deepEqual(list.map((x: { period: string; status: string }) => [x.period, x.status]), [['2026-11', 'draft'], ['2026-10', 'published']]);
  });
});
