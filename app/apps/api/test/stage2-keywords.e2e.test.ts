import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { importDemoFacts, importStage2bDemo, importStage2cDemo, importStage2dDemo, importStage2Demo, seedDemo } from '../src/seed/demo-seed';
import { DEFAULT_AD_STRATEGY } from '../src/l2/ads/strategy.config';
import { searchTermImporter } from '../src/l2/keywords/keywords.importer';
import { classify, decide, DEFAULT_RULE_PACK, diff, normalizeTerm, roots, RulePack, tagsOf, TermAgg, validateRulePack } from '../src/l2/keywords/keywords.logic';
import { dlPrior, shrink, wilson } from '../src/platform/stats/shrinkage';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE2 = join(REPO, 'app/seed/demo');

interface Parent { parentAsin: string; packRef: string; targetAcos: number; targetSource: string; seasonMode: string; adPack: string; priors: { intent: string; method: string; mu: number; nu: number }[]; summary: { terms: number; pending: number; actions: Record<string, number> }; diff: { term: string; kind: string }[]; roots: { root: string; verdict: string | null; protected: boolean }[]; status: Record<string, number> }
interface Detail { run: { id: number; period: string; stats: Record<string, number> }; parents: Parent[] }
interface Term { id: number; term: string; display: string; intent: string; action: string; cabin: string | null; matchType: string | null; negText: string | null; bid: number | null; reasons: string[]; flags: string[]; status: string; tags: { l1: string; l2: string }[] }

const PACK: RulePack = {
  ...DEFAULT_RULE_PACK,
  name: '测试',
  scope: { categories: [], parents: ['X'] },
  normalize: { tous: 'toys' },
  brand_words: ['kokodi'],
  competitor_words: ['vtech'],
  category_roots: ['phone', 'kids phone'],
  edge_age: ['8-12'],
  golden_age: ['toddler', '3 year'],
  attribute_words: ['smart'],
  pre_negatives: { real: { label: '真机', words: ['iphone', 'sim card'] } },
  taxonomy: [
    { l1: '核心词', l2: '手机', l3: '手机', pattern: '\\bphones?\\b' },
    { l1: '限定词', l2: '受众', l3: '年龄', pattern: '\\b(\\d+ years?|toddlers?)\\b' },
  ],
};
const agg = (term: string, clicks: number, orders: number, spend: number, sales: number, sources: TermAgg['sources'] = [{ campaign: 'SP-x-C2 核心精准', adGroup: 'g1', targeting: 'kids phone', matchType: 'BROAD' }]): TermAgg => ({
  term,
  display: term,
  impressions: clicks * 100,
  clicks,
  spend,
  sales,
  orders,
  sources,
});
const ctx = { pack: PACK, prior: { mu: 0.12, nu: 40 }, target: 0.3, mode: DEFAULT_RULE_PACK.season_modes.off, adPack: DEFAULT_AD_STRATEGY.packs.agile, aov: 150 };

