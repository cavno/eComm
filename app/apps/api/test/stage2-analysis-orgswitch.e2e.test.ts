import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { importDemoFacts, importStage2fDemo, seedDemo } from '../src/seed/demo-seed';
import { OrgSwitchService } from '../src/platform/org/switch/switch.service';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');

type Vals = Record<string, number | null>;
interface Pivot { rows: { keys: string[]; labels: string[]; cells: Record<string, Vals>; total: Vals }[]; columns: { key: string; label: string; values: Vals }[]; total: Vals; warnings: string[]; scope: string }

describe('阶段 2：自助分析（透视、按归属份额拆到人、下钻、视图、导出）与组织切换预演', () => {
  let app: INestApplication;
  let pool: Pool;
  type H = { Authorization: string };
  let admin: H, zhou: H, chen: H, lvmg: H, zhang: H;
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  const account = async (empNo: string, username: string) => {
    await request(server()).post(`/api/org/employees/${empNo}/account`).set(admin).send({ username, password: `${username}-pw-123` }).expect(201);
    return login(username, `${username}-pw-123`);
  };
  const post = (h: H, path: string, body: unknown = {}) => request(server()).post(path).set(h).send(body as object);
  const put = (h: H, path: string, body: unknown = {}) => request(server()).put(path).set(h).send(body as object);
  const get = async (h: H, path: string) => (await request(server()).get(path).set(h).expect(200)).body;
  const pivot = async (h: H, spec: object) => (await post(h, '/api/analysis/pivot', spec).expect(201)).body as Pivot;
  const kinds = async (h: H) => ((await get(h, '/api/todos')).items as { kind: string }[]).map((x) => x.kind);

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await importStage2fDemo(pool, () => undefined);
    admin = await login('admin', 'pw-test');
    zhou = await account('E001', 'zhou');
    chen = await account('E201', 'chen');
    lvmg = await account('E101', 'lvmg');
    zhang = await account('E102', 'zhang');
  });

  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('透视：按负责人拆分与业绩归属落库结果逐人一致，合计不变', async () => {
    const run = (await post(admin, '/api/attribution/runs', { period: '2026-11' }).expect(201)).body;
    assert.ok(run.lines > 0);
    const lines = (await pool.query(`SELECT e.name, sum(l.attr_gross)::float8 AS g FROM l3_attribution.lines l JOIN platform_org.employees e ON e.id = l.employee_id WHERE l.run_id = $1 GROUP BY e.name`, [run.runId])).rows;
    const p = await pivot(admin, { from: '2026-11', to: '2026-11', rows: ['person'], measures: ['gross', 'sales', 'grossMargin'] });
    const byName = new Map(p.rows.map((r) => [r.labels[0], r.total]));
    for (const l of lines) assert.ok(Math.abs((byName.get(l.name)?.gross ?? 0) - l.g) < 1, `${l.name} ${byName.get(l.name)?.gross} vs ${l.g}`);
    // 不拆人时的合计与按人拆分后的合计一致；毛利率由合计值相除
    const flat = await pivot(admin, { from: '2026-11', to: '2026-11', rows: ['bu'], measures: ['gross', 'sales', 'grossMargin'] });
    assert.ok(Math.abs((flat.total.gross ?? 0) - (p.total.gross ?? 0)) < 0.05);
    assert.equal(flat.total.grossMargin, Math.round(((flat.total.gross ?? 0) / (flat.total.sales ?? 1)) * 10000) / 10000);
    assert.equal(flat.rows.length, 2);
  });

  it('透视：列维度、排序、数据范围（运营只看本人父 ASIN，范围外同事合并为“其他人员”）', async () => {
    const p = await pivot(admin, { from: '2026-09', to: '2026-11', rows: ['parent'], cols: ['period'], measures: ['sales'] });
    assert.deepEqual(p.columns.map((c) => c.key), ['2026-09', '2026-10', '2026-11']);
    for (const r of p.rows) {
      const sum = Object.values(r.cells).reduce((s, v) => s + (v.sales ?? 0), 0);
      assert.ok(Math.abs(sum - (r.total.sales ?? 0)) < 0.05);
    }
    // 默认按第一个度量降序
    const sales = p.rows.map((r) => r.total.sales ?? 0);
    assert.deepEqual(sales, [...sales].sort((a, b) => b - a));
    const mine = await pivot(zhang, { from: '2026-11', to: '2026-11', rows: ['person', 'parent'], measures: ['gross'] });
    assert.equal(mine.scope, 'limited');
    assert.ok(mine.rows.every((r) => ['B0TOYT0100', 'B0TOYT0300'].includes(r.keys[1])), JSON.stringify(mine.rows.map((r) => r.keys)));
    assert.ok(mine.rows.some((r) => r.labels[0] === '张三'));
    assert.ok(mine.rows.some((r) => r.labels[0] === '其他人员'));
    assert.ok(!mine.rows.some((r) => r.labels[0] === '李四'));
    assert.ok((mine.total.gross ?? 0) < (p.total.sales ?? 0));
    // 筛选：按名称或编码
    const f = await pivot(admin, { from: '2026-11', to: '2026-11', rows: ['parent'], measures: ['sales'], filters: { bu: ['事业部二（灯具）'] } });
    assert.ok(f.rows.length === 3 && f.rows.every((r) => r.keys[0].startsWith('B0LGTL')));
  });

  it('透视校验、下钻、导出', async () => {
    await post(admin, '/api/analysis/pivot', { from: '2026-11', to: '2026-11', rows: ['bu', 'parent', 'msku', 'shop'], measures: ['sales'] }).expect(400);
    await post(admin, '/api/analysis/pivot', { from: '2026-11', to: '2026-11', rows: ['nope'], measures: ['sales'] }).expect(400);
    await post(admin, '/api/analysis/pivot', { from: '2026-11', to: '2026-09', rows: ['bu'], measures: ['sales'] }).expect(400);
    await post(admin, '/api/analysis/pivot', { from: '2026-11', to: '2026-11', rows: ['bu'], cols: ['bu'], measures: ['sales'] }).expect(400);
    const spec = { from: '2026-09', to: '2026-11', rows: ['parent'], cols: ['period'], measures: ['sales', 'gross'] };
    const p = await pivot(admin, spec);
    const r = p.rows[0];
    const d = (await post(admin, '/api/analysis/detail', { spec, keys: { parent: r.keys[0], period: '2026-10' } }).expect(201)).body;
    assert.ok(d.count > 0);
    assert.ok(Math.abs(d.total.sales - (r.cells['2026-10'].sales ?? 0)) < 0.05);
    assert.ok(d.rows.every((x: { parentAsin: string; period: string }) => x.parentAsin === r.keys[0] && x.period === '2026-10'));
    const x = await post(admin, '/api/analysis/export', { spec, name: '父体月度' }).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    assert.equal(x.status, 201);
    assert.equal((x.body as Buffer).subarray(0, 2).toString(), 'PK');
  });

  it('视图：私有保存、共享要权限、他人只能看不能改', async () => {
    const spec = { from: '2026-11', to: '2026-11', rows: ['person'], cols: [], measures: ['gross'], filters: {} };
    const mine = (await post(zhang, '/api/analysis/views', { name: '我的毛利', spec }).expect(201)).body.id;
    await post(zhang, '/api/analysis/views', { name: '想共享', spec, shared: true }).expect(403);
    const shared = (await post(lvmg, '/api/analysis/views', { name: '事业部一 按人', spec, shared: true }).expect(201)).body.id;
    const zv = await get(zhang, '/api/analysis/views');
    assert.deepEqual(zv.map((v: { id: number }) => v.id).sort(), [mine, shared].sort());
    assert.ok(!(await get(chen, '/api/analysis/views')).some((v: { id: number }) => v.id === mine));
    await post(zhang, '/api/analysis/views', { id: shared, name: '改别人的', spec }).expect(403);
    await request(server()).delete(`/api/analysis/views/${shared}`).set(zhang).expect(403);
    await request(server()).delete(`/api/analysis/views/${mine}`).set(zhang).expect(200);
  });

  let planId = 0;
  it('组织切换：职能制模板 → 影响预演（总监失去数据权限、审批缺口、报表维度）', async () => {
    await post(zhang, '/api/org/switch/plans', { name: 'x', template: 'functional', effectiveDate: '2027-04-01' }).expect(403);
    await post(chen, '/api/org/switch/plans', { name: 'x', template: 'functional', effectiveDate: '2020-01-01' }).expect(400);
    planId = (await post(chen, '/api/org/switch/plans', { name: '2027 职能制切换', template: 'functional', effectiveDate: '2027-04-01' }).expect(201)).body.id;
    await post(lvmg, '/api/org/switch/plans', { name: '另一个', template: 'copy', effectiveDate: '2027-04-01' }).expect(409);
    const im = await get(chen, `/api/org/switch/plans/${planId}/impact`);
    assert.equal(im.summary.headcount, 26);
    assert.equal(im.summary.errors, 0);
    assert.equal(im.summary.unitsRemoved, 4);
    const zhouRow = im.people.find((p: { empNo: string }) => p.empNo === 'E001');
    assert.equal(zhouRow.parentsLost.length, 6);
    const zs = im.people.find((p: { empNo: string }) => p.empNo === 'E102');
    assert.equal(zs.to.unit, 'ORG-OPC');
    assert.deepEqual(zs.to.secondary.map((s: { code: string }) => s.code), ['ORG-OPS-BU1']);
    assert.equal(zs.parentsLost.length, 0);
    const wang = im.people.find((p: { empNo: string }) => p.empNo === 'E101');
    assert.ok(!wang || !wang.parentsLost.length, '事业部经理改任产品线负责人，数据范围不变');
    const gap = im.approvals.find((a: { perm: string }) => a.perm === 'l3.strategy.approve');
    assert.equal(gap.gaps.length, 6);
    assert.ok(im.checks.some((c: { text: string }) => /周总监（E001）/.test(c.text)));
    const r = im.reports.find((x: { parentAsin: string }) => x.parentAsin === 'B0TOYT0100');
    assert.equal(r.before.unit, '事业部一（玩具）');
    assert.equal(r.after.unit, '玩具产品线');
    assert.equal(r.after.tree, 'accounting');
  });

  it('组织切换：编辑单元与映射校验，修正总监映射后缺口消失', async () => {
    await post(chen, `/api/org/switch/plans/${planId}/units`, { code: 'ORG-ROOT', name: '公司', parentCode: 'ORG-PL', unitType: 'investment_center', tree: 'admin' }).expect(400); // 成环
    await post(chen, `/api/org/switch/plans/${planId}/units`, { code: 'ORG-QA', name: '质量部', parentCode: 'ORG-NOPE', unitType: 'cost_center', tree: 'admin' }).expect(400);
    await post(chen, `/api/org/switch/plans/${planId}/units`, { code: 'ORG-QA', name: '质量部', parentCode: 'ORG-SCM', unitType: 'cost_center', tree: 'admin' }).expect(201);
    await request(server()).delete(`/api/org/switch/plans/${planId}/units/ORG-OPC`).set(chen).expect(400); // 有人
    await request(server()).delete(`/api/org/switch/plans/${planId}/units/ORG-QA`).set(chen).expect(200);
    await put(chen, `/api/org/switch/plans/${planId}/map`, { rows: [{ empNo: 'E001', toUnit: 'ORG-NOPE' }] }).expect(400);
    await put(chen, `/api/org/switch/plans/${planId}/map`, { rows: [{ empNo: 'E001', toUnit: 'ORG-ROOT', note: '总监挂公司，覆盖全部产品线' }] }).expect(200);
    const im = await get(chen, `/api/org/switch/plans/${planId}/impact`);
    assert.equal(im.summary.scopeLost, 0);
    assert.equal(im.summary.approvalGaps, 0);
  });

  it('组织切换：提交冻结预演 → 审批（编制人不能批）→ 到期自动生效，任职截断并新建', async () => {
    await post(chen, `/api/org/switch/plans/${planId}/submit`, {}).expect(400); // 缺原因
    await post(chen, `/api/org/switch/plans/${planId}/submit`, { reason: '年后改职能制，产品线做 P&L' }).expect(201);
    await put(chen, `/api/org/switch/plans/${planId}/map`, { rows: [{ empNo: 'E001', toUnit: 'ORG-OPC' }] }).expect(400); // 已提交不能改
    assert.equal((await get(chen, `/api/org/switch/plans/${planId}/impact`)).frozen, true);
    assert.ok((await kinds(zhou)).includes('org_switch_approve'));
    assert.ok(!(await kinds(chen)).includes('org_switch_approve'));
    await post(chen, `/api/org/switch/plans/${planId}/decide`, { approve: true }).expect(403);
    await post(zhou, `/api/org/switch/plans/${planId}/decide`, { approve: false }).expect(400); // 驳回要原因
    await post(zhou, `/api/org/switch/plans/${planId}/decide`, { approve: true, note: '同意' }).expect(201);
    const svc = app.get(OrgSwitchService);
    assert.deepEqual(await svc.applyDue('2027-03-31'), []);
    assert.deepEqual(await svc.applyDue('2027-04-01'), [planId]);
    const vs = (await pool.query(`SELECT code, status, effective_from::text AS f, effective_to::text AS t FROM platform_org.org_versions ORDER BY code`)).rows;
    assert.deepEqual(vs.map((v) => [v.code, v.status]), [['ORG-V1', 'retired'], ['ORG-V2', 'active']]);
    assert.equal(vs[0].t, '2027-03-31');
    const as = (await pool.query(
      `SELECT a.unit_code AS u, a.is_primary AS p, a.valid_from::text AS f, a.valid_to::text AS t FROM platform_org.assignments a JOIN platform_org.employees e ON e.id = a.employee_id WHERE e.emp_no = 'E102' ORDER BY a.valid_from, a.is_primary DESC`,
    )).rows;
    assert.deepEqual(as.map((a) => [a.u, a.p, a.t]), [['ORG-OPS-BU1', true, '2027-03-31'], ['ORG-OPC', true, null], ['ORG-OPS-BU1', false, null]]);
    assert.equal((await get(chen, `/api/org/switch/plans/${planId}`)).status, 'applied');
  });
});
