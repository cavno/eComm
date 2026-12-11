import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { DEMO_LAUNCHES, importDemoFacts, importStage2bDemo, importStage2cDemo, importStage2Demo, seedDemo } from '../src/seed/demo-seed';
import {
  DEFAULT_LIFECYCLE_RULES,
  deriveParams,
  g2Verdict,
  g3Verdict,
  gearOf,
  LifecycleRules,
  validateLaunchParams,
  validateLifecycleRules,
  WeekRow,
} from '../src/l2/lifecycle/lifecycle.logic';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE2 = join(REPO, 'app/seed/demo');

interface GearRow { parentAsin: string; role: string; gear: string; suggestedRole: string; alarms: { share: { lv: string }; illusion: { lv: string; ev: string } }; evidence: { streak: number } }
interface Gate { gate: string; due: boolean; signable: boolean; cleared: boolean; system: { status: string; verdict: string; suggestRole: string | null; notes: string[] }; history: { outcome: string }[] }
interface Launch { id: number; parentAsin: string; status: string; week: number; nextGate: { gate: string; status: string; signable: boolean } | null; books: { key: string; pct: number; level: string }[] }

describe('阶段 2：老品档位 → 组合评审、新品阶段门 G0–G3 与三本账', () => {
  let app: INestApplication;
  let pool: Pool;
  type H = { Authorization: string };
  let admin: H, zhou: H, chen: H, lv: H, zhang: H;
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
  const launchOf = async (h: H, asin: string) => ((await get(h, '/api/lifecycle/launches')).launches as Launch[]).find((l) => l.parentAsin === asin && l.status === 'active')!;

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await importStage2Demo(pool, STAGE2, () => undefined);
    await importStage2bDemo(pool, STAGE2, () => undefined);
    await importStage2cDemo(pool, STAGE2, () => undefined);
    await importStage2cDemo(pool, STAGE2, () => undefined); // 幂等
    admin = await login('admin', 'pw-test');
    zhou = await account('E001', 'zhou');
    chen = await account('E201', 'chen');
    lv = await account('E101', 'lv');
    zhang = await account('E102', 'zhang');
  });

  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('规则与判定逻辑：配置校验、档位判定树优先级、G2 四象限、G3 拐点', () => {
    assert.deepEqual(validateLifecycleRules(DEFAULT_LIFECYCLE_RULES), []);
    const bad = structuredClone(DEFAULT_LIFECYCLE_RULES) as LifecycleRules;
    bad.gear.defense_slope = 0.1;
    bad.launch.g2_min_clicks = 50;
    bad.launch.graduate_role = '发射';
    bad.gear_role['防御战'] = '冲锋';
    const e = validateLifecycleRules(bad).join('\n');
    for (const re of [/defense_slope 应为负数/, /g2_min_clicks 不应少于 100/, /graduate_role 应为发射以外/, /gear_role.防御战/]) assert.match(e, re);

    const r = DEFAULT_LIFECYCLE_RULES.gear;
    const ev = { exitFlag: false, mktG: 0.02, mktMode: 'yoy', nbG: 0.01, nbMode: 'yoy', shareSlope: 0, streak: 0 };
    assert.equal(gearOf(ev, r).gear, '现金牛');
    assert.equal(gearOf({ ...ev, exitFlag: true }, r).gear, '退役收割');
    assert.equal(gearOf({ ...ev, mktG: -0.2 }, r).gear, '退役收割');
    assert.equal(gearOf({ ...ev, mktG: -0.2, shareSlope: 0.05 }, r).gear, '现金牛'); // 收缩但份额在进攻：不退役
    assert.equal(gearOf({ ...ev, streak: 3 }, r).gear, '防御战');
    assert.equal(gearOf({ ...ev, mktG: 0.2, streak: 3 }, r).gear, '防御战'); // 防御优先于再加速
    assert.equal(gearOf({ ...ev, mktG: 0.2, nbG: 0.3 }, r).gear, '再加速');

    assert.match(validateLaunchParams({ price: 100, cm: 120 }).join('\n'), /cm 应小于售价/);
    assert.deepEqual(validateLaunchParams(DEMO_LAUNCHES[0].params), []);
    const P = DEMO_LAUNCHES[1].params;
    const L = DEFAULT_LIFECYCLE_RULES.launch;
    const D = deriveParams(P, L);
    assert.ok(Math.abs(D.beCVR! - 8.3 / 49) < 1e-9);
    const wk = (w: number, o: Partial<WeekRow> = {}): WeekRow => ({ wk: w, adSpend: 1000, adClicks: 50, adOrders: 5, adSales: 2500, totalSales: 3000, units: 20, sessions: 200, reviews: w * 2, impSh: 1, clkSh: 1, purSh: 0.8, ...o });
    const weeks = Array.from({ length: 8 }, (_, i) => wk(i + 1));
    assert.equal(g2Verdict(weeks.slice(0, 5), P, D, L).status, 'pending');
    assert.equal(g2Verdict(weeks.map((w) => ({ ...w, adClicks: 20 })), P, D, L).status, 'insufficient'); // 160 点击 < 300
    assert.equal(g2Verdict(weeks, P, D, L).status, 'exit'); // CVR 10% < 14.4%、R2 0.8、手术已做
    assert.equal(g2Verdict(weeks, { ...P, surgery: false }, D, L).status, 'surgery');
    assert.equal(g2Verdict(weeks.map((w) => ({ ...w, purSh: 1.2 })), P, D, L).status, 'review');
    assert.equal(g2Verdict(weeks.map((w) => ({ ...w, adOrders: 10, purSh: 1.2 })), P, D, L).status, 'full');
    const late = Array.from({ length: 5 }, (_, i) => wk(i + 9, { adSales: 2500 - i * 300 }));
    assert.equal(g3Verdict(late, L).status, 'graduate');
    assert.equal(g3Verdict(late.map((w) => ({ ...w, adSales: 2500 })), L).status, 'alert');
    assert.equal(g3Verdict(late.slice(0, 3), L).status, 'pending');
  });

  it('老品档位：Demo 市场数据给出 现金牛 / 防御战 / 再加速 与利润幻觉红灯；按数据范围过滤', async () => {
    const d = await get(zhou, '/api/lifecycle/gears');
    assert.equal(d.period, '2026-11');
    assert.equal(d.rules.schemeCode, 'LIFECYCLE-RULES');
    const by = Object.fromEntries((d.rows as GearRow[]).map((r) => [r.parentAsin, r]));
    assert.equal(by.B0TOYT0100.gear, '现金牛');
    assert.equal(by.B0LGTL0100.gear, '防御战');
    assert.equal(by.B0LGTL0100.suggestedRole, '防御');
    assert.equal(by.B0LGTL0100.alarms.share.lv, 'r');
    assert.ok(by.B0LGTL0100.evidence.streak >= 3);
    assert.equal(by.B0TOYT0200.gear, '再加速');
    assert.equal(by.B0TOYT0200.suggestedRole, '增长');
    assert.equal(by.B0LGTL0200.alarms.illusion.lv, 'r');
    assert.match(by.B0LGTL0200.alarms.illusion.ev, /获客在枯竭/);
    assert.deepEqual(d.missing.map((m: { parentAsin: string }) => m.parentAsin).sort(), ['B0LGTL0300', 'B0TOYT0300']);
    const c = await get(chen, '/api/lifecycle/gears');
    assert.deepEqual(c.rows.map((r: GearRow) => r.parentAsin).sort(), ['B0LGTL0100', 'B0LGTL0200']);
    const old = await get(zhou, '/api/lifecycle/gears?period=2026-08');
    assert.equal(old.period, '2026-08');
  });

  it('新品发射：周报广告列来自广告日报，三本账与阶段门判决（磁性画板 G3 毕业、星空投影灯 G2 退出）', async () => {
    const list = (await get(zhou, '/api/lifecycle/launches')).launches as Launch[];
    assert.equal(list.length, 2);
    const t = list.find((l) => l.parentAsin === 'B0TOYT0300')!;
    const l = list.find((x) => x.parentAsin === 'B0LGTL0300')!;
    assert.equal(t.week, 13);
    assert.deepEqual(t.nextGate, { gate: 'G3', due: true, signable: true, verdict: 'G3 毕业', status: 'graduate', dueSince: '2026-11-23' });
    assert.equal(l.nextGate!.gate, 'G2');
    assert.equal(l.nextGate!.status, 'exit');
    assert.equal(l.books.find((b) => b.key === 'info')!.level, 'y');
    assert.deepEqual(((await get(chen, '/api/lifecycle/launches')).launches as Launch[]).map((x) => x.parentAsin), ['B0LGTL0300']);
    await request(server()).get(`/api/lifecycle/launches/${t.id}`).set(chen).expect(403);

    const d = await get(zhou, `/api/lifecycle/launches/${l.id}`);
    assert.equal(d.weeks.length, 13);
    assert.deepEqual(d.missingWeeks, []);
    const ads = await pool.query<{ s: number }>(
      `SELECT sum(spend)::float8 AS s FROM l2_ads.ad_daily WHERE active AND msku LIKE 'L03%' AND day BETWEEN '2026-09-01' AND '2026-09-07'`,
    );
    assert.ok(Math.abs(d.weeks[0].adSpend - ads.rows[0].s) < 0.01);
    const g = d.gates as Gate[];
    assert.deepEqual(g.map((x) => x.cleared), [true, true, false, false]);
    assert.match(g[2].system.notes.join('\n'), /收缩 CVR .*对生死线/);
    assert.match(g[2].system.notes.join('\n'), /R2 = 购买份额 ÷ 点击份额 = 0\.\d+/);
    assert.equal(g[2].system.suggestRole, '退出');
    assert.equal(g[3].signable, false);
    assert.ok(Math.abs(d.derived.g2CVR - (8.3 / 49) * 0.85) < 1e-9);
  });

  it('组合评审：建议角色优先取新品阶段门与老品档位，依据可追溯；角色不一致进入偏差', async () => {
    const p = await get(zhou, '/api/strategy/portfolio?period=2026-11');
    const by = Object.fromEntries(p.rows.map((r: { parentAsin: string }) => [r.parentAsin, r]));
    assert.deepEqual([by.B0TOYT0300.suggested.role, by.B0TOYT0300.suggested.source], ['现金牛', 'launch']);
    assert.match(by.B0TOYT0300.suggested.rule, /G3 毕业（待签字）/);
    assert.deepEqual([by.B0LGTL0300.suggested.role, by.B0LGTL0300.suggested.source], ['退出', 'launch']);
    assert.deepEqual([by.B0LGTL0100.suggested.role, by.B0LGTL0100.suggested.source], ['防御', 'gear']);
    assert.match(by.B0LGTL0200.suggested.rule, /利润幻觉红灯/);
  });

  it('待办：到期可判决的阶段门派给数据范围内的经理；运营专员没有', async () => {
    const mine = async (h: H) => ((await get(h, '/api/todos')).items as { kind: string; title: string }[]).filter((x) => x.kind === 'launch_gate').map((x) => x.title);
    assert.deepEqual(await mine(chen), ['星空投影灯 G2 待签字']);
    assert.deepEqual(await mine(lv), ['磁性画板 G3 待签字']);
    assert.equal((await mine(zhou)).length, 2);
    assert.deepEqual(await mine(zhang), []);
  });

  it('签字：改判必须写理由；采纳 G2 退出 → 项目转已退出，建议角色“退出（已签字）”，留审计', async () => {
    const l = await launchOf(zhou, 'B0LGTL0300');
    await post(zhang, `/api/lifecycle/launches/${l.id}/gates/G2`, { decision: 'accept' }).expect(403);
    await post(lv, `/api/lifecycle/launches/${l.id}/gates/G2`, { decision: 'accept' }).expect(403); // 不在数据范围
    await post(chen, `/api/lifecycle/launches/${l.id}/gates/G3`, { decision: 'accept' }).expect(400); // G2 未放行
    const r1 = await post(chen, `/api/lifecycle/launches/${l.id}/gates/G2`, { decision: 'override', outcome: 'surgery' }).expect(400);
    assert.match(r1.body.message, /改判需要写明理由/);
    await post(chen, `/api/lifecycle/launches/${l.id}/gates/G2`, { decision: 'override', outcome: 'exit', note: '同系统' }).expect(400);
    const d = (await post(chen, `/api/lifecycle/launches/${l.id}/gates/G2`, { decision: 'accept', note: '按预案清货' }).expect(201)).body;
    assert.equal(d.status, 'exited');
    assert.equal(d.gates[2].history[0].outcome, 'exit');
    await post(chen, `/api/lifecycle/launches/${l.id}/gates/G2`, { decision: 'accept' }).expect(400); // 项目已结束
    const p = await get(zhou, '/api/strategy/portfolio?period=2026-11');
    const row = p.rows.find((r: { parentAsin: string }) => r.parentAsin === 'B0LGTL0300');
    assert.equal(row.suggested.role, '退出');
    assert.match(row.suggested.rule, /G2 已签字退出/);
    const audit = await get(admin, '/api/platform/audit?action=lifecycle.gate_signed');
    assert.ok((audit.items ?? audit).some((a: { action: string }) => a.action === 'lifecycle.gate_signed'));

    // 磁性画板改判 G3 为依赖型警报，之后可复审再签毕业
    const t = await launchOf(zhou, 'B0TOYT0300');
    const t1 = (await post(lv, `/api/lifecycle/launches/${t.id}/gates/G3`, { decision: 'override', outcome: 'alert', note: '黑五流量虚高，再看两周' }).expect(201)).body;
    assert.equal(t1.status, 'active');
    assert.equal(t1.gates[3].signable, true);
    const t2 = (await post(lv, `/api/lifecycle/launches/${t.id}/gates/G3`, { decision: 'accept' }).expect(201)).body;
    assert.equal(t2.status, 'graduated');
    assert.deepEqual(t2.gates[3].history.map((h: { outcome: string }) => h.outcome), ['alert', 'graduate']);
  });

  it('新建发射项目：参数校验、G0 清单齐备才能放行、创建人不能签 G1–G3、G2 前可改参数（需原因）', async () => {
    const bad = await post(chen, '/api/lifecycle/launches', { parentAsin: 'B0LGTL0300', startDate: '2026-11-20', params: { price: 100 } }).expect(400);
    assert.match(bad.body.message, /判决书参数不完整/);
    await post(chen, '/api/lifecycle/launches', { parentAsin: 'B0TOYT0300', startDate: '2026-11-20', params: DEMO_LAUNCHES[1].params }).expect(403);
    const z = await post(zhang, '/api/lifecycle/launches', { parentAsin: 'B0TOYT0300', startDate: '2026-11-20', params: DEMO_LAUNCHES[0].params });
    assert.equal(z.status, 201, JSON.stringify(z.body)); // 运营专员可建（本人负责的父 ASIN）
    const d = (await post(chen, '/api/lifecycle/launches', { parentAsin: 'B0LGTL0300', startDate: '2026-11-20', params: DEMO_LAUNCHES[1].params }).expect(201)).body;
    assert.equal(d.week, 1);
    assert.equal(d.gates[0].system.status, 'fix');
    await post(chen, `/api/lifecycle/launches/${d.id}/gates/G0`, { decision: 'accept' }).expect(400);
    await put(chen, `/api/lifecycle/launches/${d.id}/checks`, { checks: [true, true] }).expect(400);
    const c = (await put(chen, `/api/lifecycle/launches/${d.id}/checks`, { checks: Array(10).fill(true) }).expect(200)).body;
    assert.equal(c.gates[0].signable, true);
    await post(chen, `/api/lifecycle/launches/${d.id}/gates/G0`, { decision: 'accept' }).expect(201);
    await put(chen, `/api/lifecycle/launches/${d.id}/checks`, { checks: Array(10).fill(false) }).expect(400); // G0 签字后冻结
    const g1 = await post(chen, `/api/lifecycle/launches/${d.id}/gates/G1`, { decision: 'accept', discipline: { a: true, b: true } }).expect(403);
    assert.match(g1.body.message, /创建人/);
    await post(zhou, `/api/lifecycle/launches/${d.id}/gates/G1`, { decision: 'accept' }).expect(400); // 纪律未确认
    const g1z = await post(zhou, `/api/lifecycle/launches/${d.id}/gates/G1`, { decision: 'accept', discipline: { a: true, b: true } }).expect(400);
    assert.match(g1z.body.message, /第 2 周审理/);
    await put(chen, `/api/lifecycle/launches/${d.id}`, { params: { ...DEMO_LAUNCHES[1].params, cm: 55 } }).expect(400);
    const u = (await put(chen, `/api/lifecycle/launches/${d.id}`, { params: { ...DEMO_LAUNCHES[1].params, cm: 55 }, reason: '供应商降价' }).expect(200)).body;
    assert.equal(u.params.cm, 55);
    await put(chen, `/api/lifecycle/launches/${d.id}`, { startDate: '2026-11-21' }).expect(400); // 已有签字
    await post(chen, `/api/lifecycle/launches/${d.id}/close`, {}).expect(400);
    assert.equal((await post(chen, `/api/lifecycle/launches/${d.id}/close`, { reason: '测试关闭' }).expect(201)).body.status, 'closed');
  });

  it('导入器与配置：两类导入器已登记、生命周期规则为配置类型、假设参数表登记 G1 / G3', async () => {
    const imps = await get(admin, '/api/ingest/importers');
    for (const c of ['market_monthly', 'launch_weekly']) assert.ok(JSON.stringify(imps).includes(c));
    const types = await get(admin, '/api/config/types');
    assert.ok(JSON.stringify(types).includes('lifecycle_rules'));
    const hyp = await get(zhou, '/api/rules/hypotheses');
    const codes = (hyp.items ?? hyp).map((h: { code: string }) => h.code);
    for (const c of ['HYP-LAUNCH-G1', 'HYP-LAUNCH-G3', 'HYP-GEAR-GROWTH']) assert.ok(codes.includes(c), c);
    const gear = (hyp.items ?? hyp).find((h: { code: string }) => h.code === 'HYP-GEAR-GROWTH');
    assert.equal(gear.current_value?.defense_streak ?? gear.currentValue?.defense_streak, 3);
  });
});
