import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { parseCsvText } from '../src/platform/ingest/parse';
import { fnv1a64, round2 } from '../src/platform/ingest/normalize';
import { DEMO_SALES_FILE, DEMO_TARGET_FILE, seedDemo } from '../src/seed/demo-seed';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const VERSION = '2026 Demo 版本 V1';

const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64');
const toCsv = (rows: string[][]) => rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');
const pct = (s: string) => Number(s.replace('%', '')) / 100;

describe('M3 导入中心 · 批次台账 · 指标中心', () => {
  let app: INestApplication;
  let auth: { Authorization: string };
  const server = () => app.getHttpServer();
  const salesCsv = readFileSync(join(DEMO, DEMO_SALES_FILE), 'utf8');
  const targetCsv = readFileSync(join(DEMO, DEMO_TARGET_FILE), 'utf8');
  const upload = (importer: string, fileName: string, content: string | Buffer, extra: Record<string, unknown> = {}) => ({
    importer,
    fileName,
    content: b64(content),
    ...extra,
  });
  const board = async (period: string, headers = auth) =>
    (await request(server()).get(`/api/metrics/board?period=${period}`).set(headers).expect(200)).body;

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    const pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await pool.end();
    const token = (await request(server()).post('/api/auth/login').send({ username: 'admin', password: 'pw-test' }).expect(200)).body.token;
    auth = { Authorization: `Bearer ${token}` };
  });

  after(async () => {
    await app?.close();
  });

  it('工具函数：64 位 FNV-1a 稳定；ROUND_HALF_UP 按十进制表示舍入', () => {
    assert.equal(fnv1a64(['']), 'cbf29ce484222325');
    assert.equal(fnv1a64(['a']), 'af63dc4c8601ec8c');
    assert.equal(round2(1.005), 1.01);
    assert.equal(round2(-2.675), -2.68);
    assert.equal(round2(0.125), 0.13);
  });

  it('导入器由各模块登记：销售明细结算 / 发货口径、广告日报、市场与新品周报、结算交易明细（L2）、年度目标 / 考核结果 / 提成输入（L3）', async () => {
    const body = (await request(server()).get('/api/ingest/importers').set(auth).expect(200)).body;
    assert.deepEqual(body.importers.map((i: { code: string }) => i.code).sort(), [
      'aba_search_terms',
      'ads_api_product',
      'ads_api_search_terms',
      'ads_daily',
      'annual_target',
      'demand_monthly',
      'fba_shipments',
      'incentive_events',
      'incentive_metrics',
      'inventory_snapshot',
      'launch_weekly',
      'lx_fba_stock',
      'lx_inbound',
      'lx_local_stock',
      'lx_purchase',
      'lx_shop_health',
      'lx_supplier',
      'market_monthly',
      'mkt_attribution',
      'mkt_edm_sends',
      'mkt_members',
      'perf_grades',
      'sales_detail',
      'sales_detail_shipping',
      'search_terms',
      'settlement_txn',
      'settlement_v2',
      'sp_account_health',
      'sp_economics',
      'sp_fba_inventory',
      'sp_fba_returns',
      'sp_feedback',
      'sp_listings_all',
      'sp_mfn_returns',
      'sp_orders',
      'sp_reimbursements',
      'sp_review_topics',
      'sp_review_trends',
    ]);
    assert.deepEqual(body.modes.map((m: { code: string }) => m.code), ['merge', 'replace', 'isolate']);
  });

  it('预检 42 列销售明细：38 行、3 个月，无问题，不写入', async () => {
    const p = (await request(server()).post('/api/ingest/preview').set(auth).send(upload('sales_detail', DEMO_SALES_FILE, salesCsv)).expect(201)).body;
    assert.equal(p.fatal, null);
    assert.equal(p.rows, 38);
    assert.deepEqual(p.periods, ['2026-09', '2026-10', '2026-11']);
    assert.deepEqual(p.issues.unknown, []);
    assert.deepEqual(p.issues.missing, []);
    assert.equal(p.compare.duplicates, 0);
    assert.equal((await request(server()).get('/api/ingest/batches').set(auth).expect(200)).body.length, 0);
  });

  it('表头容错：标题行、全半角括号、别名、带尾注的列名；缺关键列则拒绝', async () => {
    const rows = parseCsvText(salesCsv).filter((r) => r.length > 1);
    const header = rows[0].map((h) =>
      h === '其它收入' ? '其他收入' : h === 'FBA发货费' ? 'FBA发货费（已扣减多渠道发货费）' : h === '补（换）货量' ? '补(换)货量' : h === 'Listing负责人' ? 'listing 负责人' : h,
    );
    const csv = toCsv([['2026 年 9–11 月销售明细（财务导出）'], header, ...rows.slice(1)]);
    const p = (await request(server()).post('/api/ingest/preview').set(auth).send(upload('sales_detail', 'x.csv', csv)).expect(201)).body;
    assert.equal(p.fatal, null);
    assert.equal(p.rows, 38);
    assert.deepEqual(p.issues.unknown, []);
    assert.deepEqual(p.issues.missing, []);
    const noGross = toCsv(rows.map((r) => r.slice(0, -1)));
    const bad = (await request(server()).post('/api/ingest/preview').set(auth).send(upload('sales_detail', 'y.csv', noGross)).expect(201)).body;
    assert.match(bad.fatal, /毛利/);
    await request(server()).post('/api/ingest/batches').set(auth).send(upload('sales_detail', 'y.csv', noGross)).expect(400);
  });

  it('导入 Demo 04、05；同一文件再次合并导入时全部按指纹跳过', async () => {
    const s = (await request(server()).post('/api/ingest/batches').set(auth).send(upload('sales_detail', DEMO_SALES_FILE, salesCsv)).expect(201)).body;
    assert.equal(s.inserted, 38);
    const t = (await request(server()).post('/api/ingest/batches').set(auth).send(upload('annual_target', DEMO_TARGET_FILE, targetCsv, { label: VERSION })).expect(201)).body;
    assert.equal(t.inserted, 18);
    const again = (await request(server()).post('/api/ingest/batches').set(auth).send(upload('sales_detail', DEMO_SALES_FILE, salesCsv)).expect(201)).body;
    assert.deepEqual([again.inserted, again.skipped], [0, 38]);
    const rb = (await request(server()).post(`/api/ingest/batches/${again.batchId}/rollback`).set(auth).expect(201)).body;
    assert.deepEqual(rb, { deactivated: 0, restored: 0 });
    const preview = (await request(server()).post('/api/ingest/preview').set(auth).send(upload('sales_detail', DEMO_SALES_FILE, salesCsv)).expect(201)).body;
    assert.equal(preview.compare.duplicates, 38);
    assert.deepEqual(preview.compare.sameFileBatches, [s.batchId]);
  });

  it('运营人员月度指标与 13 号预期结果逐项一致（12 行 × 11 项，含滚动口径）', async () => {
    const asinOf = Object.fromEntries(
      parseCsvText(readFileSync(join(DEMO, '02_责任归属.csv'), 'utf8'))
        .slice(1)
        .filter((r) => r.length > 1)
        .map((r) => [r[1], r[0]]),
    );
    const codeToAsin: Record<string, string> = {
      T01: asinOf['儿童液晶写字板'],
      T02: asinOf['儿童玩具手机'],
      T03: asinOf['磁性画板'],
      L01: asinOf['LED 灯带'],
      L02: asinOf['智能氛围灯'],
      L03: asinOf['星空投影灯'],
    };
    const expected = parseCsvText(readFileSync(join(DEMO, '13_预期结果_运营人员月度指标.csv'), 'utf8'))
      .slice(1)
      .filter((r) => r.length > 1);
    assert.equal(expected.length, 12);
    const boards = new Map<string, Awaited<ReturnType<typeof board>>>();
    for (const [month, name, scope, sales, gross, margin, salesAch, grossAch, paybackRate, roi, paybackRateR3, roiR3] of expected) {
      if (!boards.has(month)) boards.set(month, await board(month));
      const b = boards.get(month)!;
      assert.equal(b.ruleSet, 'DEMO-ATTR-01');
      assert.equal(b.targetVersion, VERSION);
      const p = b.people.find((x: { name: string }) => x.name === name);
      assert.ok(p, `${month} ${name}`);
      const tag = `${month} ${name}`;
      assert.deepEqual(p.scope, scope.split(',').map((c) => codeToAsin[c]).sort(), `${tag} 负责范围`);
      assert.ok(Math.abs(p.scopeSales - Number(sales)) <= 0.01, `${tag} 销售额 ${p.scopeSales} ≠ ${sales}`);
      assert.ok(Math.abs(p.scopeGross - Number(gross)) <= 0.01, `${tag} 毛利 ${p.scopeGross} ≠ ${gross}`);
      for (const [label, got, want] of [
        ['毛利率', p.grossMargin, pct(margin)],
        ['销售目标完成率', p.salesAch, pct(salesAch)],
        ['毛利达成率', p.grossAch, pct(grossAch)],
        ['回款率', p.paybackRate, pct(paybackRate)],
        ['滚动回款率', p.paybackRateR3, pct(paybackRateR3)],
      ] as const) {
        assert.ok(Math.abs(got - want) <= 0.00005 + 1e-9, `${tag} ${label} ${(got * 100).toFixed(4)}%`);
      }
      assert.ok(Math.abs(p.roi - Number(roi)) <= 0.005 + 1e-9, `${tag} ROI ${p.roi} ≠ ${roi}`);
      assert.ok(Math.abs(p.roiR3 - Number(roiR3)) <= 0.005 + 1e-9, `${tag} 滚动 ROI ${p.roiR3} ≠ ${roiR3}`);
    }
    assert.equal(boards.get('2026-11')!.people.length, 4);
  });

  it('事业部 / 运营部滚动 ROI 与 10 号门槛判定一致（V1.2 滚动口径）；11 月当月 < 2、滚动 ≥ 2', async () => {
    const results = parseCsvText(readFileSync(join(DEMO, '10_预期结果_提成与奖金汇总.csv'), 'utf8')).filter((r) => r.length > 1);
    const gate = (month: string, who: string) => Number(/ROI ([\d.]+)/.exec(results.find((r) => r[0] === month && r[1] === who)![6])![1]);
    for (const month of ['2026-09', '2026-10', '2026-11']) {
      const b = await board(month);
      const unit = (name: string) => b.units.find((u: { name: string }) => u.name.startsWith(name));
      assert.equal(round2(unit('事业部一').roiR3), gate(month, '王经理'), `${month} 事业部一`);
      assert.equal(round2(unit('事业部二').roiR3), gate(month, '陈经理'), `${month} 事业部二`);
      assert.equal(round2(unit('运营部').roiR3), gate(month, '周总监'), `${month} 运营部`);
    }
    const nov = await board('2026-11');
    for (const u of nov.units) {
      assert.ok(u.roi < 2, `${u.name} 当月 ROI 应 < 2`);
      assert.ok(u.roiR3 >= 2, `${u.name} 滚动 ROI 应 ≥ 2（${u.roiR3}）`);
      assert.equal(u.windowMonthsWithData, 3);
    }
    const sep = await board('2026-09');
    assert.ok(sep.warnings.some((w: string) => w.includes('2026-07')));
    assert.equal(sep.units[0].roiR3, sep.units[0].roi, '窗口内只有当月数据时滚动值等于当月值');
  });

  it('覆盖导入改变指标，回滚后恢复；被后续批次替代的批次不能先回滚', async () => {
    const rows = parseCsvText(salesCsv).filter((r) => r.length > 1);
    const gi = rows[0].indexOf('毛利');
    const edited = (delta: number) => toCsv(rows.map((r, i) => (i === 1 ? r.map((c, j) => (j === gi ? String(Number(c) + delta) : c)) : r)));
    const before = (await board('2026-09')).people.find((p: { name: string }) => p.name === '张三').scopeGross;
    const a = (await request(server()).post('/api/ingest/batches').set(auth).send(upload('sales_detail', 'fix-a.csv', edited(1000), { mode: 'replace' })).expect(201)).body;
    assert.deepEqual([a.inserted, a.replaced], [38, 38]);
    const mid = (await board('2026-09')).people.find((p: { name: string }) => p.name === '张三').scopeGross;
    assert.ok(Math.abs(mid - before - 1000) < 0.001);
    const b = (await request(server()).post('/api/ingest/batches').set(auth).send(upload('sales_detail', 'fix-b.csv', edited(2000), { mode: 'replace' })).expect(201)).body;
    const refused = await request(server()).post(`/api/ingest/batches/${a.batchId}/rollback`).set(auth).expect(400);
    assert.match(refused.body.message, new RegExp(`#${b.batchId}`));
    assert.deepEqual((await request(server()).post(`/api/ingest/batches/${b.batchId}/rollback`).set(auth).expect(201)).body, { deactivated: 38, restored: 38 });
    assert.deepEqual((await request(server()).post(`/api/ingest/batches/${a.batchId}/rollback`).set(auth).expect(201)).body, { deactivated: 38, restored: 38 });
    const after = (await board('2026-09')).people.find((p: { name: string }) => p.name === '张三').scopeGross;
    assert.equal(after, before);
    await request(server()).post(`/api/ingest/batches/${a.batchId}/rollback`).set(auth).expect(400);
  });

  it('隔离导入只作用于同一规划版本的对应月份；不同版本并存', async () => {
    const rows = parseCsvText(targetCsv).filter((r) => r.length > 1);
    const novOnly = toCsv([rows[0], ...rows.slice(1).filter((r) => r[0] === '202611').map((r) => r.map((c, j) => (j === 6 ? String(Number(c) * 2) : c)))]);
    const iso = (await request(server()).post('/api/ingest/batches').set(auth).send(upload('annual_target', 'adj.csv', novOnly, { label: VERSION, mode: 'isolate' })).expect(201)).body;
    assert.deepEqual([iso.inserted, iso.deactivated], [6, 6]);
    const t = (await request(server()).get(`/api/planning/targets?version=${encodeURIComponent(VERSION)}`).set(auth).expect(200)).body;
    assert.equal(t.rows.length, 18);
    const ach = (await board('2026-11')).people.find((p: { name: string }) => p.name === '张三').salesAch;
    assert.ok(Math.abs(ach - 1.2508 / 2) < 0.0001);
    // 另一个版本并存，不影响 V1
    const v2 = (await request(server()).post('/api/ingest/batches').set(auth).send(upload('annual_target', 'v2.csv', targetCsv, { label: '2026 调整版', mode: 'isolate' })).expect(201)).body;
    assert.deepEqual([v2.inserted, v2.deactivated], [18, 0]);
    const versions = (await request(server()).get('/api/planning/targets').set(auth).expect(200)).body.versions;
    assert.deepEqual(versions, ['2026 调整版', VERSION]);
    await request(server()).post(`/api/ingest/batches/${v2.batchId}/rollback`).set(auth).expect(201);
    await request(server()).post(`/api/ingest/batches/${iso.batchId}/rollback`).set(auth).expect(201);
    const restored = (await board('2026-11')).people.find((p: { name: string }) => p.name === '张三').salesAch;
    assert.ok(Math.abs(restored - 1.2508) < 0.0001);
  });

  it('支持 .xlsx：年度目标从 Excel 第一个工作表读取', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('目标');
    for (const r of parseCsvText(targetCsv).filter((x) => x.length > 1)) ws.addRow(r.map((c, i) => (i >= 5 && /^\d/.test(c) ? Number(c) : c)));
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const p = (await request(server()).post('/api/ingest/preview').set(auth).send(upload('annual_target', 'plan.xlsx', buf, { label: VERSION })).expect(201)).body;
    assert.equal(p.fatal, null);
    assert.equal(p.rows, 18);
    assert.equal(p.compare.duplicates, 18, '与 CSV 导入的同一版本指纹一致');
  });

  it('指标注册表含口径参数与护栏；运营只看到本人，经理看到本事业部', async () => {
    const defs = (await request(server()).get('/api/metrics/defs').set(auth).expect(200)).body;
    const roiR3 = defs.find((d: { code: string }) => d.code === 'ROI_R3');
    assert.equal(roiR3.params.window_months, 3);
    assert.ok(defs.find((d: { code: string }) => d.code === 'SALES_ACH').guards.includes('GROSS_MARGIN'));
    await request(server()).post('/api/org/employees/E102/account').set(auth).send({ username: 'zhangsan', password: 'zhangsan-pw' }).expect(201);
    const zs = (await request(server()).post('/api/auth/login').send({ username: 'zhangsan', password: 'zhangsan-pw' }).expect(200)).body.token;
    const mine = await board('2026-11', { Authorization: `Bearer ${zs}` });
    assert.deepEqual(mine.people.map((p: { name: string }) => p.name), ['张三']);
    assert.deepEqual(mine.parents.map((p: { parentAsin: string }) => p.parentAsin).sort(), ['B0TOYT0100', 'B0TOYT0300']);
    assert.equal(mine.units.length, 0);
    await request(server()).get('/api/ingest/batches').set({ Authorization: `Bearer ${zs}` }).expect(403);
    await request(server()).post('/api/org/employees/E201/account').set(auth).send({ username: 'chen', password: 'chen-pw-123' }).expect(201);
    const chen = (await request(server()).post('/api/auth/login').send({ username: 'chen', password: 'chen-pw-123' }).expect(200)).body.token;
    const bu2 = await board('2026-11', { Authorization: `Bearer ${chen}` });
    assert.deepEqual(bu2.people.map((p: { name: string }) => p.name), ['赵六', '孙七']);
    assert.deepEqual(bu2.units.map((u: { unitCode: string }) => u.unitCode), ['ORG-OPS-BU2']);
  });
});
