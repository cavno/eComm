import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { parseCsvText } from '../src/platform/ingest/parse';
import { importDemoFacts, seedDemo } from '../src/seed/demo-seed';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');

describe('M6 上：战略意图、资源额度、组合角色与组合评审联动', () => {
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
  let reviewId = 0;
  let draftScope = '';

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
  });

  after(async () => {
    await app?.close();
  });

  it('战略意图与资源额度以已发布配置存在并通过校验；额度合计超过资金总上限被拒绝', async () => {
    const types = (await request(server()).get('/api/config/types').set(admin).expect(200)).body.map((t: { code: string }) => t.code);
    assert.ok(types.includes('strategy_intent') && types.includes('resource_quota'));
    for (const type of ['strategy_intent', 'resource_quota']) {
      const [s] = (await request(server()).get(`/api/config/schemes?type=${type}`).set(admin).expect(200)).body;
      const copy = (await request(server()).post(`/api/config/versions/${s.activeVersion.id}/copy`).set(admin).send({ effectiveFrom: '2027-01-01' }).expect(201)).body.versionId;
      const v = (await request(server()).post(`/api/config/versions/${copy}/validate`).set(admin).expect(201)).body;
      assert.equal(v.ok, true, `${type} ${JSON.stringify(v.errors)}`);
    }
    const [q] = (await request(server()).get('/api/config/schemes?type=resource_quota').set(admin).expect(200)).body;
    const { versionId } = (await request(server()).post(`/api/config/versions/${q.activeVersion.id}/copy`).set(admin).send({ effectiveFrom: '2027-01-01' }).expect(201)).body;
    const d = (await request(server()).get(`/api/config/versions/${versionId}`).set(admin).expect(200)).body;
    const params = JSON.parse(JSON.stringify(d.params));
    params.inventory['ORG-OPS-BU1'].total = 2000000;
    params.inventory['ORG-OPS-BU1'].parents.B0LGTL0100 = 1000;
    await request(server()).put(`/api/config/versions/${versionId}`).set(admin).send({ params, reason: '测试' }).expect(200);
    const bad = (await request(server()).post(`/api/config/versions/${versionId}/validate`).set(admin).expect(201)).body;
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e: string) => /超过战略意图的最大库存资金占用/.test(e)), JSON.stringify(bad.errors));
    assert.ok(bad.errors.some((e: string) => /属于 ORG-OPS-BU2/.test(e)), JSON.stringify(bad.errors));
  });

  it('组合看板：现角色、建议角色与依据、广告预算超支', async () => {
    await request(server()).get('/api/strategy/portfolio').set(zhang).expect(403);
    const p = (await request(server()).get('/api/strategy/portfolio?period=2026-11').set(chen).expect(200)).body;
    const by = Object.fromEntries(p.rows.map((r: { parentAsin: string }) => [r.parentAsin, r]));
    assert.equal(by.B0TOYT0300.role, '发射');
    assert.equal(by.B0TOYT0300.suggested.role, '发射');
    assert.equal(by.B0LGTL0200.role, '增长');
    assert.equal(by.B0LGTL0200.suggested.role, '增长');
    assert.equal(by.B0TOYT0100.adOver, true); // 11 月广告 56,762 > 额度 55,000
    assert.equal(p.intent.params.themes.length, 3);
  });

  it('事业部内、下期生效的角色调整：经理发起，运营总监批准，联动额度草案 / 目标草案 / 激励适用范围', async () => {
    reviewId = (await request(server()).post('/api/strategy/reviews').set(chen).send({ period: '2026-11', note: '11 月组合评审' }).expect(201)).body.id;
    await request(server()).put(`/api/strategy/reviews/${reviewId}/items`).set(chen).send({ items: [{ parentAsin: 'B0LGTL0200', toRole: '增长', reason: 'x' }] }).expect(400); // 已是增长
    const d = (await request(server())
      .put(`/api/strategy/reviews/${reviewId}/items`)
      .set(chen)
      .send({ items: [{ parentAsin: 'B0LGTL0200', toRole: '现金牛', reason: '智能氛围灯进入稳定期，转为稳毛利' }] })
      .expect(200)).body;
    assert.equal(d.items[0].effectiveFrom, '2026-12');
    assert.equal(d.items[0].fromRole, '增长');
    const sub = (await request(server()).post(`/api/strategy/reviews/${reviewId}/submit`).set(chen).expect(201)).body;
    assert.equal(sub.level, 'bu');
    await request(server()).post(`/api/strategy/reviews/${reviewId}/approve`).set(chen).send({}).expect(403);
    const ok = (await request(server()).post(`/api/strategy/reviews/${reviewId}/approve`).set(zhou).send({ note: '同意' }).expect(201)).body;
    const l = ok.linkage;
    // 额度草案：广告预算 42,000 × 现金牛 1.0 ÷ 增长 1.3 ≈ 32,300（草稿，走配置治理审批）
    assert.deepEqual(l.quotaDraft.changes, [{ parentAsin: 'B0LGTL0200', from: 42000, to: 32300 }]);
    const qv = (await request(server()).get(`/api/config/versions/${l.quotaDraft.versionId}`).set(admin).expect(200)).body;
    assert.equal(qv.status, 'draft');
    assert.equal(qv.effectiveFrom.slice(0, 10), '2026-12-01');
    // 目标草案：12 月 6 个父 ASIN；LGTL0200 = 9–11 月实际均值 × 现金牛系数
    assert.equal(l.targetDrafts[0].period, '2026-12');
    assert.equal(l.targetDrafts[0].rows, 6);
    const det = (await request(server()).get(`/api/strategy/reviews/${reviewId}`).set(chen).expect(200)).body;
    const lg = det.targetDrafts.find((r: { parentAsin: string }) => r.parentAsin === 'B0LGTL0200');
    assert.equal(lg.role, '现金牛');
    assert.ok(Math.abs(lg.sales - lg.baseSales) < 0.01);
    const sales = parseCsvText(readFileSync(join(DEMO, '04_销售明细_2026-09至2026-11.csv'), 'utf8'));
    const h = sales[0];
    const avg = sales.slice(1).filter((r) => r[h.indexOf('父ASIN')] === 'B0LGTL0200').reduce((t, r) => t + Number(r[h.indexOf('销售额')] || 0), 0) / 3;
    assert.ok(Math.abs(lg.baseSales - avg) < 1, `${lg.baseSales} vs ${avg}`);
    const toy = det.targetDrafts.find((r: { parentAsin: string }) => r.parentAsin === 'B0TOYT0200');
    assert.equal(toy.role, '增长');
    assert.ok(Math.abs(toy.sales - toy.baseSales * 1.15) < 0.02);
    // 激励适用范围：新品分成（适用 发射 / 增长）自 12 月不再计入 B0LGTL0200
    assert.deepEqual(
      l.incentiveScope.map((x: { schemeCode: string; parentAsin: string; change: string; period: string }) => [x.schemeCode, x.parentAsin, x.change, x.period]),
      [['DEMO-DEV-01', 'B0LGTL0200', 'removed', '2026-12']],
    );
    // 角色生效：12 月起为现金牛，11 月仍为增长
    const dec = (await request(server()).get('/api/strategy/portfolio?period=2026-11').set(chen).expect(200)).body.rows.find((r: { parentAsin: string }) => r.parentAsin === 'B0LGTL0200');
    assert.equal(dec.role, '增长');
    assert.deepEqual(dec.history.map((x: { role: string; effectiveFrom: string }) => [x.effectiveFrom, x.role]), [['2026-01', '增长'], ['2026-12', '现金牛']]);
  });

  it('目标草案发布为目标版本，目标行引用组合角色', async () => {
    draftScope = (await request(server()).post(`/api/strategy/reviews/${reviewId}/publish-targets`).set(chen).expect(201)).body.scope;
    await request(server()).post(`/api/strategy/reviews/${reviewId}/publish-targets`).set(chen).expect(400);
    const t = (await request(server()).get(`/api/planning/targets?version=${encodeURIComponent(draftScope)}`).set(admin).expect(200)).body;
    assert.equal(t.rows.length, 6);
    assert.ok(t.rows.every((r: { role: string; period: string }) => r.role && r.period === '2026-12'));
    // 发布的草案版本不会顶替导入的年度目标成为默认版本
    assert.equal(t.versions[0], '2026 Demo 版本 V1');
  });

  it('追溯期间的角色调整需总经理级批准；批准后重算当月提成，新品分成按新角色剔除', async () => {
    const id = (await request(server()).post('/api/strategy/reviews').set(chen).send({ period: '2026-11' }).expect(201)).body.id;
    await request(server())
      .put(`/api/strategy/reviews/${id}/items`)
      .set(chen)
      .send({ items: [{ parentAsin: 'B0LGTL0200', toRole: '现金牛', effectiveFrom: '2026-11', reason: '11 月起即按现金牛管理（追溯）' }] })
      .expect(200);
    const sub = (await request(server()).post(`/api/strategy/reviews/${id}/submit`).set(chen).expect(201)).body;
    assert.equal(sub.level, 'gm');
    assert.match(sub.levelReason, /追溯/);
    const ok = (await request(server()).post(`/api/strategy/reviews/${id}/approve`).set(zhou).send({}).expect(201)).body;
    assert.deepEqual(ok.linkage.incentiveScope.map((x: { parentAsin: string; change: string; period: string }) => [x.parentAsin, x.change, x.period]), [['B0LGTL0200', 'removed', '2026-11']]);

    const golden = parseCsvText(readFileSync(join(DEMO, '10_预期结果_提成与奖金汇总.csv'), 'utf8')).filter((r) => r[0] === '2026-11' && r[2] === 'E401')[0];
    for (const m of ['2026-09', '2026-10', '2026-11']) await request(server()).post('/api/incentive/runs').set(admin).send({ period: m }).expect(201);
    const [dev] = (await request(server()).get('/api/incentive/results?period=2026-11&empNo=E401').set(admin).expect(200)).body.rows;
    assert.ok(dev.base < Number(golden[5]), `${dev.base} 应小于金标准 ${golden[5]}`);
    assert.ok(dev.trace.some((t: string) => /B0LGTL0200.*不在适用范围/.test(t)), JSON.stringify(dev.trace));
    // 9、10 月不受影响
    const [oct] = (await request(server()).get('/api/incentive/results?period=2026-10&empNo=E401').set(admin).expect(200)).body.rows;
    const goldOct = parseCsvText(readFileSync(join(DEMO, '10_预期结果_提成与奖金汇总.csv'), 'utf8')).filter((r) => r[0] === '2026-10' && r[2] === 'E401')[0];
    assert.ok(Math.abs(oct.final - Number(goldOct[13])) < 0.01);
  });

  it('跨事业部的评审需总经理级批准；发起人不能批准；驳回需理由', async () => {
    const id = (await request(server()).post('/api/strategy/reviews').set(chen).send({ period: '2026-11' }).expect(201)).body.id;
    await request(server())
      .put(`/api/strategy/reviews/${id}/items`)
      .set(chen)
      .send({
        items: [
          { parentAsin: 'B0TOYT0300', toRole: '增长', reason: '磁性画板爬坡顺利' },
          { parentAsin: 'B0LGTL0300', toRole: '增长', reason: '星空投影灯爬坡顺利' },
        ],
      })
      .expect(200);
    const sub = (await request(server()).post(`/api/strategy/reviews/${id}/submit`).set(chen).expect(201)).body;
    assert.equal(sub.level, 'gm');
    assert.match(sub.levelReason, /跨事业部/);
    await request(server()).post(`/api/strategy/reviews/${id}/reject`).set(zhou).send({ note: '' }).expect(400);
    const r = (await request(server()).post(`/api/strategy/reviews/${id}/reject`).set(zhou).send({ note: '下月看完 Q4 数据再定' }).expect(201)).body;
    assert.equal(r.status, 'rejected');
    const list = (await request(server()).get('/api/strategy/reviews').set(chen).expect(200)).body;
    assert.deepEqual(list.map((x: { status: string }) => x.status), ['rejected', 'approved', 'approved']);
  });
});
