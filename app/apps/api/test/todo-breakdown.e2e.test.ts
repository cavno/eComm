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
import { splitExact } from '../src/l3/planning/breakdown.service';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const V1 = '2026 Demo 版本 V1';
const near = (a: number, b: number, eps = 0.02) => Math.abs(a - b) <= eps;

type Todo = { kind: string; ref: string; title: string; route: string; overdue: boolean; dueAt: string | null };
type Amounts = { sales: number; gross: number; adSpend: number; units: number };
type Person = {
  empNo: string; name: string; mine: boolean; totals: Amounts; confirmation: { id: number; status: string; reply: string | null } | null;
  parents: { parentAsin: string; handover: boolean; months: { period: string; salesShare: number; grossShare: number; handover: boolean; amounts: Amounts }[] }[];
};
type Unit = { unitCode: string; full: boolean; totals: Amounts | null; grossToSupport: number | null; byMonth: ({ period: string } & Amounts)[]; people: Person[] };

describe('MVP 补齐：待办中心与目标分解', () => {
  let app: INestApplication;
  type H = { Authorization: string };
  let admin: H, zhou: H, chen: H, zhang: H;
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  const account = async (empNo: string, username: string) => {
    await request(server()).post(`/api/org/employees/${empNo}/account`).set(admin).send({ username, password: `${username}-pw-123` }).expect(201);
    return login(username, `${username}-pw-123`);
  };
  const todos = async (h: H): Promise<Todo[]> => (await request(server()).get('/api/todos').set(h).expect(200)).body.items;
  const kinds = async (h: H) => (await todos(h)).map((t) => t.kind);
  const breakdown = async (h: H, q = 'from=2026-11&to=2026-11') => (await request(server()).get(`/api/planning/breakdown?${q}`).set(h).expect(200)).body;

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    const pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await pool.end();
    admin = await login('admin', 'pw-test');
    zhou = await account('E001', 'zhou');
    chen = await account('E201', 'chen');
    zhang = await account('E102', 'zhang');
  });

  after(async () => {
    await app?.close();
  });

  it('splitExact：最大余数法拆分，合计与输入完全一致', () => {
    const parts = splitExact(1200000.01, [607000, 301000, 176000]);
    assert.equal(Math.round(parts.reduce((s, x) => s + x, 0) * 100), 120000001);
    assert.deepEqual(splitExact(0.03, [1, 1]), [0.02, 0.01]);
    assert.deepEqual(splitExact(10, [0, 0]), [5, 5]); // 无权重时均摊
  });

  it('目标分解：负责人目标按归属份额逐日计算，交接按日拆分，与事业部合计勾稽', async () => {
    const d = await breakdown(admin);
    assert.equal(d.version, V1);
    assert.equal(d.current, V1);
    assert.deepEqual(d.months, ['2026-09', '2026-10', '2026-11']);
    const bu2: Unit = d.units.find((u: Unit) => u.unitCode === 'ORG-OPS-BU2');
    assert.equal(bu2.totals!.sales, 1084000);
    const zhao = bu2.people.find((p) => p.empNo === 'E202')!;
    const sun = bu2.people.find((p) => p.empNo === 'E203')!;
    // B0LGTL0300：赵六负责至 11-15，孙七自 11-16 接手 → 11 月各 15/30
    for (const p of [zhao, sun]) {
      const m = p.parents.find((x) => x.parentAsin === 'B0LGTL0300')!.months[0];
      assert.equal(m.salesShare, 0.5);
      assert.equal(m.handover, true);
      assert.equal(m.amounts.sales, 88000);
    }
    assert.equal(zhao.parents.find((x) => x.parentAsin === 'B0LGTL0100')!.months[0].handover, false);
    // 事业部二没有协作运营：负责人销售额考核份额之和 = 事业部目标；运营毛利 + 支持岗位毛利 = 事业部毛利
    assert.ok(near(bu2.people.reduce((s, p) => s + p.totals.sales, 0), bu2.totals!.sales));
    assert.ok(near(bu2.people.reduce((s, p) => s + p.totals.gross, 0) + bu2.grossToSupport!, bu2.totals!.gross));
    const company = d.company.totals.sales;
    assert.equal(company, d.units.reduce((s: number, u: Unit) => s + u.totals!.sales, 0));
  });

  it('目标分解数据范围：事业部经理看本事业部；员工只看本人目标', async () => {
    const c = await breakdown(chen);
    assert.deepEqual(c.units.map((u: Unit) => u.unitCode), ['ORG-OPS-BU2']);
    assert.equal(c.company, null);
    const z = await breakdown(zhang);
    assert.equal(z.units.length, 1);
    const [u] = z.units as Unit[];
    assert.equal(u.full, false);
    assert.equal(u.totals, null);
    assert.deepEqual(u.people.map((p) => p.empNo), ['E102']);
    assert.equal(u.people[0].mine, true);
  });

  it('自上而下分解：预览合计精确；只能分解所辖事业部；发布为新版本且基准其余行不变', async () => {
    const body = { baseVersion: V1, buUnit: 'ORG-OPS-BU2', method: 'current', months: [{ period: '2026-11', sales: 1200000.01 }] };
    await request(server()).post('/api/planning/breakdown/allocate').set(zhang).send(body).expect(403);
    await request(server()).post('/api/planning/breakdown/allocate').set(chen).send({ ...body, buUnit: 'ORG-OPS-BU1' }).expect(403);
    const plan = (await request(server()).post('/api/planning/breakdown/allocate').set(chen).send(body).expect(201)).body;
    assert.equal(plan.totals.sales.next, 1200000.01);
    assert.equal(plan.totals.gross.next, plan.totals.gross.base); // 未填写的指标保持基准合计
    const led = plan.rows.find((r: { parentAsin: string }) => r.parentAsin === 'B0LGTL0100');
    assert.ok(near(led.next.sales, (1200000.01 * 607000) / 1084000, 0.01));
    const hist = (await request(server()).post('/api/planning/breakdown/allocate').set(chen).send({ ...body, method: 'history', historyMonths: 2 }).expect(201)).body;
    assert.deepEqual(hist.historyWindow, ['2026-10', '2026-11']);
    assert.equal(hist.totals.sales.next, 1200000.01);
    await request(server()).post('/api/planning/breakdown/publish').set(chen).send(body).expect(400); // 缺版本名
    const pub = (await request(server()).post('/api/planning/breakdown/publish').set(chen).send({ ...body, name: 'V1-BU2 调整', note: '11 月上调' }).expect(201)).body;
    assert.equal(pub.scope, 'V1-BU2 调整');
    const nd = await breakdown(admin, `version=${encodeURIComponent('V1-BU2 调整')}`);
    assert.equal(nd.isCurrent, false); // 生效版本仍由指标中心指定
    const nbu2: Unit = nd.units.find((u: Unit) => u.unitCode === 'ORG-OPS-BU2');
    const nbu1: Unit = nd.units.find((u: Unit) => u.unitCode === 'ORG-OPS-BU1');
    const od = await breakdown(admin, '');
    const obu1: Unit = od.units.find((u: Unit) => u.unitCode === 'ORG-OPS-BU1');
    const obu2: Unit = od.units.find((u: Unit) => u.unitCode === 'ORG-OPS-BU2');
    assert.ok(near(nbu2.byMonth.find((m) => m.period === '2026-11')!.sales, 1200000.01));
    assert.deepEqual(nbu2.byMonth.find((m) => m.period === '2026-10'), obu2.byMonth.find((m) => m.period === '2026-10'));
    assert.deepEqual(nbu1.totals, obu1.totals);
    const audit = (await request(server()).get('/api/platform/audit?action=planning.breakdown_published').set(admin).expect(200)).body;
    assert.ok(JSON.stringify(audit).includes('V1-BU2 调整'));
  });

  it('待办中心：目标确认 → 异议 → 答复 → 重新确认，待办随单据状态出现与消失', async () => {
    assert.ok((await kinds(zhang)).includes('target_confirm'));
    assert.ok(!(await kinds(admin)).includes('target_confirm')); // 系统账号没有员工档案
    const t = (await todos(zhang)).find((x) => x.kind === 'target_confirm')!;
    assert.match(t.route, /^\/planning\/breakdown\?version=/);
    assert.ok(t.dueAt); // 按类型时限推算截止日
    await request(server()).post('/api/planning/breakdown/confirm').set(zhang).send({ version: V1, action: 'dispute' }).expect(400); // 异议须写原因
    await request(server()).post('/api/planning/breakdown/confirm').set(zhang).send({ version: V1, action: 'dispute', note: '磁性画板 11 月目标偏高，建议 10 万' }).expect(201);
    assert.ok(!(await kinds(zhang)).includes('target_confirm'));
    assert.ok((await kinds(zhou)).includes('target_dispute'));
    assert.ok(!(await kinds(chen)).includes('target_dispute')); // 不在事业部二的数据范围
    const c = (await breakdown(zhang)).units[0].people[0].confirmation;
    assert.equal(c.status, 'disputed');
    await request(server()).post(`/api/planning/breakdown/confirmations/${c.id}/reply`).set(zhang).send({ reply: 'x' }).expect(403);
    await request(server()).post(`/api/planning/breakdown/confirmations/${c.id}/reply`).set(zhou).send({ reply: '维持：11 月有大促备货' }).expect(201);
    assert.ok(!(await kinds(zhou)).includes('target_dispute'));
    const again = (await todos(zhang)).find((x) => x.kind === 'target_confirm')!;
    assert.match(again.title, /重新确认/);
    await request(server()).post('/api/planning/breakdown/confirm').set(zhang).send({ version: V1, action: 'confirm' }).expect(201);
    await request(server()).post('/api/planning/breakdown/confirm').set(zhang).send({ version: V1, action: 'confirm' }).expect(400);
    assert.ok(!(await kinds(zhang)).includes('target_confirm'));
    await request(server()).post('/api/planning/breakdown/confirm').set(zhou).send({ version: V1, action: 'confirm' }).expect(400); // 总监名下没有目标
  });

  it('待办中心：职责分离——经办人本人不收到确认 / 审批待办', async () => {
    // 提成核算：admin 核算，确认待办派给总监，不派给核算人
    await request(server()).post('/api/incentive/runs').set(admin).send({ period: '2026-09' }).expect(201);
    assert.ok((await kinds(zhou)).includes('incentive_confirm'));
    assert.ok(!(await kinds(admin)).includes('incentive_confirm'));
    assert.ok((await kinds(zhang)).includes('incentive_review_own'));
    // 配置审批：admin 提交，总监审批
    const schemes = (await request(server()).get('/api/config/schemes?type=attribution_rule').set(admin).expect(200)).body;
    const { versionId } = (await request(server()).post(`/api/config/versions/${schemes[0].activeVersion.id}/copy`).set(admin).send({ effectiveFrom: '2026-12-01' }).expect(201)).body;
    await request(server()).post(`/api/config/versions/${versionId}/validate`).set(admin).expect(201);
    await request(server()).post(`/api/config/versions/${versionId}/simulate`).set(admin).send({ period: '2026-11' }).expect(201);
    await request(server()).post(`/api/config/versions/${versionId}/submit`).set(admin).expect(201);
    const mine = (await todos(zhou)).filter((x) => x.kind === 'config_approval');
    assert.equal(mine.length, 1);
    assert.equal(mine[0].ref, `config_version:${versionId}`);
    assert.ok(!(await kinds(admin)).includes('config_approval'));
    const count = (await request(server()).get('/api/todos/count').set(zhou).expect(200)).body;
    assert.equal(count.total, (await todos(zhou)).length);
    await request(server()).post(`/api/config/versions/${versionId}/approve`).set(zhou).send({ note: '12 月起生效' }).expect(201);
    assert.ok(!(await kinds(zhou)).includes('config_approval'));
  });

  it('待办阻塞时长统计：按类型与承办人汇总在途与办结周期；需统计权限', async () => {
    await request(server()).get('/api/todos/stats').set(zhang).expect(403);
    const s = (await request(server()).get('/api/todos/stats').set(zhou).expect(200)).body;
    const k = (code: string) => s.kinds.find((x: { kind: string }) => x.kind === code);
    for (const code of ['config_approval', 'target_confirm', 'target_dispute', 'incentive_confirm', 'payout_approve', 'appraisal_self', 'portfolio_review', 'review_action']) assert.ok(k(code), code);
    assert.equal(k('config_approval').open, 0);
    assert.equal(k('config_approval').completed90, 1);
    assert.equal(k('target_dispute').completed90, 1);
    assert.equal(k('target_confirm').completed90, 1);
    assert.equal(k('incentive_confirm').open, 1);
    assert.ok(s.byAssignee.length > 0);
  });
});
