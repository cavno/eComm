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
import { parseCsvText } from '../src/platform/ingest/parse';
import { DEMO_ADS_FILE, DEMO_SHIPPING_FILE, importDemoFacts, seedDemo } from '../src/seed/demo-seed';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE2 = join(REPO, 'app/seed/demo');
const MONTHS = ['2026-09', '2026-10', '2026-11'];
const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64');
const near = (a: number, b: number, eps = 0.02) => Math.abs(a - b) <= eps;

describe('阶段 2：广告日报（日粒度）与发货口径', () => {
  let app: INestApplication;
  let pool: Pool;
  type H = { Authorization: string };
  let admin: H, chen: H, zhang: H;
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  const account = async (empNo: string, username: string) => {
    await request(server()).post(`/api/org/employees/${empNo}/account`).set(admin).send({ username, password: `${username}-pw-123` }).expect(201);
    return login(username, `${username}-pw-123`);
  };
  const upload = (importer: string, file: string) => ({ importer, fileName: file, content: b64(readFileSync(join(STAGE2, file))) });
  let settlementUnits: { unitCode: string; sales: number; gross: number }[] = [];

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    admin = await login('admin', 'pw-test');
    chen = await account('E201', 'chen');
    zhang = await account('E102', 'zhang');
    settlementUnits = (await request(server()).get('/api/metrics/board?period=2026-11').set(admin).expect(200)).body.units;
  });

  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('导入：广告日报与发货口径销售明细登记为独立导入器；发货口径与结算口径并存、互不覆盖', async () => {
    const codes = (await request(server()).get('/api/ingest/importers').set(admin).expect(200)).body.importers.map((i: { code: string }) => i.code);
    assert.ok(codes.includes('ads_daily') && codes.includes('sales_detail_shipping'));

    // 广告日报只接受单日行；缺少产品列时整表拒绝
    const ranged = '日期,店铺,MSKU,花费\n2026-11-01~2026-11-30,玩具店-US,T01-A-US,100\n2026-11-02,玩具店-US,T01-A-US,¥12.5\n';
    const p = (await request(server()).post('/api/ingest/preview').set(admin).send({ importer: 'ads_daily', fileName: 'r.csv', content: b64(ranged) }).expect(201)).body;
    assert.equal(p.rows, 1);
    assert.equal(p.issues.badDate.length, 1);
    assert.ok(p.issues.warnings.some((w: string) => /单日/.test(w)));
    const noProduct = (await request(server()).post('/api/ingest/preview').set(admin).send({ importer: 'ads_daily', fileName: 'n.csv', content: b64('日期,店铺,花费\n2026-11-02,玩具店-US,1\n') }).expect(201)).body;
    assert.match(noProduct.fatal, /MSKU、ASIN、父ASIN/);

    const ads = (await request(server()).post('/api/ingest/batches').set(admin).send(upload('ads_daily', DEMO_ADS_FILE)).expect(201)).body;
    assert.equal(ads.inserted, 2184);
    // 发货口径用“隔离”导入：只停用同口径旧行，结算口径不受影响
    const ship = (await request(server()).post('/api/ingest/batches').set(admin).send({ ...upload('sales_detail_shipping', DEMO_SHIPPING_FILE), mode: 'isolate' }).expect(201)).body;
    assert.equal(ship.inserted, 38);
    assert.equal(ship.deactivated, 0);
    const cal = (await request(server()).get('/api/metrics/calibers').set(admin).expect(200)).body;
    assert.deepEqual(cal.map((c: { code: string; periods: string[] }) => [c.code, c.periods]), [
      ['settlement', ['2026-11', '2026-10', '2026-09']],
      ['shipping', ['2026-11', '2026-10', '2026-09']],
    ]);
  });

  it('指标看板口径切换：结算口径结果不变；发货口径给出另一套数', async () => {
    const s = (await request(server()).get('/api/metrics/board?period=2026-11').set(admin).expect(200)).body;
    assert.equal(s.caliber, 'settlement');
    assert.deepEqual(
      s.units.map((u: { unitCode: string; sales: number; gross: number }) => [u.unitCode, u.sales, u.gross]),
      settlementUnits.map((u) => [u.unitCode, u.sales, u.gross]),
    );
    const h = (await request(server()).get('/api/metrics/board?period=2026-11&caliber=shipping').set(admin).expect(200)).body;
    assert.equal(h.caliberName, '发货口径');
    const dept = (b: { units: { unitCode: string; sales: number }[] }) => b.units.find((u) => u.unitCode === 'ORG-OPS')!.sales;
    assert.notEqual(dept(h), dept(s));
    // 发货口径的父 ASIN 合计 = 发货口径文件的销售额合计
    const rows = parseCsvText(readFileSync(join(STAGE2, DEMO_SHIPPING_FILE), 'utf8'));
    const si = rows[0].indexOf('销售额');
    const fileNov = rows.slice(1).filter((r) => String(r[1]).startsWith('2026-11')).reduce((t, r) => t + Number(r[si]), 0);
    assert.ok(near(dept(h), fileNov, 0.05), `${dept(h)} ≠ ${fileNov}`);
    await request(server()).get('/api/metrics/board?period=2026-11&caliber=order').set(admin).expect(400);
    const ck = (await request(server()).get('/api/review/cockpit?period=2026-11&caliber=shipping').set(admin).expect(200)).body;
    assert.equal(ck.caliber, 'shipping');
    assert.ok(near(ck.trend.find((t: { period: string; unit: string }) => t.period === '2026-11' && t.unit === '合计').sales, fileNov, 0.05));
  });

  it('广告日报：效率指标、与销售明细广告费对账（超差提示）、数据范围', async () => {
    const r = (await request(server()).get('/api/ads/daily?period=2026-11').set(admin).expect(200)).body;
    assert.equal(r.parents.length, 6);
    // Demo 广告日报 11 月由销售明细广告费逐日拆分：逐父 ASIN 对平
    for (const p of r.parents) {
      assert.ok(p.reconcileOk && near(p.spend, p.settlementAd), `${p.name} ${p.spend} vs ${p.settlementAd}`);
      assert.equal(p.daysCovered, 30);
      assert.ok(near(p.acos, p.spend / p.adSales, 1e-9) && near(p.tacos, p.spend / p.sales, 1e-9));
      assert.equal(p.daily.length, 30);
    }
    assert.ok(near(r.total.spend, r.daily.reduce((t: number, d: { spend: number }) => t + d.spend, 0), 0.05));
    assert.equal(r.warnings.length, 0);
    // 10 月智能氛围灯日报比销售明细广告费高 3.5%（发票跨期）→ 对账提示
    const oct = (await request(server()).get('/api/ads/daily?period=2026-10').set(admin).expect(200)).body;
    const lamp = oct.parents.find((p: { parentAsin: string }) => p.parentAsin === 'B0LGTL0200');
    assert.equal(lamp.reconcileOk, false);
    assert.ok(near(lamp.reconcileRate, 0.035, 0.001));
    assert.ok(oct.warnings.some((w: string) => /智能氛围灯.*3\.5%/.test(w)));
    // 运营专员只看本人负责的父 ASIN
    const z = (await request(server()).get('/api/ads/daily?period=2026-11').set(zhang).expect(200)).body;
    assert.equal(z.scope, 'limited');
    assert.deepEqual(z.parents.map((p: { parentAsin: string }) => p.parentAsin).sort(), ['B0TOYT0100', 'B0TOYT0300']);
  });

  it('激励健康度：月末异常动作改用广告日报；口径差异按人给出并对持续同向告警', async () => {
    for (const m of MONTHS) await request(server()).post('/api/incentive/runs').set(admin).send({ period: m }).expect(201);
    const h = (await request(server()).get('/api/review/incentive-health?period=2026-11').set(admin).expect(200)).body;
    assert.equal(h.monthEnd.available, true);
    assert.equal(h.monthEnd.source, '广告日报');
    const phone = h.monthEnd.rows.find((r: { parentAsin: string }) => r.parentAsin === 'B0TOYT0200');
    assert.ok(phone.change < -0.4, JSON.stringify(phone));
    assert.ok(h.alerts.some((a: { topic: string; text: string }) => a.topic === '月末异常动作' && a.text.startsWith('B0TOYT0200')));
    assert.ok(!h.alerts.some((a: { topic: string; text: string }) => a.topic === '月末异常动作' && !a.text.startsWith('B0TOYT0200')));
    assert.equal(h.caliberDiff.available, true);
    assert.equal(h.thresholds.caliber_diff_streak, 3);
    const zs = h.caliberDiff.rows.find((r: { empNo: string }) => r.empNo === 'E102');
    assert.equal(zs.persistent, true);
    assert.equal(zs.streak, 3);
    assert.ok(h.alerts.some((a: { topic: string; text: string }) => a.topic === '口径差异' && /张三 连续 3 个月发货口径业绩高于结算口径/.test(a.text)));
  });

  it('口径差异对账表：原因分解相加等于差额；父 ASIN 合计等于两口径毛利之差；按数据范围过滤', async () => {
    const d = (await request(server()).get('/api/review/caliber-diff?period=2026-11').set(admin).expect(200)).body;
    assert.equal(d.available, true);
    assert.deepEqual(d.reasons.map((r: { code: string }) => r.code), ['order_timing', 'refund_timing', 'fee_period', 'cost_match', 'other']);
    for (const p of [...d.people, ...d.parents]) {
      const sum = p.reasons.reduce((t: number, r: { amount: number }) => t + r.amount, 0);
      assert.ok(near(sum, p.diff), `${p.name} ${sum} ≠ ${p.diff}`);
      assert.ok(Math.abs(p.reasons.find((r: { code: string }) => r.code === 'other').amount) <= 0.05, `${p.name} 残差`);
      assert.ok(near(p.diff, p.shippingGross - p.settlementGross));
    }
    // 父 ASIN 合计 = 两口径看板毛利之差
    const s = (await request(server()).get('/api/metrics/board?period=2026-11').set(admin).expect(200)).body;
    const h = (await request(server()).get('/api/metrics/board?period=2026-11&caliber=shipping').set(admin).expect(200)).body;
    const g = (b: { units: { unitCode: string; gross: number }[] }) => b.units.find((u) => u.unitCode === 'ORG-OPS')!.gross;
    assert.ok(near(d.parents.reduce((t: number, p: { diff: number }) => t + p.diff, 0), g(h) - g(s), 0.1));
    // 事业部二经理只看到本部门员工
    const c = (await request(server()).get('/api/review/caliber-diff?period=2026-11').set(chen).expect(200)).body;
    const names = c.people.map((p: { empNo: string }) => p.empNo);
    assert.ok(names.length > 0 && !names.includes('E102') && !names.includes('E103'), JSON.stringify(names));
    // 缺发货口径数据的期间：明确提示
    const none = (await request(server()).get('/api/review/caliber-diff?period=2026-08').set(admin).expect(200)).body;
    assert.equal(none.available, false);
    assert.match(none.note, /缺少结算口径、发货口径/);
  });

  it('结算口径提成不受发货口径数据影响（与 10 号金标准合计一致）；提成通用设置切到发货口径后按发货口径核算并提示切换风险', async () => {
    const expected = parseCsvText(readFileSync(join(DEMO, '10_预期结果_提成与奖金汇总.csv'), 'utf8')).slice(1).filter((r) => r.length > 1);
    for (const m of MONTHS) {
      const run = (await request(server()).get(`/api/incentive/runs?period=${m}`).set(admin).expect(200)).body.find((r: { status: string }) => r.status === 'computed');
      const want = expected.filter((r) => r[0] === m).reduce((t, r) => t + Number(r[13]), 0);
      assert.ok(near(run.stats.final, want, 0.05), `${m} ${run.stats.final} ≠ ${want}`);
      assert.equal(run.stats.caliber, 'settlement');
    }
    const settledNov = (await request(server()).get('/api/incentive/runs?period=2026-11').set(admin).expect(200)).body.find((r: { status: string }) => r.status === 'computed').stats.final;

    // 校验：口径取值
    const { rows: sv } = await pool.query(
      `SELECT v.id, v.params FROM platform_config.versions v JOIN platform_config.schemes s ON s.id = v.scheme_id WHERE s.type = 'incentive_settings' AND s.code = 'DEMO-COMMON'`,
    );
    const params = sv[0].params as Record<string, unknown>;
    const bad = (await request(server()).post('/api/config/versions/' + sv[0].id + '/copy').set(admin).send({ effectiveFrom: '2026-11-01', note: 'x' }).expect(201)).body;
    await request(server()).put(`/api/config/versions/${bad.versionId}`).set(admin).send({ params: { ...params, caliber: 'order' }, reason: '测试' }).expect(200);
    const v = (await request(server()).post(`/api/config/versions/${bad.versionId}/validate`).set(admin).expect(201)).body;
    assert.ok(v.errors.some((e: string) => /caliber/.test(e)), JSON.stringify(v));

    // 11 月起改用发货口径（测试直接写入已发布版本，审批流程由配置治理测试覆盖）
    await pool.query(`UPDATE platform_config.versions SET effective_to = '2026-10-31' WHERE id = $1`, [sv[0].id]);
    await pool.query(
      `INSERT INTO platform_config.versions(scheme_id, version_no, status, params, effective_from, note)
       SELECT scheme_id, 99, 'published', $2, '2026-11-01', '测试：发货口径' FROM platform_config.versions WHERE id = $1`,
      [sv[0].id, JSON.stringify({ ...params, caliber: 'shipping' })],
    );
    const run = (await request(server()).post('/api/incentive/runs').set(admin).send({ period: '2026-11' }).expect(201)).body;
    assert.equal(run.stats.caliber, 'shipping');
    assert.notEqual(run.stats.final, settledNov);
    assert.ok(run.warnings.some((w: string) => /核算口径由 结算口径 切换为 发货口径/.test(w)), JSON.stringify(run.warnings));
    // 归属明细随提成按发货口径重算，下钻到的销售行是发货口径行
    const attr = (await request(server()).get('/api/attribution/runs?period=2026-11').set(admin).expect(200)).body.find((r: { status: string }) => r.status === 'current');
    assert.equal(attr.caliber, 'shipping');
    const lines = (await request(server()).get('/api/attribution/lines?period=2026-11').set(admin).expect(200)).body;
    assert.equal(lines.caliber, 'shipping');
    const { rows: sc } = await pool.query(`SELECT DISTINCT scope FROM l2_sales.sales_rows WHERE id = ANY($1)`, [lines.rows.map((l: { salesRowId: number }) => l.salesRowId)]);
    assert.deepEqual(sc.map((x) => x.scope), ['shipping']);
  });
});