describe('阶段 2：关键词规则包（意图路由、收缩估计、三层否定）、批处理作业、审核与 Bulk 导出', () => {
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
  const todos = async (h: H, kind: string) => ((await get(h, '/api/todos')).items as { kind: string; title: string }[]).filter((x) => x.kind === kind).map((x) => x.title);
  const terms = async (h: H, run: number, parent: string, q = '') => (await get(h, `/api/keywords/runs/${run}/terms?parent=${parent}&limit=500${q}`)).rows as Term[];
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
    liu = await account('E301', 'liu');
    han = await account('E402', 'han');
  });

  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('统计服务与规则包内核：DL 先验 / 收缩 / Wilson；意图优先级、多标签、3/n 否定、伪星词、已投放改调价、词根保护与合并、跨期 Diff', () => {
    // Wilson：0/10 上限约 27.8%；收缩把小样本拉向先验
    const [lo, hi] = wilson(0, 10);
    assert.equal(lo, 0);
    assert.ok(Math.abs(hi - 0.2775) < 0.001, String(hi));
    assert.ok(Math.abs(shrink(3, 7, { mu: 0.1, nu: 40 }) - 7 / 47) < 1e-12);
    // 同质个体 τ² = 0 → ν 取上限；个体不足 → 合并比率 + 缺省强度
    const homo = dlPrior([{ x: 10, n: 100 }, { x: 20, n: 200 }, { x: 5, n: 50 }, { x: 30, n: 300 }]);
    assert.equal(homo.method, 'dl');
    assert.ok(Math.abs(homo.mu - 0.1) < 1e-12);
    assert.equal(homo.nu, 500);
    const het = dlPrior([{ x: 2, n: 100 }, { x: 40, n: 100 }, { x: 10, n: 100 }, { x: 25, n: 100 }]);
    assert.ok(het.nu < 50 && het.nu >= 10, String(het.nu));
    assert.equal(dlPrior([{ x: 1, n: 10 }, { x: 0, n: 3 }]).method, 'pooled');

    // 校验：大数定律不能关、季节只能收紧否定、正则必须合法、必须有适用范围
    assert.deepEqual(validateRulePack(PACK), []);
    const bad = structuredClone(PACK);
    bad.thresholds.min_clicks_mature = 10;
    bad.season_modes.peak.neg = 1.2;
    bad.taxonomy.push({ l1: 'a', l2: 'b', l3: 'c', pattern: '(' });
    bad.scope = { categories: [], parents: [] };
    const errs = validateRulePack(bad).join('\n');
    for (const k of ['min_clicks_mature', 'season_modes.peak.neg', 'taxonomy[2].pattern', 'scope']) assert.match(errs, new RegExp(k.replace(/[[\].]/g, '\\$&')));

    // 归一与意图优先级：前置否定先于品牌；边缘适龄先于黄金适龄；整词匹配 + 复数
    assert.equal(normalizeTerm('Kids  Tous, Phone!', PACK), 'kids toys phone');
    assert.equal(normalizeTerm('LED strip lights 32.8ft.', PACK), 'led strip lights 32.8ft');
    assert.equal(classify('kokodi iphone', PACK).intent, 'preneg');
    assert.equal(classify('kokodi kids phone', PACK).intent, 'brand');
    assert.equal(classify('kids phone 8-12 toddler', PACK).intent, 'edge');
    assert.equal(classify('phone for 3 years old', PACK).intent, 'golden');
    assert.equal(classify('smartwatch', PACK).intent, 'core'); // smart 整词才命中
    assert.equal(classify('B0ABCDEFGH', PACK).intent, 'asin');
    assert.deepEqual(tagsOf('kids phone for toddlers', PACK).map((t) => t.l1), ['核心词', '限定词']);
    assert.deepEqual(tagsOf('walkie talkie', PACK), [{ l1: '未归类', l2: '其他', l3: '其他' }]);

    // 前置否定 → 词组否定
    assert.equal(decide(agg('iphone for kids', 50, 0, 300, 0), ctx).action, 'NEG_PHRASE');
    // 零单花费过门槛：40 次点击 3/n = 7.5% < 12% → 精准否定；15 次点击 3/n = 20% ≥ 12% → 观察名单
    assert.equal(decide(agg('toy walkie', 40, 0, 120, 0), ctx).action, 'NEG_EXACT');
    const watch = decide(agg('toy walkie 2', 15, 0, 120, 0), ctx);
    assert.equal(watch.action, 'HOLD');
    assert.ok(watch.flags.includes('观察名单'));
    // 实锤低效：点击 ≥ 30 且 Wilson 上限 < 0.6μ
    const dud = decide(agg('kids phone cheap', 400, 2, 1600, 300), ctx);
    assert.equal(dud.action, 'NEG_EXACT');
    assert.match(dud.reasons[0], /实锤低效/);
    // 伪星词：原始 CVR 高但点击少、收缩后不出众 → 不收割
    const star = decide(agg('kids phone glitter', 6, 2, 30, 300), { ...ctx, prior: { mu: 0.12, nu: 200 } });
    assert.ok(star.flags.includes('伪星词'));
    assert.equal(star.action, 'HOLD');
    // 晋升 C2 精准 + 在原来源隔离；已在 C2 精准投放 → 改为调价（带护栏）
    const h = decide(agg('kids smart phone', 60, 12, 300, 1800), ctx);
    assert.deepEqual([h.action, h.cabin, h.match], ['HARVEST', 'C2', 'EXACT']);
    assert.deepEqual(h.isolate, [{ campaign: 'SP-x-C2 核心精准', adGroup: 'g1' }]);
    const b = decide(agg('kids smart phone', 60, 12, 300, 1800, [{ campaign: 'SP-x-C2 核心精准', adGroup: 'g1', targeting: 'kids smart phone', matchType: 'EXACT' }]), ctx);
    assert.equal(b.action, 'BID');
    assert.ok(b.multiplier! <= 1 + DEFAULT_AD_STRATEGY.packs.agile.step + 1e-9);
    // 竞品词单独进 C4；品牌词进 C1
    assert.equal(decide(agg('vtech phone', 60, 8, 300, 1500), ctx).cabin, 'C4');
    assert.equal(decide(agg('kokodi kids phone', 20, 6, 50, 900), ctx).cabin, 'C1');

    // 词根：零单烧钱连坐（2-Gram 与组成它的 1-Gram 覆盖同一批词时只保留 2-Gram）；类目核心词根受保护
    const ts = [agg('walkie talkie kid', 30, 0, 120, 0), agg('walkie talkie toy', 30, 0, 120, 0), agg('phone x', 30, 0, 100, 0), agg('phone y', 30, 0, 100, 0)];
    const rs = roots(ts, PACK, 0.3, DEFAULT_RULE_PACK.season_modes.off, 0.12);
    assert.equal(rs.find((r) => r.root === 'walkie talkie')!.verdict, 'neg');
    assert.equal(rs.find((r) => r.root === 'walkie')!.verdict, null);
    assert.equal(rs.find((r) => r.root === 'phone')!.verdict, null);
    assert.ok(rs.find((r) => r.root === 'phone')!.protected);

    // 跨期 Diff
    const df = diff([agg('a', 50, 12, 100, 0), agg('b', 50, 0, 100, 0), agg('c', 20, 1, 10, 0)], [agg('a', 50, 6, 60, 0), agg('b', 50, 5, 100, 0), agg('c', 1, 0, 1, 0)], 70);
    assert.deepEqual(df.map((x) => `${x.term}:${x.kind}`).sort(), ['a:surging', 'b:degraded', 'c:new']);
  });

  it('搜索词导入：区间不能跨月；缺产品列不能导入', () => {
    const hdr = ['开始日期', '结束日期', '广告活动', '客户搜索词', 'MSKU', '点击量', '花费'];
    const p = searchTermImporter.parse([hdr, ['2026-11-01', '2026-11-30', 'c', 'kids phone', 'T02-A-US', 10, 5], ['2026-10-25', '2026-11-05', 'c', 'x', 'T02-A-US', 1, 1]], { label: '' });
    assert.equal(p.rows.length, 1);
    assert.deepEqual(p.periods, ['2026-11']);
    assert.ok(p.issues.warnings.some((w) => /跨月/.test(w)));
    assert.match(searchTermImporter.parse([['结束日期', '广告活动', '客户搜索词', '点击量', '花费'], ['2026-11-30', 'c', 'x', 1, 1]], { label: '' }).fatal ?? '', /MSKU、父ASIN/);
  });

  it('批处理作业：待办提醒广告岗 → 运行 → 规则包按父 ASIN / 品类选用、目标 ACOS 取组合角色 × 季节、按意图估计先验、跨期 Diff；按数据范围查看', async () => {
    assert.deepEqual(await todos(liu, 'keyword_run_due'), ['2026-11 搜索词报告已导入，运行关键词批处理']);
    assert.deepEqual(await todos(chen, 'keyword_run_due'), []); // 经理数据范围不覆盖全部父 ASIN，也不是广告岗
    await post(han, '/api/keywords/runs').expect(403);
    first = (await post(zhou, '/api/keywords/runs').expect(201)).body;
    assert.equal(first.run.period, '2026-11');
    assert.deepEqual(first.parents.map((p) => [p.parentAsin, p.packRef]), [
      ['B0LGTL0100', 'KW-LIGHTS v1'],
      ['B0TOYT0100', 'KW-TOYS-BOARD v1'],
      ['B0TOYT0200', 'KW-TOYS-PHONE v1'],
    ]);
    const t02 = first.parents.find((p) => p.parentAsin === 'B0TOYT0200')!;
    assert.equal(t02.seasonMode, 'peak');
    assert.equal(t02.adPack, 'agile');
    assert.match(t02.targetSource, /增长 角色目标 .* × 高峰 1\.25/);
    assert.ok(t02.priors.some((p) => p.intent === 'attribute' && p.method === 'dl'));
    assert.ok(t02.diff.some((d) => d.kind === 'degraded'));
    assert.ok(first.run.stats.pending > 0 && first.run.stats.pending === first.parents.reduce((s, p) => s + p.summary.pending, 0));
    assert.deepEqual(await todos(liu, 'keyword_run_due'), []);

    // 陈经理（灯具）只看到 LED 灯带；关键词审核待办也只派给数据范围内
    const c = (await get(chen, '/api/keywords/runs/latest')) as Detail;
    assert.deepEqual(c.parents.map((p) => p.parentAsin), ['B0LGTL0100']);
    assert.deepEqual(await todos(chen, 'keyword_review'), [`LED 灯带 有 ${c.parents[0].status.pending} 条关键词建议待审核`]);
    await request(server()).get(`/api/keywords/runs/${first.run.id}/terms?parent=B0TOYT0200`).set(chen).expect(403);
  });

  it('逐词结果：前置否定、关联 ASIN、竞品 C4、词根连坐否定、已投放精准词调价；多标签透视', async () => {
    const ts = await terms(zhou, first.run.id, 'B0TOYT0200');
    const by = (t: string) => ts.find((x) => x.term === t)!;
    assert.deepEqual([by('iphone for kids').action, by('iphone for kids').negText], ['NEG_PHRASE', 'iphone']);
    assert.deepEqual([by('kids phone with sim card').action, by('kids phone with sim card').negText], ['NEG_PHRASE', 'sim card']);
    assert.deepEqual([by('b0toyx9001').action, by('b0toyx9001').cabin], ['HARVEST', 'C6']);
    assert.equal(by('b0toyx9002').action, 'NEG_PRODUCT');
    assert.deepEqual([by('vtech kidizoom phone').cabin, by('vtech kidizoom phone').matchType], ['C4', 'EXACT']);
    assert.deepEqual([by('kokodi kids phone').action, by('kokodi kids phone').cabin], ['HARVEST', 'C1']);
    assert.equal(by('kids phone').action, 'BID');
    assert.match(by('kids phone').reasons[0], /已在 C2 EXACT 投放/);
    assert.deepEqual([by('walkie talkie').intent, by('walkie talkie').action], ['root', 'ROOT_NEG']);
    assert.equal(ts.filter((x) => x.action === 'ROOT_NEG').length, 1);
    assert.ok(by('kids phone 3-5 year old').tags.some((t) => t.l2 === '产品受众'));
    // 筛选与多标签透视
    const negs = await terms(zhou, first.run.id, 'B0TOYT0200', '&action=NEG_PHRASE');
    assert.ok(negs.length >= 3 && negs.every((x) => x.action === 'NEG_PHRASE'));
    const pivot = (await get(zhou, `/api/keywords/runs/${first.run.id}/tags?parent=B0TOYT0200`)) as { l1: string; l3: string; terms: number }[];
    assert.ok(pivot.find((x) => x.l3 === '自有品牌')!.terms >= 2);
    const lights = await terms(zhou, first.run.id, 'B0LGTL0100');
    assert.equal(lights.find((x) => x.term === 'grow light')!.action, 'NEG_PHRASE');
  });

  it('审核与 Bulk：驳回必须写理由、超出数据范围 403、无审核权限 403；导出含收割隔离否定、词组否定、否定 ASIN、多广告组调价；新作业替代待审', async () => {
    const ts = await terms(zhou, first.run.id, 'B0TOYT0200');
    const id = (t: string) => ts.find((x) => x.term === t)!.id;
    const accept = ['kids phone', 'iphone for kids', 'b0toyx9001', 'b0toyx9002', 'walkie talkie', 'kids smart phone for girls'].map(id);
    await post(zhou, '/api/keywords/actions/decide', { ids: [id('kokodi kids phone')], decision: 'reject' }).expect(400);
    await post(chen, '/api/keywords/actions/decide', { ids: accept, decision: 'accept' }).expect(403);
    await post(han, '/api/keywords/actions/decide', { ids: accept, decision: 'accept' }).expect(403);
    assert.equal((await post(zhou, '/api/keywords/actions/decide', { ids: accept, decision: 'accept' }).expect(201)).body.updated, accept.length);
    await post(zhou, '/api/keywords/actions/decide', { ids: [id('kokodi kids phone')], decision: 'reject', note: '品牌词已在 C1 投放（活动名未带 C1）' }).expect(201);
    await post(zhou, '/api/keywords/actions/decide', { ids: [id('kids phone')], decision: 'accept' }).expect(400); // 已审过

    await request(server()).get(`/api/keywords/runs/${first.run.id}/bulk?parent=B0TOYT0200`).set(han).expect(403);
    const res = await request(server())
      .get(`/api/keywords/runs/${first.run.id}/bulk?parent=B0TOYT0200`)
      .set(zhou)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body);
    const rows = wb.getWorksheet('Sponsored Products Campaigns')!.getSheetValues().slice(2).map((r) => (r as unknown[]).slice(1));
    const has = (entity: string, op: string, text: string, match: string) => rows.filter((r) => r[1] === entity && r[2] === op && (r[9] ?? '') === text && (r[10] ?? '') === match).length;
    assert.equal(has('Keyword', 'Update', 'kids phone', 'exact'), 2); // A / B 两个广告组都是精准投放
    assert.equal(has('Keyword', 'Create', 'kids smart phone for girls', 'exact'), 1);
    assert.ok(has('Negative Keyword', 'Create', 'kids smart phone for girls', 'negativeExact') >= 1); // 收割后在原来源隔离
    assert.equal(has('Campaign Negative Keyword', 'Create', 'iphone', 'negativePhrase'), 1);
    assert.equal(has('Campaign Negative Keyword', 'Create', 'walkie talkie', 'negativePhrase'), 1);
    assert.ok(rows.some((r) => r[1] === 'Product Targeting' && r[11] === 'asin="B0TOYX9001"'));
    assert.ok(rows.some((r) => r[1] === 'Negative Product Targeting' && r[11] === 'asin="B0TOYX9002"'));
    const bidUsd = rows.find((r) => r[1] === 'Keyword' && r[2] === 'Update')![8] as number;
    assert.ok(bidUsd > 0.5 && bidUsd < 3, String(bidUsd)); // 人民币按 7.1 折美元
    assert.ok(wb.getWorksheet('建议明细')!.rowCount === accept.length + 1);

    // 新作业替代未审建议，已审的保留
    const before = (await get(zhou, `/api/keywords/runs/${first.run.id}`)) as Detail;
    const pendingBefore = before.parents.reduce((s, p) => s + (p.status.pending ?? 0), 0);
    const second = (await post(zhou, '/api/keywords/runs', { period: '2026-11' }).expect(201)).body as Detail;
    assert.equal(second.run.stats.superseded, pendingBefore);
    const old = (await get(zhou, `/api/keywords/runs/${first.run.id}`)) as Detail;
    const t02 = old.parents.find((p) => p.parentAsin === 'B0TOYT0200')!;
    assert.deepEqual([t02.status.pending ?? 0, t02.status.accepted, t02.status.rejected], [0, accept.length, 1]);
    await post(zhou, '/api/keywords/runs', { period: '2025-01' }).expect(400);
  });
});
