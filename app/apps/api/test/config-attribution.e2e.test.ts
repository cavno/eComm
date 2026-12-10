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
const MONTHS = ['2026-09', '2026-10', '2026-11'];

describe('M4 配置治理 · 业绩归属引擎', () => {
  let app: INestApplication;
  let admin: { Authorization: string };
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    const pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await pool.end();
    admin = await login('admin', 'pw-test');
  });

  after(async () => {
    await app?.close();
  });

  it('业绩归属规则以已发布配置版本存在，并按期间生效', async () => {
    const types = (await request(server()).get('/api/config/types').set(admin).expect(200)).body;
    assert.ok(types.some((t: { code: string; simulatable: boolean }) => t.code === 'attribution_rule' && t.simulatable));
    const schemes = (await request(server()).get('/api/config/schemes?type=attribution_rule').set(admin).expect(200)).body;
    assert.equal(schemes.length, 1);
    assert.equal(schemes[0].code, 'DEMO-ATTR-01');
    assert.equal(schemes[0].activeVersion.versionNo, 1);
  });

  it('业绩归属逐行落库，与 11 号预期结果逐行一致', async () => {
    const expected = parseCsvText(readFileSync(join(DEMO, '11_预期结果_业绩归属明细.csv'), 'utf8'))
      .slice(1)
      .filter((r) => r.length > 1);
    let total = 0;
    for (const m of MONTHS) {
      const run = (await request(server()).post('/api/attribution/runs').set(admin).send({ period: m }).expect(201)).body;
      assert.equal(run.rule.scheme, 'DEMO-ATTR-01');
      const { rows } = (await request(server()).get(`/api/attribution/lines?period=${m}`).set(admin).expect(200)).body;
      const want = expected.filter((r) => r[0] === m);
      assert.equal(rows.length, want.length, `${m} 行数`);
      const key = (msku: string, range: string, empNo: string, role: string) => [msku, range, empNo, role].join('|');
      const got = new Map(rows.map((r: { msku: string; dateRange: string; empNo: string; role: string }) => [key(r.msku, r.dateRange, r.empNo, r.role), r]));
      for (const [, pasin, pname, msku, range, stage, monthNo, name, empNo, role, share, rowGross, attrGross] of want) {
        const g = got.get(key(msku, range, empNo, role)) as Record<string, string | number>;
        const tag = `${m} ${msku} ${range} ${name} ${role}`;
        assert.ok(g, `${tag} 缺失`);
        assert.equal(g.parentAsin, pasin, tag);
        assert.equal(g.parentName, pname, tag);
        assert.equal(g.stage, stage, tag);
        assert.equal(g.monthNo, Number(monthNo), tag);
        assert.equal(g.name, name, tag);
        assert.ok(Math.abs(Number(g.share) - Number(share)) <= 0.00005 + 1e-12, `${tag} 份额 ${g.share} ≠ ${share}`);
        assert.ok(Math.abs(Number(g.rowGross) - Number(rowGross)) <= 0.005, `${tag} 行毛利`);
        assert.ok(Math.abs(Number(g.attrGross) - Number(attrGross)) <= 0.01, `${tag} 归属毛利 ${g.attrGross} ≠ ${attrGross}`);
      }
      total += rows.length;
    }
    assert.equal(total, expected.length);
  });

  it('归属明细按数据范围过滤：运营只看到本人', async () => {
    await request(server()).post('/api/org/employees/E102/account').set(admin).send({ username: 'zhangsan', password: 'zhangsan-pw' }).expect(201);
    const zs = await login('zhangsan', 'zhangsan-pw');
    const { rows } = (await request(server()).get('/api/attribution/lines?period=2026-09').set(zs).expect(200)).body;
    assert.ok(rows.length > 0);
    assert.ok(rows.every((r: { empNo: string }) => r.empNo === 'E102'));
    await request(server()).post('/api/attribution/runs').set(zs).send({ period: '2026-09' }).expect(403);
  });

  it('配置治理全流程：复制 → 修改（字段级日志）→ 校验 → 预演（必做）→ 提交 → 审批分离 → 发布并切分生效期', async () => {
    const schemes = (await request(server()).get('/api/config/schemes?type=attribution_rule').set(admin).expect(200)).body;
    const v1 = schemes[0].activeVersion.id;
    const { versionId: v2 } = (await request(server()).post(`/api/config/versions/${v1}/copy`).set(admin).send({ effectiveFrom: '2026-11-01' }).expect(201)).body;
    const draft = (await request(server()).get(`/api/config/versions/${v2}`).set(admin).expect(200)).body;
    const params = structuredClone(draft.params);
    params.template['成熟期']['主运营'] = 0.75;
    params.template['成熟期']['广告投放'] = 0.25;
    const upd = (await request(server()).put(`/api/config/versions/${v2}`).set(admin).send({ params, reason: '加大成熟品广告投放份额' }).expect(200)).body;
    assert.equal(upd.changed, 2);
    await request(server()).post(`/api/config/versions/${v2}/submit`).set(admin).expect(400);
    assert.deepEqual((await request(server()).post(`/api/config/versions/${v2}/validate`).set(admin).expect(201)).body, { ok: true, errors: [] });
    const noSim = await request(server()).post(`/api/config/versions/${v2}/submit`).set(admin).expect(400);
    assert.match(noSim.body.message, /预演/);
    const sim = (await request(server()).post(`/api/config/versions/${v2}/simulate`).set(admin).send({ period: '2026-11' }).expect(201)).body;
    assert.equal(sim.baseline.label, 'DEMO-ATTR-01 v1');
    const byName = Object.fromEntries(sim.rows.map((r: { label: string; diff: number }) => [r.label, r.diff]));
    assert.ok(byName['刘广告'] > 0 && byName['张三'] < 0, '成熟品广告份额上调：广告投放增加、主运营减少');
    const totals = sim.summary.find((s: { label: string }) => s.label === '归属毛利合计');
    assert.ok(Math.abs(totals.current - totals.proposed) < 0.05, '份额合计不变，总归属毛利不变');
    await request(server()).post(`/api/config/versions/${v2}/submit`).set(admin).expect(201);

    // 审批人：华财务开通账号并授予“配置审批人”；配置人不能审批自己的版本
    await request(server()).post(`/api/config/versions/${v2}/approve`).set(admin).send({ note: 'x' }).expect(403);
    await request(server()).post('/api/org/employees/E951/account').set(admin).send({ username: 'hua', password: 'hua-pw-123' }).expect(201);
    const hua0 = await login('hua', 'hua-pw-123');
    await request(server()).post(`/api/config/versions/${v2}/approve`).set(hua0).send({ note: 'x' }).expect(403);
    await request(server()).post('/api/platform/identity/users/hua/roles').set(admin).send({ role: 'config_approver' }).expect(201);
    const hua = await login('hua', 'hua-pw-123');
    await request(server()).post(`/api/config/versions/${v2}/approve`).set(hua).send({}).expect(400);
    const ok = (await request(server()).post(`/api/config/versions/${v2}/approve`).set(hua).send({ note: '追溯至 11 月：Demo 演示' }).expect(201)).body;
    assert.equal(ok.status, 'published');
    const v1d = (await request(server()).get(`/api/config/versions/${v1}`).set(admin).expect(200)).body;
    assert.equal(v1d.effectiveTo, '2026-10-31');
    const v2d = (await request(server()).get(`/api/config/versions/${v2}`).set(admin).expect(200)).body;
    assert.deepEqual(v2d.diff.map((d: { path: string }) => d.path).sort(), ['template.成熟期.主运营', 'template.成熟期.广告投放']);
    assert.deepEqual(
      v2d.changeLog.map((l: { action: string }) => l.action),
      ['copied', 'edited', 'edited', 'validated', 'simulated', 'submitted', 'approved'],
    );
    // 已发布版本只读
    await request(server()).put(`/api/config/versions/${v2}`).set(admin).send({ note: 'x' }).expect(400);

    // 新规则只作用于生效期内：10 月仍按 v1，11 月按 v2
    const oct = (await request(server()).post('/api/attribution/runs').set(admin).send({ period: '2026-10' }).expect(201)).body;
    const nov = (await request(server()).post('/api/attribution/runs').set(admin).send({ period: '2026-11' }).expect(201)).body;
    assert.equal(oct.rule.versionNo, 1);
    assert.equal(nov.rule.versionNo, 2);
    const runs = (await request(server()).get('/api/attribution/runs?period=2026-11').set(admin).expect(200)).body;
    assert.deepEqual(runs.map((r: { status: string }) => r.status), ['current', 'superseded']);
  });

  it('校验器拒绝不完整的规则', async () => {
    const schemes = (await request(server()).get('/api/config/schemes?type=attribution_rule').set(admin).expect(200)).body;
    const { versionId } = (await request(server()).post(`/api/config/versions/${schemes[0].activeVersion.id}/copy`).set(admin).send({ effectiveFrom: '2026-12-15' }).expect(201)).body;
    const p = (await request(server()).get(`/api/config/versions/${versionId}`).set(admin).expect(200)).body.params;
    p.template['新品期']['主运营'] = 0.7;
    p.stage_by_month[1][0] = 8;
    p.sales_share_for_appraisal['客服'] = 0.1;
    await request(server()).put(`/api/config/versions/${versionId}`).set(admin).send({ params: p }).expect(200);
    const v = (await request(server()).post(`/api/config/versions/${versionId}/validate`).set(admin).expect(201)).body;
    assert.equal(v.ok, false);
    const text = v.errors.join('\n');
    assert.match(text, /新品期.*合计/);
    assert.match(text, /不连续/);
    assert.match(text, /客服/);
    assert.match(text, /1 日/);
  });

  it('期间锁：锁定后不能重算归属、不能发布追溯到锁定期间的版本；解锁须从最近期间开始', async () => {
    await request(server()).post('/api/config/period-locks').set(admin).send({ period: '2026-10', reason: '10 月提成已发放' }).expect(201);
    await request(server()).post('/api/config/period-locks').set(admin).send({ period: '2026-11', reason: '11 月提成已确认' }).expect(201);
    const refused = await request(server()).post('/api/attribution/runs').set(admin).send({ period: '2026-11' }).expect(400);
    assert.match(refused.body.message, /锁定/);
    const schemes = (await request(server()).get('/api/config/schemes?type=attribution_rule').set(admin).expect(200)).body;
    const { versionId } = (await request(server()).post(`/api/config/versions/${schemes[0].activeVersion.id}/copy`).set(admin).send({ effectiveFrom: '2026-11-01' }).expect(201)).body;
    const v = (await request(server()).post(`/api/config/versions/${versionId}/validate`).set(admin).expect(201)).body;
    assert.match(v.errors.join(), /锁定/);
    await request(server()).delete('/api/config/period-locks/2026-10?reason=x').set(admin).expect(400);
    await request(server()).delete('/api/config/period-locks/2026-11?reason=重算').set(admin).expect(200);
    await request(server()).delete('/api/config/period-locks/2026-10?reason=重算').set(admin).expect(200);
    await request(server()).post('/api/attribution/runs').set(admin).send({ period: '2026-11' }).expect(201);
  });
});
