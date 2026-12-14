import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { importDemoFacts, importStage2eDemo, seedDemo } from '../src/seed/demo-seed';
import { attributionImporter, edmSendsImporter, memberMonthlyImporter } from '../src/l2/marketing/marketing.importer';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE2 = join(REPO, 'app/seed/demo');

interface Row { id: number; code: string; status: string; phase: string; attr: { orders: number; sales: number }; roas: number | null; cpa: number | null; costBasis: string }

describe('阶段 2：站外营销（D13）——营销活动审批与结案、归因、按人指标进入考核', () => {
  let app: INestApplication;
  let pool: Pool;
  type H = { Authorization: string };
  let admin: H, zhou: H, chen: H, lvmg: H, yang: H, zhu: H, zhang: H;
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
  const todos = async (h: H, kind: string) => ((await get(h, '/api/todos')).items as { kind: string; title: string }[]).filter((x) => x.kind === kind).map((x) => x.title);
  const rows = async (h: H) => (await get(h, '/api/marketing/campaigns')).rows as Row[];
  const byCode = async (code: string) => (await rows(admin)).find((r) => r.code === code)!;

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await importStage2eDemo(pool, STAGE2, () => undefined);
    admin = await login('admin', 'pw-test');
    zhou = await account('E001', 'zhou');
    chen = await account('E201', 'chen');
    lvmg = await account('E101', 'lvmg');
    yang = await account('E403', 'yang');
    zhu = await account('E404', 'zhu');
    zhang = await account('E102', 'zhang');
  });

  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('导入器：归因方式 / 标识大写、打开数 > 送达数告警、会员类型识别', () => {
    const a = attributionImporter.parse([
      ['日期', '归因方式', '标识', '发布商', '父ASIN', '点击量', '详情页浏览', '加购数', '订单数', '销量', '销售额'],
      ['2026-11-02', '优惠码', 'bf20', '', 'B0TOYT0200', '', '', '', '3', '3', '280'],
      ['2026-11-02', '短信', 'x', '', '', '1', '1', '0', '0', '0', '0'],
    ], { label: '' });
    assert.equal(a.rows.length, 1);
    assert.deepEqual(a.rows[0].values.slice(0, 3), ['2026-11-02', 'code', 'BF20']);
    assert.ok(a.issues.warnings.some((w) => w.includes('归因方式')));
    const e = edmSendsImporter.parse([
      ['发送日期', '邮件名称', '活动编码', '负责人工号', '发送数', '送达数', '打开数', '点击数', '退订数'],
      ['2026-11-02', '周报', '', 'e403', '100', '98', '120', '10', '1'],
    ], { label: '' });
    assert.equal(e.rows[0].values[3], 'E403');
    assert.ok(e.issues.warnings.some((w) => w.includes('唯一打开')));
    const m = memberMonthlyImporter.parse([
      ['月份', '平台', '类型', '负责人工号', '期末会员数', '新增会员', '流失会员', '活跃会员'],
      ['2026-11', 'Facebook 群组', '社群', 'E404', '100', '10', '2', '30'],
      ['2026-11', '短信', '短信', 'E404', '1', '1', '0', '1'],
    ], { label: '' });
    assert.equal(m.rows.length, 1);
    assert.equal(m.rows[0].values[2], 'community');
  });

  it('Demo：活动按标识 × 日期窗口归因，ROAS / 获客成本按实际成本（未结案按预算）；未登记的标识进归因核对', async () => {
    const prime = await byCode('MKT-2610-EDM-PRIME');
    assert.equal(prime.status, 'closed');
    assert.ok(prime.attr.orders > 0 && prime.costBasis === '实际成本');
    assert.ok(Math.abs(prime.cpa! - 2600 / prime.attr.orders) < 1e-3);
    const bf = await byCode('MKT-2611-EDM-BF');
    assert.equal(bf.phase, '待结案');
    assert.equal(bf.costBasis, '预算');
    // 归因汇总与明细一致：活动期 + 14 天内、标识 ∈ 标签 ∪ 优惠码
    const [{ s }] = (await pool.query<{ s: number }>(
      `SELECT sum(sales)::float8 AS s FROM l2_marketing.attribution WHERE active AND ident IN ('EDM-PD-OCT', 'PDKIDS15') AND day BETWEEN '2026-10-06' AND '2026-10-23'`,
    )).rows;
    assert.ok(Math.abs(prime.attr.sales - Math.round(s * 100) / 100) < 0.01);
    const ov = await get(yang, '/api/marketing/overview?period=2026-11');
    assert.deepEqual(ov.unlinked.map((u: { ident: string }) => u.ident), ['TT-SPARK-01']);
    assert.deepEqual(await todos(yang, 'mkt_untracked'), ['2026-11 有 1 个归因标识未关联营销活动']);
    assert.deepEqual(await todos(zhang, 'mkt_untracked'), []); // 没有营销管理权限
  });

  it('创建：必须登记归因标识；同一标识在重叠窗口内不能属于两个活动；只能建本人负责的', async () => {
    const base = { name: '测试', channel: 'social', startDate: '2027-01-10', endDate: '2027-01-20', parentAsins: ['B0TOYT0300'], budget: 2000 };
    assert.match((await post(yang, '/api/marketing/campaigns', base).expect(400)).body.message, /归因标识/);
    assert.match((await post(yang, '/api/marketing/campaigns', { ...base, startDate: '2026-12-20', tags: ['edm-xmas-26'] }).expect(400)).body.message, /MKT-2612-EDM-XMAS/);
    await post(yang, '/api/marketing/campaigns', { ...base, tags: 'X1', ownerEmpNo: 'E404' }).expect(403);
    await post(zhang, '/api/marketing/campaigns', { ...base, tags: 'X1' }).expect(403); // 没有营销管理权限
    await post(yang, '/api/marketing/campaigns', { ...base, tags: 'X1', parentAsins: ['B0NOPE'] }).expect(400);
    const c = (await post(yang, '/api/marketing/campaigns', { ...base, tags: 'tt-spark-02, TT-SPARK-03' }).expect(201)).body;
    assert.deepEqual(c.tags, ['TT-SPARK-02', 'TT-SPARK-03']);
    assert.equal(c.ownerEmpNo, 'E403');
    assert.deepEqual(c.can, { edit: true, submit: true, decide: false, decideBlock: null, close: false });
    await request(server()).put(`/api/marketing/campaigns/${c.id}`).set(zhu).send({ budget: 1 }).expect(403);
    const u = (await request(server()).put(`/api/marketing/campaigns/${c.id}`).set(yang).send({ budget: 2500 }).expect(200)).body;
    assert.equal(u.budget, 2500);
  });

  it('审批：本人不能审；数据范围不覆盖父 ASIN 的经理不能审；驳回必填原因；全店活动需全量范围', async () => {
    const id = (await byCode('MKT-2612-EDM-XMAS')).id;
    // 待办：E101（玩具事业部经理）与 E001（总监）能审；E201（灯具事业部）不能
    assert.deepEqual(await todos(lvmg, 'mkt_campaign_approve'), ['营销活动「圣诞礼物指南 EDM」待审批']);
    assert.deepEqual(await todos(zhou, 'mkt_campaign_approve'), ['营销活动「圣诞礼物指南 EDM」待审批']);
    assert.deepEqual(await todos(chen, 'mkt_campaign_approve'), []);
    assert.match((await post(chen, `/api/marketing/campaigns/${id}/decide`, { approve: true }).expect(403)).body.message, /数据范围/);
    await post(yang, `/api/marketing/campaigns/${id}/decide`, { approve: true }).expect(403); // 无审批权限
    assert.match((await post(lvmg, `/api/marketing/campaigns/${id}/decide`, { approve: false }).expect(400)).body.message, /原因/);
    const r = (await post(lvmg, `/api/marketing/campaigns/${id}/decide`, { approve: false, note: '最后发货日写错了' }).expect(201)).body;
    assert.equal(r.status, 'rejected');
    // 驳回后可改再提交；E101 不能审全店活动（范围只到玩具事业部），总监可以
    await request(server()).put(`/api/marketing/campaigns/${id}`).set(yang).send({ parentAsins: [] }).expect(200);
    await post(yang, `/api/marketing/campaigns/${id}/submit`).expect(201);
    assert.match((await post(lvmg, `/api/marketing/campaigns/${id}/decide`, { approve: true }).expect(403)).body.message, /全店/);
    const ok = (await post(zhou, `/api/marketing/campaigns/${id}/decide`, { approve: true, note: '同意' }).expect(201)).body;
    assert.equal(ok.status, 'approved');
    // 阶段随当天日期变化（活动 2026-12-15 ~ 12-22，业务时区）
    const [{ d }] = (await pool.query<{ d: string }>(`SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS d`)).rows;
    assert.equal(ok.phase, d < '2026-12-15' ? '待开始' : d <= '2026-12-22' ? '进行中' : '待结案');
    await post(zhou, `/api/marketing/campaigns/${id}/decide`, { approve: true }).expect(400);
    const audit = await get(admin, '/api/platform/audit?action=marketing.campaign.approve');
    assert.ok(audit.some((a: { objectId: string }) => a.objectId === 'MKT-2612-EDM-XMAS'));
  });

  it('结案：负责人填写实际成本与复盘；未结案的活动不计入获客成本', async () => {
    const id = (await byCode('MKT-2611-EDM-BF')).id;
    assert.deepEqual(await todos(yang, 'mkt_campaign_close'), ['营销活动「黑五网一 EDM 系列」已结束，填写实际成本与复盘']);
    assert.deepEqual(await todos(zhu, 'mkt_campaign_close'), ['营销活动「站外 Deal：黑五玩具」已结束，填写实际成本与复盘']);
    const before = (await get(admin, '/api/marketing/overview?period=2026-11')).people.find((p: { empNo: string }) => p.empNo === 'E403');
    assert.equal(before.closed, null);
    await post(zhu, `/api/marketing/campaigns/${id}/close`, { actualCost: 4800, reviewNote: 'x' }).expect(403);
    await post(yang, `/api/marketing/campaigns/${id}/close`, { actualCost: 4800 }).expect(400);
    await post(yang, `/api/marketing/campaigns/${id}/close`, { actualCost: -1, reviewNote: 'x' }).expect(400);
    const c = (await post(yang, `/api/marketing/campaigns/${id}/close`, { actualCost: 4800, reviewNote: 'VIP 码转化好；第 4 封后退订明显上升' }).expect(201)).body;
    assert.equal(c.status, 'closed');
    assert.equal(c.costBasis, '实际成本');
    assert.ok(c.edm && c.edm.sends.length === 5);
    assert.deepEqual(await todos(yang, 'mkt_campaign_close'), []);
    // 黑五活动 12-01 结束，不在 11 月结束 → 11 月仍无已结案获客成本
    const after = (await get(admin, '/api/marketing/overview?period=2026-11')).people.find((p: { empNo: string }) => p.empNo === 'E403');
    assert.equal(after.closed, null);
  });

  it('按人指标：先聚合后相除，进入 EDM / 社区岗位考核（专项指标“营销”）', async () => {
    const ov = await get(admin, '/api/marketing/overview?period=2026-11');
    const y = ov.people.find((p: { empNo: string }) => p.empNo === 'E403');
    const { rows: [e] } = await pool.query<{ o: number; d: number; u: number }>(
      `SELECT sum(opens)::float8 AS o, sum(delivered)::float8 AS d, sum(unsubs)::float8 AS u FROM l2_marketing.edm_sends WHERE active AND period = '2026-11' AND owner_emp_no = 'E403'`,
    );
    assert.ok(Math.abs(y.edm.openRate - Math.round((e.o / e.d) * 1e4) / 1e4) < 1e-9);
    assert.ok(y.edm.unsubRate > 0.004, '黑五高频发送推高退订率');
    assert.ok(y.edmSales > 0 && y.campaignSales === 0);
    const z = ov.people.find((p: { empNo: string }) => p.empNo === 'E404');
    assert.ok(z.campaignSales > 0 && z.closed.campaigns === 1); // 红人合作 11-15 结束并已结案
    assert.ok(Math.abs(z.closed.cpa - 11500 / z.closed.orders) < 1e-3);

    const gen = (await post(admin, '/api/performance/periods/2026-11/generate').expect(201)).body;
    assert.ok(gen.created >= 2);
    const list = (await get(admin, '/api/performance/appraisals?period=2026-11')) as { id: number; empNo: string; schemeCode: string }[];
    const a6 = list.find((x) => x.empNo === 'E403')!;
    assert.equal(a6.schemeCode, 'KPI-POS-06');
    const d6 = (await get(admin, `/api/performance/appraisals/${a6.id}`)).items as { code: string; actual: number | null; auto: boolean }[];
    assert.equal(d6.find((x) => x.code === 'open_rate')!.actual, y.edm.openRate);
    assert.equal(d6.find((x) => x.code === 'unsub')!.actual, y.edm.unsubRate);
    assert.equal(d6.find((x) => x.code === 'edm_sales')!.actual, y.edmSales);
    const a7 = list.find((x) => x.empNo === 'E404')!;
    const d7 = (await get(admin, `/api/performance/appraisals/${a7.id}`)).items as { code: string; actual: number | null; auto: boolean }[];
    assert.equal(d7.find((x) => x.code === 'net_members')!.actual, z.members.net);
    assert.equal(d7.find((x) => x.code === 'cpa')!.actual, z.closed.cpa);
  });
});
