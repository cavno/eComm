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

// 10 号预期结果的数值列（列号）→ 接口字段
const NUMERIC: [number, string, string][] = [
  [5, 'base', '计提基数'],
  [7, 'calc', '基础计提额'],
  [9, 'deduct', '扣减合计'],
  [10, 'cap', '封顶'],
  [11, 'poolOut', '交入团队池'],
  [12, 'poolIn', '团队池分得'],
  [13, 'final', '应发合计'],
  [14, 'current', '当期发放'],
  [15, 'deferred', '递延金额'],
];

describe('M4 提成引擎（与 10 号预期结果逐行核对）', () => {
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

  it('8 个 Demo 方案与通用设置以已发布配置版本存在；输入经导入中心入账', async () => {
    const schemes = (await request(server()).get('/api/config/schemes?type=commission_scheme').set(admin).expect(200)).body;
    assert.deepEqual(
      schemes.map((s: { code: string }) => s.code),
      ['DEMO-ADS-01', 'DEMO-BONUS-01', 'DEMO-DEV-01', 'DEMO-OPS-01', 'DEMO-OPS-02', 'DEMO-OPS-03', 'DEMO-PUR-01', 'DEMO-SCM-01'],
    );
    const settings = (await request(server()).get('/api/config/schemes?type=incentive_settings').set(admin).expect(200)).body;
    assert.equal(settings[0].code, 'DEMO-COMMON');
    const importers = (await request(server()).get('/api/ingest/importers').set(admin).expect(200)).body.importers.map((i: { code: string }) => i.code);
    for (const c of ['perf_grades', 'incentive_events', 'incentive_metrics']) assert.ok(importers.includes(c), c);
  });

  it('必须按月顺序核算：先算 10 月被拒绝', async () => {
    const r = await request(server()).post('/api/incentive/runs').set(admin).send({ period: '2026-10' }).expect(400);
    assert.match(r.body.message, /请先核算 2026-09/);
  });

  it('三个月按顺序核算，结果与 10 号预期结果逐行一致（金额 ±0.01，门槛 / 系数 / 备注文字一致）', async () => {
    const expected = parseCsvText(readFileSync(join(DEMO, '10_预期结果_提成与奖金汇总.csv'), 'utf8'))
      .slice(1)
      .filter((r) => r.length > 1);
    let total = 0;
    for (const m of MONTHS) {
      const run = (await request(server()).post('/api/incentive/runs').set(admin).send({ period: m }).expect(201)).body;
      assert.equal(run.status, 'computed');
      const { rows } = (await request(server()).get(`/api/incentive/results?period=${m}`).set(admin).expect(200)).body;
      const want = expected.filter((r) => r[0] === m);
      assert.equal(rows.length, want.length, `${m} 行数`);
      const got = new Map(rows.map((r: { empNo: string; scheme: string }) => [`${r.empNo}|${r.scheme}`, r]));
      for (const w of want) {
        const tag = `${m} ${w[1]} ${w[4]}`;
        const g = got.get(`${w[2]}|${w[4]}`) as Record<string, number | string | null>;
        assert.ok(g, `${tag} 缺失`);
        assert.equal(g.position, w[3], `${tag} 岗位`);
        for (const [i, k, label] of NUMERIC) {
          const exp = w[i] === '' ? null : Number(w[i]);
          if (exp == null) assert.equal(g[k], null, `${tag} ${label}`);
          else assert.ok(Math.abs(Number(g[k]) - exp) <= 0.01 + 1e-9, `${tag} ${label}：${g[k]} ≠ ${exp}`);
        }
        assert.equal(g.releaseAt, w[16], `${tag} 发放时点`);
        // 文字列：门槛判定（新品分成按父 ASIN 编码列示，金标准用内部代号，不比对）、调节系数、备注
        if (!String(w[4]).startsWith('DEMO-DEV')) assert.equal(g.gate, w[6], `${tag} 门槛判定`);
        assert.equal(g.coefs, w[8], `${tag} 调节系数`);
        assert.equal(g.note, w[17], `${tag} 备注`);
      }
      total += rows.length;
    }
    assert.equal(total, expected.length);
  });

  it('负数结转与奖金池结转读取上期结果；一票否决与封顶写入备注', async () => {
    const runs = (await request(server()).get('/api/incentive/runs').set(admin).expect(200)).body as { period: string; stats: { prevRunId: number | null } }[];
    const byP = new Map(runs.map((r) => [r.period, r]));
    assert.equal(byP.get('2026-09')!.stats.prevRunId, null);
    assert.ok(byP.get('2026-10')!.stats.prevRunId);
    const { rows } = (await request(server()).get('/api/incentive/results?period=2026-10&empNo=E202').set(admin).expect(200)).body;
    assert.match(rows[0].note, /一票否决/);
    assert.ok(Array.isArray(rows[0].trace) && rows[0].trace.length > 0);
  });

  it('数据范围：运营专员只看到本人；确认需另一人，确认后锁定期间', async () => {
    await request(server()).post('/api/org/employees/E102/account').set(admin).send({ username: 'zhang', password: 'zhang-pw-123' }).expect(201);
    const zhang = await login('zhang', 'zhang-pw-123');
    const mine = (await request(server()).get('/api/incentive/results?period=2026-09').set(zhang).expect(200)).body.rows;
    assert.deepEqual([...new Set(mine.map((r: { empNo: string }) => r.empNo))], ['E102']);
    await request(server()).post('/api/incentive/runs').set(zhang).send({ period: '2026-09' }).expect(403);

    const runs = (await request(server()).get('/api/incentive/runs?period=2026-09').set(admin).expect(200)).body;
    const id = runs.find((r: { status: string }) => r.status === 'computed').id;
    // 核算人（admin）不能自己确认
    await request(server()).post(`/api/incentive/runs/${id}/confirm`).set(admin).expect(403);
    // 配置审批人先由运营总监岗位担任（岗位权限包授予）
    await request(server()).post('/api/org/employees/E001/account').set(admin).send({ username: 'zhou', password: 'zhou-pw-123' }).expect(201);
    const zhou = await login('zhou', 'zhou-pw-123');
    const me = (await request(server()).get('/api/auth/me').set(zhou).expect(200)).body;
    assert.ok(me.roles.includes('config_approver'), JSON.stringify(me.roles));
    const ten = (await request(server()).get('/api/incentive/runs?period=2026-10').set(admin).expect(200)).body[0].id;
    await request(server()).post(`/api/incentive/runs/${ten}/confirm`).set(zhou).expect(400); // 9 月未确认
    const ok = (await request(server()).post(`/api/incentive/runs/${id}/confirm`).set(zhou).expect(201)).body;
    assert.equal(ok.locked, true);
    await request(server()).post('/api/incentive/runs').set(admin).send({ period: '2026-09' }).expect(400);
    await request(server()).post('/api/attribution/runs').set(admin).send({ period: '2026-09' }).expect(400);
  });

  it('方案参数修改可预演：广告效率费率 5% → 6%，逐人对比应发合计', async () => {
    const schemes = (await request(server()).get('/api/config/schemes?type=commission_scheme').set(admin).expect(200)).body;
    const ads = schemes.find((s: { code: string }) => s.code === 'DEMO-ADS-01');
    const v = { id: (await request(server()).post(`/api/config/versions/${ads.activeVersion.id}/copy`).set(admin).send({ effectiveFrom: '2027-01-01' }).expect(201)).body.versionId };
    const detail = (await request(server()).get(`/api/config/versions/${v.id}`).set(admin).expect(200)).body;
    await request(server())
      .put(`/api/config/versions/${v.id}`)
      .set(admin)
      .send({ params: { ...detail.params, rate: 0.06 }, reason: '预演' })
      .expect(200);
    const val = (await request(server()).post(`/api/config/versions/${v.id}/validate`).set(admin).expect(201)).body;
    assert.equal(val.ok, true, JSON.stringify(val));
    const sim = (await request(server()).post(`/api/config/versions/${v.id}/simulate`).set(admin).send({ period: '2026-11' }).expect(201)).body;
    const e301 = sim.rows.find((r: { key: string }) => r.key === 'E301');
    assert.ok(e301.diff > 0);
    const others = sim.rows.filter((r: { key: string }) => !['E301', 'E302'].includes(r.key));
    assert.ok(others.every((r: { diff: number }) => r.diff === 0));
  });

  it('参数校验：区间不连续、未知模板会被拒绝', async () => {
    const schemes = (await request(server()).get('/api/config/schemes?type=commission_scheme').set(admin).expect(200)).body;
    const ops = schemes.find((s: { code: string }) => s.code === 'DEMO-OPS-01');
    const v = { id: (await request(server()).post(`/api/config/versions/${ops.activeVersion.id}/copy`).set(admin).send({ effectiveFrom: '2027-01-01' }).expect(201)).body.versionId };
    const detail = (await request(server()).get(`/api/config/versions/${v.id}`).set(admin).expect(200)).body;
    await request(server())
      .put(`/api/config/versions/${v.id}`)
      .set(admin)
      .send({ params: { ...detail.params, progressive: [[0, 50000, 0.02], [60000, null, 0.03]] }, reason: 't' })
      .expect(200);
    const val = (await request(server()).post(`/api/config/versions/${v.id}/validate`).set(admin).expect(201)).body;
    assert.equal(val.ok, false);
    assert.ok(val.errors.some((e: string) => e.includes('不连续')));
  });
});
