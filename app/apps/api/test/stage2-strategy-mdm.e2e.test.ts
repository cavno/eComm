import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { importDemoFacts, importStage2Demo, importStage2eDemo, importStage2fDemo, seedDemo } from '../src/seed/demo-seed';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE2 = join(REPO, 'app/seed/demo');

interface Kpi { code: string; status: string; actual: number | null; target: number | null; theme: number | null; perspective: string }
interface Issue { key: string; parentAsin?: string; fix?: { objectType: string; objectKey: string; field: string; suggested?: string }; pendingRequest: number | null }
interface Check { code: string; severity: string; issues: Issue[] }

describe('阶段 2：战略地图（BSC 四层面）与产品主数据治理（质量检查 + 变更审批）', () => {
  let app: INestApplication;
  let pool: Pool;
  type H = { Authorization: string };
  let admin: H, zhou: H, chen: H, lvmg: H, zhang: H, feng: H;
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  const account = async (empNo: string, username: string) => {
    await request(server()).post(`/api/org/employees/${empNo}/account`).set(admin).send({ username, password: `${username}-pw-123` }).expect(201);
    return login(username, `${username}-pw-123`);
  };
  const post = (h: H, path: string, body: unknown = {}) => request(server()).post(path).set(h).send(body as object);
  const get = async (h: H, path: string) => (await request(server()).get(path).set(h).expect(200)).body;
  const kinds = async (h: H) => ((await get(h, '/api/todos')).items as { kind: string }[]).map((x) => x.kind);
  const checks = async (h: H) => (await get(h, '/api/mdm/governance/quality')).checks as Check[];
  const check = async (h: H, code: string) => (await checks(h)).find((c) => c.code === code)!;

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await importStage2Demo(pool, STAGE2, () => undefined);
    await importStage2eDemo(pool, STAGE2, () => undefined);
    await importStage2fDemo(pool, () => undefined);
    admin = await login('admin', 'pw-test');
    zhou = await account('E001', 'zhou');
    chen = await account('E201', 'chen');
    lvmg = await account('E101', 'lvmg');
    zhang = await account('E102', 'zhang');
    feng = await account('E501', 'feng');
  });

  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('战略地图：四层面取数、记分卡目标与主题、因果链、假设检验', async () => {
    await request(server()).get('/api/strategy/map').set(zhang).expect(403);
    const m = await get(zhou, '/api/strategy/map?period=2026-11');
    assert.equal(m.unit.code, 'ORG-OPS');
    assert.deepEqual(m.perspectives.map((p: { code: string }) => p.code), ['financial', 'customer', 'process', 'learning']);
    const k = new Map<string, Kpi>(m.perspectives.flatMap((p: { kpis: Kpi[] }) => p.kpis).map((x: Kpi) => [x.code, x]));
    assert.equal(k.size, 18);
    // 财务：与指标中心看板一致（11 月运营部销售额达成 110.85%，滚动 3 月 ROI 2.09）
    assert.equal(k.get('F_SALES_ACH')!.actual, 1.1085);
    assert.equal(k.get('F_SALES_ACH')!.status, 'ok');
    assert.equal(k.get('F_SALES_ACH')!.theme, 0);
    assert.equal(Math.round(k.get('F_ROI_R3')!.actual! * 100) / 100, 2.09);
    // 广告占比目标取自财务边界（≤ 12%）
    assert.equal(k.get('F_AD_RATIO')!.target, 0.12);
    assert.equal(k.get('F_INVENTORY')!.status, 'na');
    // 站外营销：会员净增、归因销售额有数据
    assert.ok((k.get('C_MEMBERS')!.actual ?? 0) > 0);
    assert.ok((k.get('C_MKT_SALES')!.actual ?? 0) > 0);
    // 学习与成长：职责覆盖率 67%（低于 70% 目标，差距在 10% 内 → 接近）
    assert.equal(k.get('L_COVERAGE')!.status, 'warn');
    // 因果链：两端都在目录里
    assert.ok(m.links.length > 0 && m.links.every((l: { from: string; to: string }) => k.has(l.from) && k.has(l.to)));
    assert.ok(m.links.some((l: { from: string; to: string }) => l.to === 'F_SALES_ACH'));
    assert.equal(m.themes.length, 3);
    assert.ok(m.themes[2].kpis.some((x: { code: string }) => x.code === 'P_OOS'));
    assert.equal(m.hypotheses.length, 2);
  });

  it('战略意图校验：记分卡指标代码、目标、主题序号', async () => {
    const [s] = (await request(server()).get('/api/config/schemes?type=strategy_intent').set(admin).expect(200)).body;
    const { versionId } = (await post(admin, `/api/config/versions/${s.activeVersion.id}/copy`, { effectiveFrom: '2027-01-01' }).expect(201)).body;
    const d = await get(admin, `/api/config/versions/${versionId}`);
    const params = JSON.parse(JSON.stringify(d.params));
    params.scorecard = { ...params.scorecard, X_UNKNOWN: { theme: 0 }, F_ROI_R3: { target: 'abc' }, P_ACOS: { theme: 9 } };
    await request(server()).put(`/api/config/versions/${versionId}`).set(admin).send({ params, reason: '测试' }).expect(200);
    const v = (await post(admin, `/api/config/versions/${versionId}/validate`).expect(201)).body;
    assert.equal(v.ok, false);
    for (const re of [/未知的战略地图指标 X_UNKNOWN/, /F_ROI_R3\.target 应为数值/, /P_ACOS\.theme 应为年度主题的序号/]) {
      assert.ok(v.errors.some((e: string) => re.test(e)), `${re} ${JSON.stringify(v.errors)}`);
    }
  });

  it('质量检查：平台检查 + 销售 / 广告模块登记的检查；Demo 两条未挂父体、两个未映射 SPU', async () => {
    const all = await checks(feng);
    const codes = all.map((c) => c.code);
    for (const c of ['listing_no_parent', 'sku_no_spu', 'sales_unknown_listing', 'ads_unmatched']) assert.ok(codes.includes(c), c);
    const np = all.find((c) => c.code === 'listing_no_parent')!;
    assert.equal(np.severity, 'error');
    assert.equal(np.issues.length, 2);
    const t01 = np.issues.find((i) => i.fix?.objectKey === '玩具店-US|T01-C-US')!;
    assert.equal(t01.fix!.suggested, 'B0TOYT0100');
    assert.ok(t01.pendingRequest, 'Demo 里张三已提交挂父体申请');
    const l03 = np.issues.find((i) => i.fix?.objectKey === '灯具店-US|L03-C-US')!;
    assert.equal(l03.fix!.suggested, 'B0LGTL0300');
    assert.equal(l03.pendingRequest, null);
    assert.equal((await check(feng, 'sku_no_spu')).issues.length, 2);
    // 计划（全部范围）收到待审批与质量待办；运营专员都没有
    assert.ok((await kinds(feng)).includes('mdm_change_approve'));
    assert.ok((await kinds(feng)).includes('mdm_quality'));
    assert.ok(!(await kinds(zhang)).some((x) => x.startsWith('mdm_')));
  });

  it('变更申请：字段校验、重复申请、按数据范围审批、申请人不能批自己的、驳回要原因', async () => {
    await post(zhang, '/api/mdm/governance/requests', { objectType: 'listing', objectKey: '灯具店-US|L03-C-US', changes: { parent_asin: 'B0LGTL0300' } }).expect(400); // 缺原因
    await post(zhang, '/api/mdm/governance/requests', { objectType: 'listing', objectKey: '灯具店-US|L03-C-US', changes: { parent_asin: 'B0NOPE0000' }, reason: 'x' }).expect(400);
    await post(zhang, '/api/mdm/governance/requests', { objectType: 'listing', objectKey: '灯具店-US|L03-C-US', changes: { colour: 'red' }, reason: 'x' }).expect(400);
    const id = (await post(zhang, '/api/mdm/governance/requests', { objectType: 'listing', objectKey: '灯具店-US|L03-C-US', changes: { parent_asin: 'B0LGTL0300' }, reason: '新变体挂到星空投影灯父体', issueCode: 'listing_no_parent' }).expect(201)).body.id as number;
    await post(zhang, '/api/mdm/governance/requests', { objectType: 'listing', objectKey: '灯具店-US|L03-C-US', changes: { parent_asin: 'B0LGTL0300' }, reason: '重复' }).expect(400);
    // 运营专员没有审批权；事业部一的经理不覆盖灯具父体；驳回必须写原因
    await post(zhang, `/api/mdm/governance/requests/${id}/decide`, { approve: true }).expect(403);
    await post(lvmg, `/api/mdm/governance/requests/${id}/decide`, { approve: true }).expect(403);
    await post(chen, `/api/mdm/governance/requests/${id}/decide`, { approve: false }).expect(400);
    await post(chen, `/api/mdm/governance/requests/${id}/decide`, { approve: true, note: '确认' }).expect(201);
    const [row] = (await pool.query(`SELECT parent_asin FROM platform_mdm.listings WHERE shop_code = '灯具店-US' AND msku = 'L03-C-US'`)).rows;
    assert.equal(row.parent_asin, 'B0LGTL0300');
    const log = await get(feng, '/api/mdm/governance/log?objectType=listing&objectKey=灯具店-US|L03-C-US');
    assert.equal(log.length, 1);
    assert.equal(log[0].newValue, 'B0LGTL0300');
    assert.match(log[0].changedBy, /张三（申请）/);
    // 已处理的申请不能再审
    await post(chen, `/api/mdm/governance/requests/${id}/decide`, { approve: true }).expect(400);
  });

  it('变更申请：旧值已变则拒绝批准；撤回只能撤自己的；新建 SKU 并映射 SPU', async () => {
    // Demo 里张三的申请：T01-C 挂到 B0TOYT0100。申请后父体被店铺同步改掉 → 旧值过期，批准被拒、只能驳回
    const [r1] = (await get(feng, '/api/mdm/governance/requests?status=pending')).filter((r: { objectKey: string }) => r.objectKey === '玩具店-US|T01-C-US');
    await pool.query(`UPDATE platform_mdm.listings SET parent_asin = 'B0TOYT0300' WHERE shop_code = '玩具店-US' AND msku = 'T01-C-US'`);
    await post(lvmg, `/api/mdm/governance/requests/${r1.id}/decide`, { approve: true }).expect(409);
    await post(lvmg, `/api/mdm/governance/requests/${r1.id}/decide`, { approve: false, note: '父体已改挂磁性画板，作废' }).expect(201);
    assert.equal((await get(feng, `/api/mdm/governance/requests?status=rejected`)).length, 1);
    // 撤回：只能撤本人的
    const own = (await post(zhang, '/api/mdm/governance/requests', { objectType: 'listing', objectKey: '玩具店-US|T01-C-US', changes: { name: '儿童液晶写字板 款式C' }, reason: '品名统一' }).expect(201)).body.id as number;
    await post(lvmg, `/api/mdm/governance/requests/${own}/cancel`).expect(403);
    await post(zhang, `/api/mdm/governance/requests/${own}/cancel`).expect(201);
    // 新建 SKU：计划提交，运营经理批准（计划不能批自己的）
    const sku = (await post(feng, '/api/mdm/governance/requests', { objectType: 'sku', objectKey: 'KKD-T01-C', action: 'create', changes: { spu_code: 'SPU-T01', name: '儿童液晶写字板（款式C）' }, reason: '新变体建档' }).expect(201)).body.id as number;
    await post(feng, `/api/mdm/governance/requests/${sku}/decide`, { approve: true }).expect(403);
    await post(lvmg, `/api/mdm/governance/requests/${sku}/decide`, { approve: true }).expect(201);
    const tree = await get(feng, '/api/mdm/governance/tree');
    const spu = tree.spus.find((s: { code: string }) => s.code === 'SPU-T01');
    assert.ok(spu.skus.some((k: { sku: string }) => k.sku === 'KKD-T01-C'));
    assert.equal((await check(feng, 'sku_no_spu')).issues.length, 1);
  });
});
