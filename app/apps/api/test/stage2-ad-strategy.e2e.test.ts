import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { importDemoFacts, importStage2bDemo, importStage2Demo, seedDemo } from '../src/seed/demo-seed';
import { AdStrategyParams, DEFAULT_AD_STRATEGY, bidMultiplier, cabinOf, targetAcos, validateAdStrategy } from '../src/l2/ads/strategy.config';
import { priceShift } from '../src/l2/ads/strategy.service';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE2 = join(REPO, 'app/seed/demo');

interface Diag { subjectKey: string; msku: string; parentAsin: string; role: string; pack: string; status: string; action: string | null; multiplier: number | null; acos: number; targetAcos: number; breakEvenAcos: number; stages: { stage: string; text: string }[] }

describe('阶段 2：广告策略包、诊断与三本账', () => {
  let app: INestApplication;
  let pool: Pool;
  type H = { Authorization: string };
  let admin: H, zhou: H, chen: H, liu: H, han: H;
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
  const diagnose = async (h: H, asOf: string) => (await get(h, `/api/ads/strategy/diagnosis?asOf=${asOf}`)) as { asOf: string; dataTo: string; rows: Diag[]; counts: Record<string, number> };

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await importStage2Demo(pool, STAGE2, () => undefined);
    await importStage2bDemo(pool, STAGE2, () => undefined);
    admin = await login('admin', 'pw-test');
    zhou = await account('E001', 'zhou');
    chen = await account('E201', 'chen');
    liu = await account('E301', 'liu');
    han = await account('E402', 'han');
  });

  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('策略包校验与计算：准入 / 大数定律 / 熔断不可关闭；目标 ACOS、阻尼调幅与护栏、舱位、改价检测', () => {
    assert.deepEqual(validateAdStrategy(DEFAULT_AD_STRATEGY), []);
    const bad = structuredClone(DEFAULT_AD_STRATEGY) as AdStrategyParams & Record<string, unknown>;
    bad.packs.agile.min_clicks = 10;
    bad.packs.agile.step = 0.5;
    bad.packs.conservative.window_days = 90;
    bad.iid.exclude_recent_days = 1;
    delete (bad as Partial<AdStrategyParams>).breaker;
    bad.book_ratios['现金牛'] = { 防御: 0.2, 效率: 0.7, 探索: 0.2 };
    bad.book_ratios['发射'] = { 防御: 0.1, 效率: 0.8, 探索: 0.1 };
    bad.cabin_book['C9'] = '效率';
    bad.role_pack['增长'] = 'yolo' as never;
    const e = validateAdStrategy(bad).join('\n');
    for (const re of [/min_clicks 不应低于 30/, /±30%/, /超过 60 天/, /exclude_recent_days 不应少于 3/, /熔断器前置/, /现金牛 合计应为 100%/, /发射角色使用新品三本账/, /未知舱位 C9/, /role_pack.增长/]) assert.match(e, re);

    const t = targetAcos(0.4, 0.5, 0.4);
    assert.ok(Math.abs(t.lo - 0.2) < 1e-12 && Math.abs(t.target - 0.28) < 1e-12 && t.hi === 0.4);
    const pk = DEFAULT_AD_STRATEGY.packs;
    const up = bidMultiplier(0.3, 0.2, 400, pk.agile);
    assert.ok(Math.abs(up.raw - 1.35) < 1e-12 && Math.abs(up.multiplier - 1.3) < 1e-12 && up.clamped); // 1.5 → 区间上限 1.35 → 护栏 1.3
    const damp = bidMultiplier(0.3, 0.2, 20, pk.agile);
    assert.ok(Math.abs(damp.conf - 0.5) < 1e-12 && Math.abs(damp.multiplier - 1.25) < 1e-12);
    assert.ok(Math.abs(bidMultiplier(0.2, 0.4, 400, pk.conservative).multiplier - 0.85) < 1e-12);
    assert.equal(cabinOf('SP-LED 灯带-C2 核心精准'), 'C2');
    assert.equal(cabinOf('SD-x-C6 商品定位'), 'C6');
    assert.equal(cabinOf('C12 测试'), null);
    const steady = Array.from({ length: 21 }, (_, i) => ({ day: `2026-11-${String(i + 1).padStart(2, '0')}`, sales: 100 * 10, units: 10 }));
    assert.equal(priceShift(steady, '2026-11-21', 0.1), null);
    const moved = steady.map((r) => (r.day > '2026-11-14' ? { ...r, sales: 1200 } : r));
    assert.ok(Math.abs(priceShift(moved, '2026-11-21', 0.1)!.change - 0.2) < 1e-9);
  });

  it('策略包按组合角色选用；目标 ACOS 区间取上月广告前毛利率；角色变更后自动切换', async () => {
    const p = await get(admin, '/api/ads/strategy/packs?asOf=2026-11-25');
    assert.equal(p.source, 'AD-STRATEGY v1');
    assert.equal(p.marginPeriod, '2026-10');
    const by = Object.fromEntries(p.rows.map((r: { parentAsin: string }) => [r.parentAsin, r]));
    assert.equal(by.B0TOYT0300.role, '发射');
    assert.equal(by.B0TOYT0300.pack, 'agile');
    assert.equal(by.B0TOYT0300.books, null);
    assert.equal(by.B0TOYT0100.role, '现金牛');
    assert.equal(by.B0TOYT0100.pack, 'conservative');
    const m = by.B0TOYT0100.margin;
    assert.ok(m > 0.3 && m < 0.45);
    assert.ok(Math.abs(by.B0TOYT0100.band.target - (m * 0.5 + (m - m * 0.5) * 0.4)) < 1e-9);
    assert.deepEqual(by.B0TOYT0100.books, { 防御: 0.15, 效率: 0.75, 探索: 0.1 });
    assert.equal(by.B0TOYT0100.budget, 55000);
    // 数据范围：事业部二经理只看到灯具
    const c = await get(chen, '/api/ads/strategy/packs?asOf=2026-11-25');
    assert.ok(c.rows.length === 3 && c.rows.every((r: { parentAsin: string }) => r.parentAsin.startsWith('B0LGTL')));
    // 组合评审批准的角色变更（这里直接写入角色表模拟）→ 下月起切换策略包
    await pool.query(`INSERT INTO l3_strategy.portfolio_roles(parent_asin, role, effective_from, note) VALUES ('B0TOYT0100', '增长', '2026-12', '测试：组合评审改角色')`);
    const dec = (await get(admin, '/api/ads/strategy/packs?asOf=2026-11-25')).rows.find((r: { parentAsin: string }) => r.parentAsin === 'B0TOYT0100');
    assert.equal(dec.pack, 'conservative'); // 11 月仍是现金牛
    const dRows = (await diagnose(admin, '2026-11-25')).rows.filter((r) => r.parentAsin === 'B0TOYT0100');
    assert.ok(dRows.every((r) => r.pack === 'conservative'));
    await pool.query(`DELETE FROM l3_strategy.portfolio_roles WHERE parent_asin = 'B0TOYT0100' AND effective_from = '2026-12'`);
    await pool.query(`INSERT INTO l3_strategy.portfolio_roles(parent_asin, role, effective_from, note) VALUES ('B0TOYT0100', '增长', '2026-11', '测试')`);
    const sw = (await get(admin, '/api/ads/strategy/packs?asOf=2026-11-25')).rows.find((r: { parentAsin: string }) => r.parentAsin === 'B0TOYT0100');
    assert.equal(sw.pack, 'agile');
    assert.deepEqual(sw.books, { 防御: 0.15, 效率: 0.6, 探索: 0.25 });
    await pool.query(`DELETE FROM l3_strategy.portfolio_roles WHERE parent_asin = 'B0TOYT0100' AND effective_from = '2026-11'`);
  });

  it('诊断：跨大促全部不可用；平日窗口按财务判定给阻尼调价，护栏夹住；未来日期拒绝', async () => {
    await request(server()).get('/api/ads/strategy/diagnosis?asOf=2026-12-05').set(admin).expect(400);
    const bf = await diagnose(admin, '2026-11-30');
    assert.equal(bf.dataTo, '2026-11-27');
    assert.equal(bf.counts.iid_fail, 24);
    assert.ok(bf.rows.every((r) => r.action === null && /黑五网一/.test(r.stages[0].text)));

    const d = await diagnose(admin, '2026-11-25');
    assert.equal(d.rows.length, 24);
    const t03 = d.rows.filter((r) => r.parentAsin === 'B0TOYT0300' && r.status === 'adjust');
    assert.ok(t03.length >= 2);
    for (const r of t03) {
      assert.ok(r.acos > r.breakEvenAcos); // 每单在亏
      assert.equal(r.action, '降价');
      assert.ok(Math.abs(r.multiplier! - 0.7) < 1e-9); // 敏捷护栏 −30%
      assert.deepEqual(r.stages.map((s) => s.stage), ['① 数据准入', '② 大数定律', '③ 熔断器', '④ 优化节奏', '⑤ 财务判定', '⑥ 调价']);
    }
    const t01 = d.rows.filter((r) => r.parentAsin === 'B0TOYT0100' && r.status === 'adjust');
    assert.ok(t01.length >= 2 && t01.every((r) => r.action === '加价' && r.multiplier! <= 1.15 + 1e-9 && r.acos < r.targetAcos));
    // 数据范围
    const c = await diagnose(chen, '2026-11-25');
    assert.ok(c.rows.length === 12 && c.rows.every((r) => r.parentAsin.startsWith('B0LGTL')));
  });

  it('优化记录：只对有建议的对象记录；不执行须说明；执行后进入优化节奏等待期；权限与范围', async () => {
    const d = await diagnose(liu, '2026-11-25');
    const mine = d.rows.filter((r) => r.action);
    assert.ok(mine.length > 0);
    await post(han, '/api/ads/strategy/optimizations', { asOf: '2026-11-25', items: [{ subjectKey: mine[0].subjectKey, executed: true }] }).expect(403);
    await post(liu, '/api/ads/strategy/optimizations', { asOf: '2026-11-25', items: [{ subjectKey: mine[0].subjectKey, executed: false }] }).expect(400);
    const all = await diagnose(admin, '2026-11-25');
    const outside = all.rows.find((r) => r.action && !d.rows.some((x) => x.subjectKey === r.subjectKey));
    if (outside) await post(liu, '/api/ads/strategy/optimizations', { asOf: '2026-11-25', items: [{ subjectKey: outside.subjectKey, executed: true }] }).expect(403);
    const blocked = all.rows.find((r) => !r.action);
    if (blocked) await post(zhou, '/api/ads/strategy/optimizations', { asOf: '2026-11-25', items: [{ subjectKey: blocked.subjectKey, executed: true }] }).expect(400);
    await post(liu, '/api/ads/strategy/optimizations', { asOf: '2026-11-25', items: [{ subjectKey: mine[0].subjectKey, executed: true }] }).expect(201);
    if (mine[1]) await post(liu, '/api/ads/strategy/optimizations', { asOf: '2026-11-25', items: [{ subjectKey: mine[1].subjectKey, executed: false, note: '旺季前不降价' }] }).expect(201);
    const after = (await diagnose(liu, '2026-11-26')).rows;
    const r0 = after.find((r) => r.subjectKey === mine[0].subjectKey)!;
    assert.equal(r0.status, 'wait');
    assert.match(r0.stages[3].text, /距上次已执行的优化（2026-11-25）1 天/);
    if (mine[1]) assert.notEqual(after.find((r) => r.subjectKey === mine[1].subjectKey)!.status, 'wait'); // 不执行不计入节奏
    const log = await get(liu, '/api/ads/strategy/optimizations');
    assert.ok(log.length >= 1 && log.some((o: { status: string }) => o.status === 'executed'));
  });

  it('老品三本账：预算 × 角色配比，按舱位归账；超预算与防御账偏离告警；发射角色单列', async () => {
    const b = await get(admin, '/api/ads/strategy/books?period=2026-11');
    const by = Object.fromEntries(b.rows.map((r: { parentAsin: string }) => [r.parentAsin, r]));
    const t1 = by.B0TOYT0100;
    assert.equal(t1.role, '现金牛');
    assert.deepEqual(t1.books.map((x: { quota: number }) => x.quota), [8250, 41250, 5500]);
    assert.equal(t1.books[0].spend, 0); // Demo 没有 C1 品牌防御活动
    assert.ok(t1.alerts.some((a: string) => /超出本月广告预算 55000/.test(a)));
    assert.ok(t1.alerts.some((a: string) => /防御账占比 0.0%，配比 15%/.test(a)));
    assert.ok(by.B0TOYT0300.launch && by.B0TOYT0300.books.every((x: { quota: number | null }) => x.quota === null));
    assert.equal(t1.unclassified, 0);
  });

  it('熔断器：策略包改参数走配置审批；触发后不给调价；最新数据日跨大促时准入先行、不派熔断待办', async () => {
    const vid0 = (await pool.query(`SELECT v.id FROM platform_config.versions v JOIN platform_config.schemes s ON s.id = v.scheme_id WHERE s.code = 'AD-STRATEGY'`)).rows[0].id;
    const copy = (await post(admin, `/api/config/versions/${vid0}/copy`, { effectiveFrom: '2026-11-01', note: '测试：熔断更敏感' }).expect(201)).body;
    const params = structuredClone(DEFAULT_AD_STRATEGY);
    params.breaker = { min_clicks: 150, cvr_ratio: 0.99 };
    await request(server()).put(`/api/config/versions/${copy.versionId}`).set(admin).send({ params }).expect(200);
    assert.ok((await post(admin, `/api/config/versions/${copy.versionId}/validate`).expect(201)).body.ok);
    await post(admin, `/api/config/versions/${copy.versionId}/submit`).expect(201);
    await post(zhou, `/api/config/versions/${copy.versionId}/approve`, { note: '测试：11 月起熔断阈值调高' }).expect(201);

    const d = await diagnose(admin, '2026-11-25');
    const trips = d.rows.filter((r) => r.status === 'breaker');
    assert.ok(trips.length > 0);
    for (const r of trips) {
      assert.equal(r.action, '暂停加价，转 Listing 诊断');
      assert.equal(r.multiplier, null);
      assert.match(r.stages[2].text, /广告救不了它/);
    }
    // 熔断在最新数据日（11-30，跨黑五）不触发：准入先行
    const todos = (await get(liu, '/api/todos')).items as { kind: string }[];
    assert.ok(!todos.some((t) => t.kind === 'ad_breaker'));
  });
});
