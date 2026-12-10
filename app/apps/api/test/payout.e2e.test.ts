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
import { importDemoFacts, seedDemo } from '../src/seed/demo-seed';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const r2 = (n: number) => Math.round(n * 100) / 100;

describe('M5 下：员工提成明细下钻、申诉、发放批次审批与导出', () => {
  let app: INestApplication;
  type H = { Authorization: string };
  let admin: H, zhang: H, zhou: H;
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  const golden = parseCsvText(readFileSync(join(DEMO, '10_预期结果_提成与奖金汇总.csv'), 'utf8'))
    .slice(1)
    .filter((r) => r.length > 1);
  let appealId = 0;
  let payoutId = 0;

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    const pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await pool.end();
    admin = await login('admin', 'pw-test');
    await request(server()).post('/api/org/employees/E102/account').set(admin).send({ username: 'zhang', password: 'zhang-pw-123' }).expect(201);
    await request(server()).post('/api/org/employees/E001/account').set(admin).send({ username: 'zhou', password: 'zhou-pw-123' }).expect(201);
    zhang = await login('zhang', 'zhang-pw-123');
    zhou = await login('zhou', 'zhou-pw-123');
    await request(server()).post('/api/incentive/runs').set(admin).send({ period: '2026-09' }).expect(201);
  });

  after(async () => {
    await app?.close();
  });

  it('下钻：本人结果 → 计算轨迹 → 归属明细 → 销售明细行；看不到他人', async () => {
    const d = (await request(server()).get('/api/incentive/detail?period=2026-09&empNo=E102').set(zhang).expect(200)).body;
    assert.equal(d.isSelf, true);
    assert.equal(d.results.length, 1);
    assert.equal(d.results[0].schemeCode, 'DEMO-OPS-01');
    assert.ok(d.results[0].trace.length > 0);
    assert.ok(d.attribution.length > 0, '核算时自动补算业绩归属');
    const line = d.attribution[0];
    assert.ok(line.salesRowId);
    const row = (await request(server()).get(`/api/incentive/detail/sales-row?period=2026-09&empNo=E102&rowId=${line.salesRowId}`).set(zhang).expect(200)).body;
    assert.equal(row.id, line.salesRowId);
    assert.ok(Object.keys(row.dims).length > 0 && Object.keys(row.values).length > 0);
    await request(server()).get('/api/incentive/detail?period=2026-09&empNo=E103').set(zhang).expect(403);
    // 不在本人归属内的行不能看
    const other = (await request(server()).get('/api/incentive/detail?period=2026-09&empNo=E202').set(admin).expect(200)).body;
    const mine = new Set(d.attribution.map((l: { salesRowId: number }) => l.salesRowId));
    const foreign = other.attribution.find((l: { salesRowId: number }) => !mine.has(l.salesRowId));
    if (foreign) await request(server()).get(`/api/incentive/detail/sales-row?period=2026-09&empNo=E102&rowId=${foreign.salesRowId}`).set(zhang).expect(403);
  });

  it('申诉：本人发起；未处理时不能确认；处理人不能是申诉人，改判须给调整金额', async () => {
    const d = (await request(server()).get('/api/incentive/detail?period=2026-09&empNo=E102').set(zhang).expect(200)).body;
    const resultId = d.results[0].id;
    await request(server()).post(`/api/incentive/results/${resultId}/appeal`).set(zhang).send({ reason: '' }).expect(400);
    appealId = (await request(server()).post(`/api/incentive/results/${resultId}/appeal`).set(zhang).send({ reason: '9 月 B0DEMO 退货被重复扣减' }).expect(201)).body.id;
    // 他人的结果不能申诉
    const e103 = (await request(server()).get('/api/incentive/results?period=2026-09&empNo=E103').set(admin).expect(200)).body.rows[0];
    await request(server()).post(`/api/incentive/results/${e103.id}/appeal`).set(zhang).send({ reason: 'x' }).expect(403);

    const run = (await request(server()).get('/api/incentive/runs?period=2026-09').set(admin).expect(200)).body[0];
    const blocked = await request(server()).post(`/api/incentive/runs/${run.id}/confirm`).set(zhou).expect(400);
    assert.match(blocked.body.message, /申诉/);

    await request(server()).post(`/api/incentive/appeals/${appealId}/resolve`).set(zhang).send({ accept: true, adjustment: 50, note: 'x' }).expect(403);
    await request(server()).post(`/api/incentive/appeals/${appealId}/resolve`).set(admin).send({ accept: true, adjustment: 0, note: '改判' }).expect(400);
    const ok = (await request(server()).post(`/api/incentive/appeals/${appealId}/resolve`).set(admin).send({ accept: true, adjustment: 50, note: '核实重复扣减，补发' }).expect(201)).body;
    assert.equal(ok.status, 'accepted');
    const list = (await request(server()).get('/api/incentive/appeals?period=2026-09').set(admin).expect(200)).body;
    assert.equal(list[0].adjustment, 50);

    await request(server()).post(`/api/incentive/payouts`).set(admin).send({ period: '2026-09' }).expect(400); // 未确认
    await request(server()).post(`/api/incentive/runs/${run.id}/confirm`).set(zhou).expect(201);
  });

  it('发放批次 = 当期发放 + 到期递延 + 申诉调整；编制人 ≠ 审批人；导出 XLSX', async () => {
    const sept = golden.filter((r) => r[0] === '2026-09');
    const current = r2(sept.reduce((s, r) => s + Number(r[14]), 0));
    const due = r2(sept.filter((r) => r[16].startsWith('2026-09-30')).reduce((s, r) => s + Number(r[15]), 0));
    assert.equal(due, 5334.8);

    await request(server()).post('/api/incentive/payouts').set(zhang).send({ period: '2026-09' }).expect(403);
    const p = (await request(server()).post('/api/incentive/payouts').set(admin).send({ period: '2026-09' }).expect(201)).body;
    payoutId = p.id;
    assert.equal(p.totals.current, current);
    assert.equal(p.totals.deferredRelease, due);
    assert.equal(p.totals.adjustment, 50);
    assert.equal(p.totals.total, r2(current + due + 50));
    await request(server()).post('/api/incentive/payouts').set(admin).send({ period: '2026-09' }).expect(400); // 每期一个有效批次

    await request(server()).post(`/api/incentive/payouts/${payoutId}/paid`).set(admin).expect(400); // 未审批
    await request(server()).post(`/api/incentive/payouts/${payoutId}/approve`).set(admin).expect(403); // 编制人自批
    await request(server()).post(`/api/incentive/payouts/${payoutId}/approve`).set(zhou).expect(201);
    await request(server()).post(`/api/incentive/payouts/${payoutId}/paid`).set(admin).expect(201);
    const list = (await request(server()).get('/api/incentive/payouts?period=2026-09').set(admin).expect(200)).body;
    assert.equal(list[0].status, 'paid');
    assert.equal(list[0].approvedBy, '周总监');

    const lines = (await request(server()).get(`/api/incentive/payouts/${payoutId}/lines`).set(admin).expect(200)).body;
    const zl = lines.filter((l: { empNo: string }) => l.empNo === 'E102');
    assert.deepEqual(zl.map((l: { kind: string; amount: number }) => [l.kind, l.amount]).sort(), [['adjustment', 50], ['current', 1215.09], ['deferred_release', 265.13]]);

    const res = await request(server())
      .get(`/api/incentive/payouts/${payoutId}/export`)
      .set(admin)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    assert.match(res.headers['content-type'], /spreadsheetml/);
    assert.match(res.headers['content-disposition'], /filename\*=UTF-8''/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body);
    assert.deepEqual(wb.worksheets.map((w) => w.name), ['按人汇总', '明细']);
    const sum = wb.getWorksheet('按人汇总')!;
    const last = sum.getRow(sum.rowCount);
    assert.equal(last.getCell(1).value, '合计');
    assert.equal(last.getCell(7).value, r2(current + due + 50));
  });

  it('下月批次不重复释放已发放的递延与调整', async () => {
    await request(server()).post('/api/incentive/runs').set(admin).send({ period: '2026-10' }).expect(201);
    const run = (await request(server()).get('/api/incentive/runs?period=2026-10').set(admin).expect(200)).body[0];
    await request(server()).post(`/api/incentive/runs/${run.id}/confirm`).set(zhou).expect(201);
    const p = (await request(server()).post('/api/incentive/payouts').set(admin).send({ period: '2026-10' }).expect(201)).body;
    const lines = (await request(server()).get(`/api/incentive/payouts/${p.id}/lines`).set(admin).expect(200)).body as { sourcePeriod: string; kind: string }[];
    assert.equal(lines.filter((l) => l.sourcePeriod === '2026-09').length, 0);
    assert.equal(p.totals.adjustment, 0);
    const oct = golden.filter((r) => r[0] === '2026-10');
    assert.equal(p.totals.current, r2(oct.reduce((s, r) => s + Number(r[14]), 0)));
    assert.equal(p.totals.deferredRelease, r2(oct.filter((r) => r[16].startsWith('2026-10-31')).reduce((s, r) => s + Number(r[15]), 0)));
    // 作废后可重新编制
    await request(server()).post(`/api/incentive/payouts/${p.id}/cancel`).set(admin).expect(201);
    await request(server()).post('/api/incentive/payouts').set(admin).send({ period: '2026-10' }).expect(201);
  });
});
