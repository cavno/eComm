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
import { DbService } from '../src/platform/db/db.service';
import { Cond, describeCond, evalCond, validateCond } from '../src/platform/rules/expr';
import { DEMO_ADS_RULE_SET, RuleSetParams, ruleSetValidator } from '../src/platform/rules/rules.config';
import { RuleSubjectRegistry } from '../src/platform/rules/rules.registry';
import { controlFraction, didStats } from '../src/platform/rules/rules.service';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE2 = join(REPO, 'app/seed/demo');

describe('阶段 2：规则引擎与假设参数表', () => {
  let app: INestApplication;
  type H = { Authorization: string };
  let admin: H, zhou: H, zhang: H, chen: H, liu: H, han: H;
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
  type Hit = { id: number; runId: number; subjectKey: string; ruleCode: string; grp: string; status: string; parentAsin: string; metrics: Record<string, number> };

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    const pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await importStage2Demo(pool, STAGE2, () => undefined);
    await importStage2bDemo(pool, STAGE2, () => undefined);
    await pool.end();
    admin = await login('admin', 'pw-test');
    zhou = await account('E001', 'zhou');
    zhang = await account('E102', 'zhang');
    chen = await account('E201', 'chen');
    liu = await account('E301', 'liu');
    han = await account('E402', 'han');
  });

  after(async () => {
    await app?.close();
  });

  it('安全表达式：校验、求值（缺指标 / 除零不命中）与可读文本', () => {
    const metrics = new Set(['clicks', 'cvr', 'parent_cvr']);
    const c: Cond = { all: [{ left: { m: 'clicks' }, op: '>=', right: { p: 'min' } }, { left: { m: 'cvr' }, op: '<', right: { mul: [{ m: 'parent_cvr' }, 0.6] } }] };
    assert.deepEqual(validateCond(c, metrics, { min: 150 }), []);
    assert.ok(evalCond(c, { clicks: 200, cvr: 0.05, parent_cvr: 0.12 }, { min: 150 }));
    assert.ok(!evalCond(c, { clicks: 200, cvr: 0.08, parent_cvr: 0.12 }, { min: 150 }));
    assert.ok(!evalCond(c, { clicks: 200, cvr: 0.05, parent_cvr: null }, { min: 150 }));
    assert.ok(!evalCond({ left: { div: [{ m: 'clicks' }, 0] }, op: '>', right: 0 }, { clicks: 1 }, {}));
    assert.equal(describeCond(c, { min: 150 }, { clicks: '点击', cvr: 'CVR', parent_cvr: '基准' }), '点击 >= 150 且 CVR < (基准 × 0.6)');
    const bad = validateCond({ any: [{ left: { m: 'acos' }, op: '>', right: { p: 'x' } }, { left: { exec: [1, 2] }, op: '~', right: 1 }] }, metrics, {}).join('\n');
    for (const re of [/未知指标 acos/, /规则参数 x/, /op 应为/]) assert.match(bad, re);
    let deep: Cond = { left: 1, op: '>', right: 0 };
    for (let i = 0; i < 12; i++) deep = { not: deep };
    assert.match(validateCond(deep, metrics, {}).join(''), /嵌套过深/);
  });

  it('双重差分与对照组分配', () => {
    const t = [-0.1, -0.12, -0.09, -0.11, -0.1, -0.08];
    const c = [0.01, 0, -0.01, 0.02, 0, 0.01];
    assert.equal(didStats(t, c, 'down').verdict, 'supported');
    assert.equal(didStats(t, c, 'up').verdict, 'rejected');
    assert.equal(didStats([0.1, -0.1, 0.05, -0.05, 0], [0.02, -0.08, 0.06, -0.04, 0.01], 'down').verdict, 'inconclusive');
    const few = didStats(t.slice(0, 4), c, 'down');
    assert.equal(few.verdict, 'insufficient');
    assert.ok(few.did! < 0);
    assert.equal(controlFraction('R1', 'a|b|c'), controlFraction('R1', 'a|b|c'));
    const xs = Array.from({ length: 2000 }, (_, i) => controlFraction('R1', `k${i}`));
    const share = xs.filter((x) => x < 0.2).length / xs.length;
    assert.ok(share > 0.17 && share < 0.23, `留出比例 ${share}`);
  });

  it('规则集校验：对象、指标、模式、对照组与观察期；自动模式须关联已支持的假设', async () => {
    const v = ruleSetValidator(app.get(RuleSubjectRegistry), app.get(DbService));
    assert.deepEqual(await v(DEMO_ADS_RULE_SET), []);
    const r0 = DEMO_ADS_RULE_SET.rules[1];
    const bad: RuleSetParams = {
      rules: [
        { ...r0, code: 'x', subject: 'nope' },
        { ...r0, mode: 'auto' },
        { ...r0, code: 'R3', when: { left: { m: 'gmv' }, op: '>', right: 1 }, control_ratio: 0.8 },
        { ...r0, code: 'R4', outcome: { metric: 'acos', direction: 'down', eval_days: 7 } },
        { ...r0, code: 'R5', outcome: null },
        { ...r0, code: 'R5', hypothesis: 'HYP-NOPE' },
      ],
    };
    const e = (await v(bad)).join('\n');
    for (const re of [/code 应为/, /未登记的对象类型 nope/, /自动模式要求关联假设已被检验“支持”（当前 untested）/, /未知指标 gmv/, /control_ratio/, /等长/, /留出对照组时需要 outcome/, /code 重复/, /HYP-NOPE 不在假设参数表/]) assert.match(e, re);
  });

  it('假设参数表：引用规则、修改需原因并留痕、记录检验更新状态；权限', async () => {
    const hs = await get(zhang, '/api/rules/hypotheses');
    assert.equal(hs.length, 20); // 规则引擎首批 10 条 + 广告策略包 3 条 + 新品阶段门 2 条 + 预测 2 条 + 关键词收缩 1 条 + 市场尽调 2 条
    const br = hs.find((h: { code: string }) => h.code === 'HYP-ADS-BREAKER');
    assert.equal(br.status, 'untested');
    assert.deepEqual(br.rules.map((r: { setCode: string; ruleCode: string }) => `${r.setCode}/${r.ruleCode}`), ['ADS-RULES/ADS-BREAKER']);
    await request(server()).put('/api/rules/hypotheses/HYP-KW-DAMP').set(zhang).send({ statement: 'x', reason: 'y' }).expect(403);
    await request(server()).put('/api/rules/hypotheses/HYP-KW-DAMP').set(han).send({ currentValue: { clicks: 30 } }).expect(400);
    await request(server()).put('/api/rules/hypotheses/HYP-KW-DAMP').set(han).send({ currentValue: [1], reason: 'x' }).expect(400);
    const u = (await request(server()).put('/api/rules/hypotheses/HYP-KW-DAMP').set(han).send({ currentValue: { clicks: 30 }, reason: '回测显示 30 次即可稳定' }).expect(200)).body;
    assert.deepEqual(u.currentValue, { clicks: 30 });
    const audit = await get(admin, '/api/platform/audit?action=rules.hypothesis_updated');
    assert.equal(audit[0].objectId, 'HYP-KW-DAMP');
    await post(han, '/api/rules/hypotheses/HYP-KW-DAMP/tests', { method: 'backtest', statusAfter: 'untested', conclusion: 'x' }).expect(400);
    await post(han, '/api/rules/hypotheses/HYP-KW-DAMP/tests', { method: 'magic', statusAfter: 'supported', conclusion: 'x' }).expect(400);
    const t = (await post(han, '/api/rules/hypotheses/HYP-KW-DAMP/tests', { testedOn: '2026-12-01', method: 'backtest', statusAfter: 'revise', conclusion: '阻断常数 40 偏保守，建议 30' }).expect(201)).body;
    assert.equal(t.status, 'revise');
    assert.equal(t.lastTestedOn, '2026-12-01');
    assert.equal(t.tests.length, 1);
  });

  it('运行：按日期取生效版本、窗口取数、对照组留出、幂等；数据不足的日期拒绝运行', async () => {
    await post(zhang, '/api/rules/run', { asOf: '2026-11-15' }).expect(403);
    await post(liu, '/api/rules/run', { asOf: '2026-12-05' }).expect(400);
    await post(liu, '/api/rules/run', { asOf: '2026-11-15', setCode: 'NOPE' }).expect(400);
    const r = (await post(liu, '/api/rules/run', { asOf: '2026-11-15' }).expect(201)).body;
    const by = Object.fromEntries(r.runs.map((x: { ruleCode: string }) => [x.ruleCode, x]));
    assert.equal(by['ADS-BREAKER'].subjects, 24);
    assert.equal(by['ADS-BREAKER'].matched, 0); // Demo 数据同一父 ASIN 下各投放 CVR 接近，熔断不触发
    assert.equal(by['ADS-BIDDOWN'].matched, 8); // 磁性画板与星空投影灯 ACOS > 35%
    assert.equal(by['ADS-BIDDOWN'].treat + by['ADS-BIDDOWN'].control, 8);
    assert.equal(by['ADS-BIDUP'].control, 0);
    const again = (await post(liu, '/api/rules/run', { asOf: '2026-11-15' }).expect(201)).body;
    assert.ok(again.runs.every((x: { existed: boolean }) => x.existed));
    assert.deepEqual(again.runs.map((x: { runId: number }) => x.runId), r.runs.map((x: { runId: number }) => x.runId));

    const hits: Hit[] = await get(admin, `/api/rules/hits?run=${by['ADS-BIDDOWN'].runId}`);
    assert.equal(hits.length, 8);
    for (const h of hits) {
      assert.ok(h.metrics.acos > 0.35 && h.metrics.clicks >= 30);
      assert.equal(h.status, h.grp === 'control' ? 'holdout' : 'suggested');
      assert.ok(['B0TOYT0300', 'B0LGTL0300'].includes(h.parentAsin));
    }
    // 同一对象在同一规则下始终落在同一组
    await post(liu, '/api/rules/run', { asOf: '2026-11-08' }).expect(201);
    const prev: Hit[] = (await get(admin, '/api/rules/hits?rule=ADS-BIDDOWN')).filter((h: Hit) => h.runId !== by['ADS-BIDDOWN'].runId);
    assert.ok(prev.length > 0);
    const m15 = new Map(hits.map((h) => [h.subjectKey, h.grp]));
    for (const h of prev) if (m15.has(h.subjectKey)) assert.equal(h.grp, m15.get(h.subjectKey));

    // 数据范围：事业部二经理只看到灯具（BU2）父 ASIN 的建议
    const mine: Hit[] = await get(chen, '/api/rules/hits?rule=ADS-BIDDOWN');
    assert.ok(mine.length > 0 && mine.every((h) => h.parentAsin === 'B0LGTL0300'));
  });

  it('建议处理：执行回报（不执行须说明）、对照组不可处理、待办', async () => {
    const hits: Hit[] = await get(liu, '/api/rules/hits?rule=ADS-BIDDOWN&status=suggested');
    const control: Hit[] = await get(liu, '/api/rules/hits?rule=ADS-BIDDOWN&grp=control');
    assert.ok(hits.length >= 5 && control.length >= 1);
    const todos = (await get(liu, '/api/todos')).items as { kind: string; route: string }[];
    assert.ok(todos.some((t) => t.kind === 'rule_adopt' && t.route.startsWith('/rules?tab=hits&run=')));
    await post(liu, '/api/rules/hits/adopt', { ids: [control[0].id], executed: true }).expect(400);
    await post(liu, '/api/rules/hits/adopt', { ids: [hits[0].id], executed: false }).expect(400);
    await post(zhang, '/api/rules/hits/review', { ids: [hits[0].id], accept: true }).expect(403);
    await post(zhou, '/api/rules/hits/review', { ids: [hits[0].id], accept: true }).expect(400); // 仅建议模式无需审核
    await post(liu, '/api/rules/hits/adopt', { ids: [hits[0].id], executed: false, note: '旺季前保持曝光' }).expect(201);
    await post(liu, '/api/rules/hits/adopt', { ids: hits.slice(1).map((h) => h.id), executed: true }).expect(201);
    await post(liu, '/api/rules/hits/adopt', { ids: [hits[1].id], executed: true }).expect(400);
    const after: Hit[] = await get(liu, '/api/rules/hits?rule=ADS-BIDDOWN&status=executed');
    assert.equal(after.length, hits.length - 1);
  });

  it('审核模式：规则集走配置审批；待审核 → 采纳 / 驳回 → 执行；自动模式在假设支持后才可发布', async () => {
    const rule = { ...DEMO_ADS_RULE_SET.rules[1], code: 'ACOS-REVIEW', name: 'ACOS 超标降价（审核）', mode: 'review', params: { max_acos: 0.3, min_clicks: 30 } };
    const created = (await post(admin, '/api/config/schemes', { type: 'rule_set', code: 'ADS-REVIEW', name: '广告调整（审核模式）', params: { rules: [rule] }, effectiveFrom: '2026-11-01' }).expect(201)).body;
    const vid = created.versionId ?? created.id;
    assert.ok((await post(admin, `/api/config/versions/${vid}/validate`).expect(201)).body.ok);
    await post(admin, `/api/config/versions/${vid}/submit`).expect(201);
    await post(zhou, `/api/config/versions/${vid}/approve`, { note: 'Demo：11 月起试运行审核模式' }).expect(201);

    const r = (await post(liu, '/api/rules/run', { asOf: '2026-11-15', setCode: 'ADS-REVIEW' }).expect(201)).body;
    assert.equal(r.runs.length, 1);
    const pending: Hit[] = await get(zhou, `/api/rules/hits?run=${r.runs[0].runId}&status=pending`);
    assert.ok(pending.length >= 2);
    const todos = (await get(zhou, '/api/todos')).items as { kind: string; title: string }[];
    assert.ok(todos.some((t) => t.kind === 'rule_review' && /ACOS 超标降价（审核）/.test(t.title)));
    assert.ok(!((await get(liu, '/api/todos')).items as { kind: string }[]).some((t) => t.kind === 'rule_review'));
    const liuPending: Hit[] = await get(liu, `/api/rules/hits?run=${r.runs[0].runId}&status=pending`);
    assert.ok(liuPending.length > 0 && liuPending.length <= pending.length); // 广告专员只看到本人负责的父 ASIN
    await post(liu, '/api/rules/hits/adopt', { ids: [liuPending[0].id], executed: true }).expect(400); // 未审核不能执行
    const outside = pending.find((h) => !liuPending.some((x) => x.id === h.id));
    if (outside) await post(liu, '/api/rules/hits/adopt', { ids: [outside.id], executed: true }).expect(403);
    await post(zhou, '/api/rules/hits/review', { ids: [pending[0].id], accept: false }).expect(400);
    await post(zhou, '/api/rules/hits/review', { ids: [pending[0].id], accept: false, note: '新品期，暂不降价' }).expect(201);
    await post(zhou, '/api/rules/hits/review', { ids: pending.slice(1).map((h) => h.id), accept: true }).expect(201);
    const toRun = pending[1];
    await post(zhou, '/api/rules/hits/adopt', { ids: [toRun.id], executed: true }).expect(201);
    const st = new Map(((await get(zhou, `/api/rules/hits?run=${r.runs[0].runId}`)) as Hit[]).map((h) => [h.id, h.status]));
    assert.equal(st.get(pending[0].id), 'rejected');
    assert.equal(st.get(toRun.id), 'executed');

    // 自动模式：关联假设未检验时校验不通过；记录“支持”后通过
    const auto = (await post(admin, '/api/config/schemes', { type: 'rule_set', code: 'ADS-AUTO', name: '自动降价', params: { rules: [{ ...rule, code: 'ACOS-AUTO', mode: 'auto' }] }, effectiveFrom: '2027-01-01' }).expect(201)).body;
    const aid = auto.versionId ?? auto.id;
    const v1 = (await post(admin, `/api/config/versions/${aid}/validate`).expect(201)).body;
    assert.ok(!v1.ok && v1.errors.some((e: string) => /自动模式要求/.test(e)));
    await post(han, '/api/rules/hypotheses/HYP-ADS-BIDDOWN/tests', { method: 'control_group', statusAfter: 'supported', conclusion: 'Demo：对照组评估支持' }).expect(201);
    assert.ok((await post(admin, `/api/config/versions/${aid}/validate`).expect(201)).body.ok);
  });

  it('效果评估：执行组 vs 对照组变化率双重差分；样本不足不下结论；观察期未满单独提示', async () => {
    await post(liu, '/api/rules/run', { asOf: '2026-11-25', setCode: 'ADS-RULES' }).expect(201);
    const ev = (await get(zhang, '/api/rules/evaluation?set=ADS-RULES')).rows as {
      ruleCode: string; runs: number; executed: number; adoptionRate: number | null; pendingWindows: number;
      result: { nTreat: number; nControl: number; did: number | null; verdict: string } | null; also: { metric: string }[]; note: string | null;
    }[];
    const bd = ev.find((e) => e.ruleCode === 'ADS-BIDDOWN')!;
    assert.equal(bd.runs, 3);
    assert.equal(bd.pendingWindows, 1); // 11-25 运行的观察期到 12-09，数据只到 11-30
    assert.ok(bd.result!.nTreat > 0 && bd.result!.nControl > 0 && bd.result!.did != null);
    assert.equal(bd.result!.verdict, 'insufficient'); // Demo 对照组每次只有 1 个对象
    assert.ok(bd.adoptionRate! > 0.8 && bd.adoptionRate! < 1);
    assert.deepEqual(bd.also.map((a) => a.metric), ['spend', 'sales']);
    assert.equal(ev.find((e) => e.ruleCode === 'ADS-BIDUP')!.result, null);
    assert.equal(ev.find((e) => e.ruleCode === 'ADS-BREAKER')!.result!.verdict, 'insufficient');
  });
});
