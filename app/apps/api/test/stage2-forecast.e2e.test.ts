import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { importDemoFacts, importStage2bDemo, importStage2cDemo, importStage2dDemo, importStage2Demo, seedDemo } from '../src/seed/demo-seed';
import {
  assemble,
  backtest,
  DEFAULT_FORECAST_SETTINGS,
  ForecastSettings,
  forecastMonths,
  genericSeasonal,
  MonthInput,
  newsvendor,
  probit,
  validateForecastSettings,
  ymAdd,
} from '../src/l2/forecast/forecast.logic';
import { ForecastService } from '../src/l2/forecast/forecast.service';
import { KpiInputRegistry } from '../src/l3/performance/kpi-input.registry';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE2 = join(REPO, 'app/seed/demo');

interface Result { parentAsin: string; status: string; backtest: { model: string; fva: boolean; weights: Record<string, number> | null } | null; forecast: { ym: string; p50: number; p10: number; p90: number; spendSource: string; parts: Record<string, number> }[]; notes: string[] }
interface Repl { id: number; parentAsin: string; suggestedQty: number; status: string; calc: { serviceLevel: number; rop: number; available: number; peak: boolean } }
interface Detail { run: { id: number; asOf: string; stats: Record<string, number> }; results: Result[]; replenishments: Repl[] }

const SEASON = [0.8, 0.75, 0.85, 0.9, 0.9, 0.95, 1, 1, 1.05, 1.15, 1.45, 1.6];
const series = (n: number, f: (i: number, ym: string) => Partial<MonthInput> = () => ({})): MonthInput[] =>
  Array.from({ length: n }, (_, i) => {
    const ym = ymAdd('2024-01', i);
    const units = 1000 * SEASON[i % 12] * 1.01 ** i;
    return { ym, units, sessions: units / 0.12, oosDays: 0, promoInc: 0, spend: units * 10, adClicks: units * 2, mktP: units * 8, myP: units / 1.3, ...f(i, ym) };
  });

