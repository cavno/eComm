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
import { DEMO_DILIGENCE, importDemoFacts, importDiligenceDemo, importStage2cDemo, importStage2Demo, seedDemo } from '../src/seed/demo-seed';
import { DEFAULT_SCORECARD, normalizeInputs, score, validateScorecard } from '../src/l2/diligence/diligence.logic';
import { abaColumn, abaImporter, parseAbaLabel } from '../src/l2/keywords/aba.importer';
import { parseCsvText } from '../src/platform/ingest/parse';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE2 = join(REPO, 'app/seed/demo');

describe('市场尽调与立项：记分卡（与原工具逐项一致）→ ABA 取数 → 立项评审与开发名额 → 生成新品发射项目', () => {
  it('记分卡纯函数与原「市场尽调记分卡台」两个演示利基逐项一致', () => {
    assert.deepEqual(validateScorecard(DEFAULT_SCORECARD), []);
    assert.ok(validateScorecard({ ...DEFAULT_SCORECARD, weights: { demand: 0.5, struct: 0.2, econ: 0.3, diff: 0.15, timing: 0.1 } }).some((e) => e.includes('权重之和')));
    assert.ok(validateScorecard({ ...DEFAULT_SCORECARD, econ: { ...DEFAULT_SCORECARD.econ, cac_bands: [[0.7, 62], [0.4, 95]] } }).some((e) => e.includes('从低到高')));
    const abaA = [['lcd writing tablet', 8421, 0.63, 0.66], ['writing tablet for kids', 15230, 0.58, 0.61], ['doodle board', 21877, 0.71, 0.64], ['drawing tablet for kids', 24102, 0.55, 0.63], ['kids drawing pad', 30455, 0.66, 0.6]] as const;
    const abaB = [['montessori travel toys', 45210, 0.31, 0.36], ['toddler busy kit', 61022, 0.35, 0.41], ['travel activities for toddlers', 52840, 0.29, 0.3], ['quiet book alternative', 88410, 0.38, 0.47]] as const;
    const toRows = (x: readonly (readonly [string, number, number, number])[]) => x.map(([term, sfr, cs, vs]) => ({ term, sfr, cs, vs }));
    const a = score(normalizeInputs(DEMO_DILIGENCE[0].inputs), toRows(abaA), DEFAULT_SCORECARD);
    assert.equal(a.total, 46);
    assert.equal(a.verdict, 'off');
    assert.deepEqual(a.vetoes, ['econ']);
    assert.deepEqual(a.scores, { demand: 78, struct: 45, econ: 20, diff: 36, timing: 57 });
    assert.equal(a.dims.struct.revP25, 950);
    assert.ok(Math.abs(a.dims.econ.cm - 4.0915) < 1e-6);
    assert.ok(Math.abs(a.dims.econ.ratio! - 3.0551) < 1e-3);
    const b = score(normalizeInputs(DEMO_DILIGENCE[1].inputs), toRows(abaB), DEFAULT_SCORECARD);
    assert.equal(b.total, 80);
    assert.equal(b.verdict, 'go');
    assert.deepEqual(b.scores, { demand: 85, struct: 82, econ: 62, diff: 96, timing: 90 });
    assert.equal(b.dims.struct.revP25, 90);
    // 敏感度 3 × 3，中位竞价 × 原 CVR 的格子 = CAC ÷ 贡献毛利
    assert.ok(Math.abs(b.sensitivity!.cells[1][1].ratio - b.dims.econ.ratio!) < 1e-9);
    // 阈值来自配置：把 CAC 红线放宽到 3.5 后 A 的经济维不再否决
    const loose = { ...DEFAULT_SCORECARD, econ: { ...DEFAULT_SCORECARD.econ, red_line: 3.5, death_line: 4 } };
    assert.deepEqual(score(normalizeInputs(DEMO_DILIGENCE[0].inputs), toRows(abaA), loose).vetoes, []);
  });

  it('ABA 导入器：卖家平台下载文件（说明行 + 旧版表头）、SP-API JSON、表头识别与批次标签', () => {
    assert.equal(abaColumn('#1 Clicked ASIN'), 'asin1');
    assert.equal(abaColumn('#1 Product Title'), null);
    assert.equal(abaColumn('Top Clicked Product #2: Click Share'), 'cs2');
    assert.equal(abaColumn('Top Clicked Product #3: Conversion Share'), 'vs3');
    assert.equal(abaColumn('#2 点击份额'), 'cs2');
    assert.equal(abaColumn('Search Frequency Rank'), 'sfr');
    assert.deepEqual(parseAbaLabel('US 2026-11-28 WEEK'), { day: '2026-11-28', range: 'WEEK', site: 'US' });
    assert.deepEqual(parseAbaLabel(''), { day: null, range: null, site: null });
    const csv = parseCsvText(readFileSync(join(STAGE2, 'aba_search_terms_US_2026-11-28.csv'), 'utf8'));
    const out = abaImporter.parse(csv, { label: '' });
    assert.equal(out.fatal, undefined);
    assert.equal(out.rows.length, 9);
    const lcd = out.rows.find((r) => r.values[4] === 'lcd writing tablet')!;
    assert.equal(lcd.values[0], '2026-11-28');
    assert.equal(lcd.values[2], 'US');
    assert.equal(lcd.values[6], 'B0TOYT03A0');
    assert.ok(Math.abs((lcd.values[7] as number) + (lcd.values[10] as number) + (lcd.values[13] as number) - 0.63) < 1e-9);
    const json = {
      reportSpecification: { reportType: 'GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT', reportOptions: { reportPeriod: 'WEEK' }, dataStartTime: '2026-11-22', dataEndTime: '2026-11-28', marketplaceIds: ['ATVPDKIKX0DER'] },
      dataByDepartmentAndSearchTerm: [1, 2, 3].map((k) => ({ departmentName: 'Toys', searchTerm: 'Doodle Board', searchFrequencyRank: 21877, clickedAsin: `B0X${k}`, clickShareRank: k, clickShare: 0.3 / k, conversionShare: 0.2 / k })),
    };
    const flat: (string | number)[][] = [];
    const walk = (v: unknown, p: string) => {
      if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${p}.${k}`);
      else flat.push([p, v as string | number]);
    };
    walk(json, '$');
    const j = abaImporter.parse(flat, { label: '' });
    assert.equal(j.rows.length, 1);
    assert.deepEqual(j.rows[0].values.slice(0, 7), ['2026-11-28', 'WEEK', 'US', 'Toys', 'doodle board', 21877, 'B0X1']);
  });

  describe('端到端', () => {
    let app: INestApplication;
    let pool: Pool;
    type H = { Authorization: string };
    let admin: H, zheng: H, wang: H, zhou: H, chen: H;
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
    interface Row { id: number; code: string; status: string; total: number; verdict: string; vetoes: string[] }
    const byCode = async (h: H, code: string) => ((await get(h, '/api/diligence/dossiers')) as Row[]).find((r) => r.code === code)!;
    const todos = async (h: H) => ((await get(h, '/api/todos')).items as { kind: string; title: string }[]);

    before(async () => {
      await resetDb(DB_URL);
      app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
      await app.init();
      pool = new Pool({ connectionString: DB_URL });
      await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
      await importDemoFacts(pool, DEMO, () => undefined);
      await importStage2Demo(pool, STAGE2, () => undefined);
      await importStage2cDemo(pool, STAGE2, () => undefined);
      await importDiligenceDemo(pool, STAGE2, () => undefined);
      admin = await login('admin', 'pw-test');
      zheng = await account('E401', 'zhengkf');
      wang = await account('E101', 'wangjl');
      zhou = await account('E001', 'zhouzj');
      chen = await account('E201', 'chenjl');
    });
    after(async () => {
      await pool?.end();
      await app?.close();
    });

    it('应用目录：原生「市场尽调与立项」取代 iframe 挂载的记分卡台', async () => {
      const apps = (await get(admin, '/api/platform/registry/apps')) as { code: string; kind: string }[];
      assert.ok(apps.some((a) => a.code === 'diligence' && a.kind === 'native'));
      assert.ok(!apps.some((a) => a.code === 'market_diligence_scorecard'));
      assert.equal((await request(server()).get('/toolfiles/market_diligence_scorecard/').set(admin)).status, 404);
    });

    it('档案按负责人 / 数据范围可见；ABA 按核心词自动取数并标出我方已占位的词；结果与原工具一致', async () => {
      const mine = (await get(zheng, '/api/diligence/dossiers')) as Row[];
      assert.deepEqual(mine.map((r) => r.code).sort(), ['DD-2026-901', 'DD-2026-902']);
      assert.equal(((await get(chen, '/api/diligence/dossiers')) as Row[]).length, 0, '事业部二经理看不到事业部一的档案');
      const a = await byCode(zheng, 'DD-2026-901');
      assert.equal(a.total, 46);
      assert.equal(a.verdict, 'off');
      const d = await get(zheng, `/api/diligence/dossiers/${a.id}`);
      assert.equal(d.aba.length, 5);
      assert.ok(d.aba.every((r: { source: string }) => r.source === 'aba'));
      assert.deepEqual(d.aba.find((r: { term: string }) => r.term === 'lcd writing tablet').ours, ['B0TOYT03A0']);
      assert.ok(d.result.dims.struct.notes.some((n: string) => n.includes('我方 Listing 已在核心词前三点击中')));
      assert.equal(d.posture, '防守 + 选择性进攻');
      assert.equal(d.slots.quota, 2);
      assert.equal(d.slots.used, 0);
      assert.ok(d.fx > 0, '结算对账参数里的美元汇率');
      assert.equal(d.can.submit, true);
      assert.equal((await request(server()).get(`/api/diligence/dossiers/${a.id}`).set(chen)).status, 403);
    });

    it('经济参照：同品类近 3 个结算月的单件经济与广告效率按汇率折成美元', async () => {
      const r = await get(zheng, `/api/diligence/reference?category=${encodeURIComponent('玩具')}`);
      assert.equal(r.found, true);
      assert.equal(r.currency, 'USD');
      assert.ok(r.periods.length >= 1);
      assert.ok(r.econ.price > 0 && r.econ.commPct > 0 && r.econ.commPct < 0.5);
      assert.ok(r.econ.cpc > 0 && r.econ.cvr > 0 && r.econ.cvr < 1);
      assert.ok(Math.abs(r.econ.price * r.fx - r.cny.price) < 0.05);
      assert.equal((await request(server()).get('/api/diligence/reference?parent=B0LGTL0100').set(zheng)).status, 403, '指定父 ASIN 需在数据范围内');
    });

    it('试算不保存；新建档案即时出分', async () => {
      const p = await (await post(zheng, '/api/diligence/preview', { inputs: DEMO_DILIGENCE[1].inputs, marketplace: 'US', category: '玩具' })).body;
      assert.equal(p.result.total, 80);
      const created = (await post(zheng, '/api/diligence/dossiers', { name: '磁吸积木桌', category: '玩具', buUnit: 'ORG-OPS-BU1', inputs: DEMO_DILIGENCE[1].inputs }).expect(201)).body;
      assert.match(created.code, /^DD-\d{4}-\d{3}$/);
      assert.equal(created.status, 'draft');
      assert.equal(created.total, 80);
      const bad = await post(zheng, '/api/diligence/dossiers', { name: 'x', category: '玩具', buUnit: 'ORG-NOPE' });
      assert.equal(bad.status, 400);
    });

    it('提交冻结快照 → 运营经理评审：放弃判决只能由总监特批，驳回须写理由', async () => {
      const a = await byCode(zheng, 'DD-2026-901');
      await post(zheng, `/api/diligence/dossiers/${a.id}/submit`).expect(201);
      assert.ok((await todos(wang)).some((t) => t.kind === 'diligence_review' && t.title.includes('lcd writing tablet')));
      assert.ok(!(await todos(chen)).some((t) => t.kind === 'diligence_review'), '数据范围不覆盖事业部一');
      const d = await get(wang, `/api/diligence/dossiers/${a.id}`);
      assert.equal(d.frozen, true);
      assert.equal(d.suggestedDecision, 'reject');
      assert.ok(d.needsDirector.some((x: string) => x.includes('放弃')));
      assert.equal((await post(zheng, `/api/diligence/dossiers/${a.id}/decide`, { decision: 'reject', note: 'x' })).status, 403, '开发没有评审权限');
      const appr = await post(wang, `/api/diligence/dossiers/${a.id}/decide`, { decision: 'approve', note: '想试试' });
      assert.equal(appr.status, 403);
      assert.match(appr.body.message, /总监特批/);
      assert.equal((await post(wang, `/api/diligence/dossiers/${a.id}/decide`, { decision: 'reject' })).status, 400, '驳回须写理由');
      const rej = (await post(wang, `/api/diligence/dossiers/${a.id}/decide`, { decision: 'reject', note: 'CAC 是贡献毛利的 3 倍' }).expect(201)).body;
      assert.equal(rej.status, 'rejected');
      assert.equal(rej.overridden, false);
      assert.equal(rej.can.reopen, false, '评审人不能重新打开');
      assert.equal((await get(zheng, `/api/diligence/dossiers/${a.id}`)).can.reopen, true);
    });

    it('批准占用季度开发名额；名额用完后只有总监可以特批；改判须写理由', async () => {
      const b = await byCode(zheng, 'DD-2026-902');
      await post(zheng, `/api/diligence/dossiers/${b.id}/submit`).expect(201);
      const ok = (await post(wang, `/api/diligence/dossiers/${b.id}/decide`, { decision: 'approve' }).expect(201)).body;
      assert.equal(ok.status, 'approved');
      assert.match(ok.slotQuarter, /^\d{4}-Q[1-4]$/);
      assert.equal(ok.slots.used, 1);
      assert.ok((await todos(zheng)).some((t) => t.kind === 'diligence_launch'));
      // 第二个档案（新建的磁吸积木桌）：总监改判“推迟”需写理由；批准占满名额
      const c = await byCode(zheng, (await get(zheng, '/api/diligence/dossiers') as Row[]).find((r) => r.status === 'draft')!.code);
      await post(zheng, `/api/diligence/dossiers/${c.id}/submit`).expect(201);
      assert.equal((await post(zhou, `/api/diligence/dossiers/${c.id}/decide`, { decision: 'defer' })).status, 400);
      await post(wang, `/api/diligence/dossiers/${c.id}/decide`, { decision: 'approve' }).expect(201);
      // 第三个：名额 2 / 2 用完，经理批准被拒，总监特批并写理由
      const e = (await post(zheng, '/api/diligence/dossiers', { name: '旅行涂鸦包', category: '玩具', buUnit: 'ORG-OPS-BU1', inputs: DEMO_DILIGENCE[1].inputs }).expect(201)).body;
      await post(zheng, `/api/diligence/dossiers/${e.id}/submit`).expect(201);
      const over = await post(wang, `/api/diligence/dossiers/${e.id}/decide`, { decision: 'approve' });
      assert.equal(over.status, 403);
      assert.match(over.body.message, /开发名额已用完/);
      assert.equal((await post(zhou, `/api/diligence/dossiers/${e.id}/decide`, { decision: 'approve' })).status, 400, '特批须写理由');
      const sp = (await post(zhou, `/api/diligence/dossiers/${e.id}/decide`, { decision: 'approve', note: 'Q4 旺季窗口，占用下季度名额' }).expect(201)).body;
      assert.equal(sp.status, 'approved');
      assert.equal(sp.slots.used, 3);
      // 放弃已立项的档案释放名额
      await post(zheng, `/api/diligence/dossiers/${e.id}/abandon`, { reason: '供应商打样失败' }).expect(201);
      assert.equal((await get(zheng, `/api/diligence/dossiers/${b.id}`)).slots.used, 2);
    });

    it('立项后一键生成新品发射项目：判决书参数按汇率折人民币带入，发射项目记录来源档案', async () => {
      const b = await byCode(zheng, 'DD-2026-902');
      const d0 = await get(wang, `/api/diligence/dossiers/${b.id}`);
      assert.equal(d0.can.launch, true);
      const r = await post(wang, `/api/diligence/dossiers/${b.id}/launch`, {
        parentAsin: 'B0TOYT0100', startDate: '2026-11-02', params: { vine: 20, review_rate: 0.03, kws: 40, clicks_kw: 60, subsidy: 20, sub_weeks: 6, rank_cap: 20000, nu: 150 },
      });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.status, 'launched');
      const fx = d0.fx as number;
      const l = await get(wang, `/api/lifecycle/launches/${r.body.launchId}`);
      assert.equal(l.diligenceId, b.id);
      assert.equal(l.params.price, Math.round(26.99 * fx * 100) / 100);
      assert.equal(l.params.prior_cvr, 0.13);
      assert.equal(l.params.p25, 90);
      assert.equal(l.params.struct_adv, true);
      assert.equal(l.params.target_week, 10);
      assert.ok(l.params.claim.includes('月龄分阶'));
      assert.ok(Math.abs(l.params.cm - 8.7415 * fx) < 0.01);
      // 档案回看：尽调假设 vs 实际（广告日报按周汇总）
      const d1 = await get(wang, `/api/diligence/dossiers/${b.id}`);
      assert.equal(d1.outcome.visible, true);
      assert.equal(d1.outcome.items.find((x: { key: string }) => x.key === 'ad_cvr').assumed, 0.13);
      assert.ok(!(await todos(zheng)).some((t) => t.kind === 'diligence_launch' && t.title.includes('montessori')));
      const xlsx = await request(server()).get('/api/diligence/dossiers.xlsx').set(zheng).buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
      assert.equal(xlsx.status, 200);
      assert.equal((xlsx.body as Buffer).subarray(0, 2).toString(), 'PK');
    });
  });
});