describe('阶段 2：月销预测批量作业、补货建议与预测考核', () => {
  let app: INestApplication;
  let pool: Pool;
  type H = { Authorization: string };
  let admin: H, zhou: H, chen: H, zhang: H, han: H;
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
  let first: Detail;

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
    await importStage2dDemo(pool, STAGE2, () => undefined);
    admin = await login('admin', 'pw-test');
    zhou = await account('E001', 'zhou');
    chen = await account('E201', 'chen');
    zhang = await account('E102', 'zhang');
    han = await account('E402', 'han');
  });

  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('计算核心：参数校验、季节外推、回填、回测合成与 FVA、误差带方向、报童', () => {
    assert.deepEqual(validateForecastSettings(DEFAULT_FORECAST_SETTINGS), []);
    const bad = { ...structuredClone(DEFAULT_FORECAST_SETTINGS), horizon: 12, min_months: 4, peak_months: [13] } as ForecastSettings;
    const e = validateForecastSettings(bad).join('\n');
    for (const re of [/horizon 应为 1–6/, /min_months 不应少于 8/, /peak_months/]) assert.match(e, re);
    assert.ok(Math.abs(probit(0.975) - 1.96) < 0.001);
    assert.ok(Math.abs(probit(0.5)) < 1e-9);

    // 回填：30 天的月断货 6 天，非断货日均 = 480 ÷ 24 = 20 → 回填 120；促销剥离 50
    const [m] = assemble([{ ym: '2026-06', units: 480, sessions: 4000, oosDays: 6, promoInc: 50, spend: null, adClicks: null, mktP: null, myP: null }]);
    assert.equal(Math.round(m.refill), 120);
    assert.equal(Math.round(m.unitsModel), 550);

    // ≥ 24 个月：季节分解 × 趋势还原纯季节 × 1% 月增长序列
    const pts = series(30).map((x) => ({ ym: x.ym, v: x.units }));
    const g = genericSeasonal(pts, '2026-07')!;
    const truth = 1000 * SEASON[6] * 1.01 ** 30;
    assert.match(g.method, /乘法季节分解/);
    assert.ok(Math.abs(g.val / truth - 1) < 0.03, `${g.val} vs ${truth}`);
    assert.equal(genericSeasonal(pts.slice(0, 2), '2024-03'), null);

    const M = assemble(series(30));
    const bt = backtest(M, 8)!;
    assert.ok(bt.weights && Object.keys(bt.weights).length === 3);
    assert.ok(Math.abs(Object.values(bt.weights).reduce((a, b) => a + b, 0) - 1) < 1e-9);
    // 只有季节没有趋势、广告与市场数据缺失时，腿 A 与基准接近；基准完美则 FVA 触发并改用基准报数
    const flat = assemble(series(30, (i) => ({ units: 1000 * SEASON[i % 12], sessions: (1000 * SEASON[i % 12]) / 0.12, spend: null, adClicks: null, mktP: null, myP: null })));
    const bf = backtest(flat, 8)!;
    assert.equal(bf.fva, bf.wapes.BM! < Math.min(...(['A', 'B', 'C'] as const).filter((k) => bf.wapes[k] != null).map((k) => bf.wapes[k]!)));
    const fc = forecastMonths(flat, [{ ym: '2026-07', spend: null, promo: 30 }], bf);
    assert.ok(fc[0].p50! > fc[0].base!); // 促销增量在合成后加回
    if (bf.model === 'benchmark') assert.ok(Math.abs(fc[0].base! - 1000 * SEASON[6]) < 1);

    // 误差带方向：预测一贯偏高 10% → P10 / P90 都在 P50 之下
    const bt2 = structuredClone(bt);
    bt2.quants = { lo: -0.12, hi: -0.08 };
    const f2 = forecastMonths(M, [{ ym: ymAdd(M[M.length - 1].ym, 1), spend: 30000, promo: 0 }], bt2)[0];
    assert.ok(f2.p90! < f2.p50! && f2.p10! < f2.p90!);

    const nv = newsvendor([{ p50: 1000 }, { p50: 1200 }, { p50: 900 }], 0.1, 2.5, 60, 2, 1500)!;
    assert.ok(Math.abs(nv.serviceLevel - 60 / 62) < 1e-9);
    assert.equal(Math.round(nv.demandL), 1000 + 1200 + 450);
    assert.ok(Math.abs(nv.safetyStock - probit(60 / 62) * 0.1 * (2650 / 2.5) * Math.sqrt(2.5)) < 1e-6);
    assert.equal(Math.round(nv.order), Math.round(nv.rop - 1500));
    assert.equal(newsvendor([{ p50: 100 }], 0.1, 1, 10, 1, 1e6)!.order, 0);
  });

  it('预测作业：待办提醒 → 运行 → 老品按三腿 / 基准报数、新品历史不足、花费取资源额度；按数据范围查看', async () => {
    assert.deepEqual(await todos(zhou, 'forecast_run_due'), ['2026-11 需求数据已导入，运行月销预测']);
    assert.deepEqual(await todos(chen, 'forecast_run_due'), []); // 事业部经理只看本部门数据
    await post(han, '/api/forecast/runs').expect(403);
    await post(zhou, '/api/forecast/runs', { asOf: '2026/11' }).expect(400);
    first = (await post(zhou, '/api/forecast/runs').expect(201)).body;
    assert.equal(first.run.asOf, '2026-11');
    assert.deepEqual([first.run.stats.parents, first.run.stats.ok, first.run.stats.insufficient], [6, 4, 2]);
    assert.ok(first.run.stats.wape > 0 && first.run.stats.wape < 0.2, String(first.run.stats.wape));
    const by = Object.fromEntries(first.results.map((r) => [r.parentAsin, r]));
    assert.equal(by.B0TOYT0300.status, 'insufficient');
    assert.match(by.B0TOYT0300.notes[0], /新品按发射作战计划备货/);
    for (const a of ['B0TOYT0100', 'B0LGTL0100', 'B0TOYT0200', 'B0LGTL0200']) {
      const r = by[a];
      assert.equal(r.status, 'ok', a);
      assert.equal(r.forecast.length, 3);
      assert.deepEqual(r.forecast.map((f) => f.ym), ['2026-12', '2027-01', '2027-02']);
      assert.equal(r.forecast[0].spendSource, '资源额度');
      assert.ok(r.forecast.every((f) => f.p50 > 0 && f.p10 <= f.p90), a);
      if (r.backtest!.fva) {
        assert.equal(r.backtest!.model, 'benchmark');
        assert.ok(r.notes.some((n) => /FVA 警报/.test(n)));
      }
    }
    assert.ok(by.B0TOYT0200.forecast[0].parts.C > 0); // 自下而上腿用到了市场数据
    assert.deepEqual(await todos(zhou, 'forecast_run_due'), []);

    const c = (await get(chen, '/api/forecast/runs/latest')) as Detail;
    assert.deepEqual(c.results.map((r) => r.parentAsin), ['B0LGTL0100', 'B0LGTL0200', 'B0LGTL0300']);
    assert.ok(c.replenishments.every((r) => r.parentAsin.startsWith('B0LGTL')));
  });

  it('补货建议：报童模型（旺季上调服务水平）、待办派给数据范围内的运营', async () => {
    const by = Object.fromEntries(first.replenishments.map((r) => [r.parentAsin, r]));
    assert.equal(first.replenishments.length, 4); // 新品没有回测误差，不给建议
    for (const r of first.replenishments) {
      assert.ok(r.calc.peak); // 12 月起的提前期覆盖旺季月份
      assert.ok(r.calc.serviceLevel > 0.9 && r.calc.serviceLevel < 1);
      assert.equal(r.suggestedQty, Math.max(0, Math.round(r.calc.rop - r.calc.available)));
    }
    assert.ok(by.B0LGTL0100.suggestedQty > 0);
    assert.ok(by.B0TOYT0100.suggestedQty > 0);
    assert.equal(by.B0LGTL0200.suggestedQty, 0); // 积压
    assert.deepEqual(await todos(chen, 'replenish_confirm'), [`LED 灯带 建议补货 ${by.B0LGTL0100.suggestedQty} 件`]);
    assert.deepEqual(await todos(zhang, 'replenish_confirm'), [`儿童液晶写字板 建议补货 ${by.B0TOYT0100.suggestedQty} 件`]);
    const p = await get(zhou, '/api/strategy/portfolio?period=2026-11');
    const row = p.rows.find((r: { parentAsin: string }) => r.parentAsin === 'B0LGTL0100');
    assert.equal(row.forecast.ym, '2026-12');
    assert.equal(row.forecast.replenish.status, 'pending');
  });

  it('确认补货：偏离 > 10% 或不补须写理由；认证过期的 SKU 阻断；超出数据范围 403；新作业替代未确认的建议', async () => {
    const by = Object.fromEntries(first.replenishments.map((r) => [r.parentAsin, r]));
    const l01 = by.B0LGTL0100;
    await post(zhang, `/api/forecast/replenishments/${l01.id}/decide`, {}).expect(403);
    await post(chen, `/api/forecast/replenishments/${l01.id}/decide`, { dismiss: true }).expect(400);
    const dev = await post(chen, `/api/forecast/replenishments/${l01.id}/decide`, { qty: Math.round(l01.suggestedQty * 0.7) }).expect(400);
    assert.match(dev.body.message, /需要写明理由/);
    const ok = (await post(chen, `/api/forecast/replenishments/${l01.id}/decide`, { qty: Math.round(l01.suggestedQty * 0.7), note: '仓容限制，分两批' }).expect(201)).body;
    assert.equal(ok.status, 'confirmed');
    assert.equal(ok.gate.allowed, true);
    await post(chen, `/api/forecast/replenishments/${l01.id}/decide`, {}).expect(400);

    // 智能氛围灯的认证已过期（Demo）：即使人工改为补货也被阻断
    const l02 = by.B0LGTL0200;
    const blocked = await post(chen, `/api/forecast/replenishments/${l02.id}/decide`, { qty: 300, note: '黑五后补一小批' }).expect(400);
    assert.match(blocked.body.message, /认证阻断：KKD-L02/);
    const log = await get(zhou, '/api/compliance/gate/log');
    assert.ok(log.some((g: { ref: string; blocked: string[] }) => g.ref === `replenishment:${l02.id}` && g.blocked.length > 0));
    assert.equal((await post(chen, `/api/forecast/replenishments/${l02.id}/decide`, { dismiss: true, note: '库存积压' }).expect(201)).body.status, 'dismissed');

    const second = (await post(zhou, '/api/forecast/runs').expect(201)).body as Detail;
    const st = await pool.query<{ id: string; status: string }>(`SELECT id, status FROM l2_forecast.replenishments WHERE run_id = $1`, [first.run.id]);
    const s = Object.fromEntries(st.rows.map((r) => [Number(r.id), r.status]));
    assert.equal(s[l01.id], 'confirmed');
    assert.equal(s[by.B0TOYT0100.id], 'superseded');
    assert.ok(second.replenishments.every((r) => r.status === 'pending'));
  });

  it('预测准确度与考核：上月作业对本月实际的 WAPE，按主运营登记为专项指标「预测」', async () => {
    await post(zhou, '/api/forecast/runs', { asOf: '2026-10', horizon: 2 }).expect(201);
    const acc = await get(zhou, '/api/forecast/accuracy?period=2026-11');
    assert.equal(acc.rows.length, 4);
    assert.ok(acc.wape > 0 && acc.wape < 0.5, String(acc.wape));
    for (const r of acc.rows) assert.ok(Math.abs(r.error - Math.abs(r.p50 - r.actual) / r.actual) < 0.01);
    assert.equal((await get(zhou, '/api/forecast/accuracy?period=2026-06')).runId, null);

    const inputs = (await app.get(KpiInputRegistry).inputs('2026-11')).filter((x) => x.type === '预测');
    assert.ok(inputs.length >= 1, JSON.stringify(inputs));
    assert.ok(inputs.some((x) => typeof x.metrics['预测WAPE'] === 'number' && typeof x.metrics['预测偏差'] === 'number'));
    const direct = await app.get(ForecastService).kpiInputs('2026-11');
    assert.deepEqual(direct.map((x) => x.subject).sort(), inputs.map((x) => x.subject).sort());
  });
});
