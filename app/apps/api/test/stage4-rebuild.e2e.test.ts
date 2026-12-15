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
import { importDemoFacts, importStage3aDemo, importStage3cDemo, importStage4aDemo, seedDemo } from '../src/seed/demo-seed';
import { economicsImporter } from '../src/l2/sales/economics.importer';
import { readTable } from '../src/platform/ingest/parse';
import { DEFAULT_SALES_REBUILD, validateSalesRebuild } from '../src/l2/finance/rebuild.config';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE = join(REPO, 'app/seed/demo');

describe('SP-API S4（上）：Data Kiosk 经济数据、结算口径销售明细重建', () => {
  let app: INestApplication;
  let pool: Pool;
  type H = { Authorization: string };
  let admin: H, hua: H, chen: H;
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  const account = async (empNo: string, username: string) => {
    await request(server()).post(`/api/org/employees/${empNo}/account`).set(admin).send({ username, password: `${username}-pw-123` }).expect(201);
    return login(username, `${username}-pw-123`);
  };
  const get = async (h: H, path: string) => (await request(server()).get(path).set(h).expect(200)).body;
  type Col = { column: string; rebuilt: number; current: number; diff: number; ok: boolean };

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await importStage3aDemo(pool, STAGE, () => undefined);
    await importStage3cDemo(pool, STAGE, () => undefined);
    await importStage4aDemo(pool, STAGE, () => undefined);
    admin = await login('admin', 'pw-test');
    hua = await account('E951', 'hua');
    chen = await account('E201', 'chen');
  });

  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('经济数据导入：JSON Lines 按 MSKU × 月，费用 / 广告按类型合计；GraphQL 响应外壳也能读；缺店铺标签报错', async () => {
    const rows = (await pool.query(`SELECT shop, msku, start_date::text AS f, end_date::text AS t, units_ordered::float8 AS u, fees, ads, ad_total::float8 AS ad FROM l2_sales.economics WHERE active ORDER BY shop, msku`)).rows;
    assert.equal(rows.length, 12);
    const t01 = rows.find((r) => r.msku === 'T01-A-US')!;
    assert.deepEqual([t01.shop, t01.f, t01.t, t01.u], ['玩具店-US', '2026-11-01', '2026-11-30', 2896]);
    assert.ok(t01.fees.some((f: { type: string }) => f.type === 'Monthly inventory storage fee'));
    assert.equal(t01.ad, Math.round((32883.98 / 7.1) * 100) / 100);
    const aoa = await readTable('x.json', Buffer.from(JSON.stringify({ data: { analytics_economics_2024_03_15: { economics: [{ startDate: '2026-11-01', endDate: '2026-11-30', msku: 'A', sales: { orderedProductSales: { amount: 10, currencyCode: 'USD' } }, fees: [{ feeTypeName: 'Referral fee', charge: { aggregatedDetail: { amount: { amount: 1.5, currencyCode: 'USD' } } } }] }] } } })));
    const p = economicsImporter.parse(aoa, { label: 'S' });
    assert.equal(p.rows.length, 1);
    assert.equal(p.rows[0].values[14], JSON.stringify([{ type: 'Referral fee', amount: 1.5 }]));
    assert.match(economicsImporter.parse(aoa, { label: '' }).fatal!, /店铺/);
    await assert.rejects(readTable('x.jsonl', Buffer.from('{"a":1}\nnot json')), /第 2 行/);
  });

  it('11 月重建：与 04 号销售明细逐列对照，只剩预设的差异（未匹配 MSKU、在途退款）；账户级费用按经济数据分摊；交接按日拆行', async () => {
    const d = await get(hua, '/api/finance/sales-rebuild?period=2026-11');
    assert.deepEqual(d.shops, ['灯具店-US', '玩具店-US']);
    const bad = (d.columns as Col[]).filter((c) => !c.ok).map((c) => c.column);
    assert.deepEqual(bad, ['销量', '退款金额', '退款量', '毛利']);
    const col = (h: string) => (d.columns as Col[]).find((c) => c.column === h)!;
    // 账户级费用（广告、月仓储……）合计与 04 号一致
    for (const h of ['广告费', '月仓储', '长期仓储', '入库配置费', '采购成本', '站外测评']) assert.ok(col(h).ok, h);
    assert.equal(col('销量').diff, 24, '未匹配 MSKU L09-X-US 的 24 件');
    const parents = d.parents as { parentName: string; cells: Col[]; diffs: number }[];
    for (const name of ['儿童液晶写字板', '儿童玩具手机', '磁性画板', '星空投影灯']) assert.equal(parents.find((p) => p.parentName === name)!.diffs, 0, name);
    assert.ok(d.allocations.filter((a: { item: string }) => ['月仓储', '广告费'].includes(a.item)).every((a: { driver: string }) => a.driver === 'economics'));
    assert.ok(d.warnings.some((w: string) => /L09-X-US/.test(w)));
    assert.deepEqual(d.costs.find((c: { msku: string }) => c.msku === 'T01-A-US'), { shop: '玩具店-US', msku: 'T01-A-US', purchase: 22.72, purchaseSource: 'fba_stock', firstleg: 7.81, firstlegSource: 'fba_stock' });
    const l03 = (await get(hua, '/api/finance/sales-rebuild/rows?period=2026-11&parent=B0LGTL0300')) as { msku: string; date: string; owner: string; values: Record<string, number> }[];
    assert.deepEqual(l03.map((r) => [r.msku, r.date, r.owner]), [
      ['L03-A-US', '2026-11-01~2026-11-15', '赵六'],
      ['L03-A-US', '2026-11-16~2026-11-30', '孙七'],
      ['L03-B-US', '2026-11-01~2026-11-15', '赵六'],
      ['L03-B-US', '2026-11-16~2026-11-30', '孙七'],
    ]);
    const r = l03[0].values;
    const money = Object.entries(r).filter(([h]) => !['销量', '退款量', '补（换）货量', '多渠道销量', '采购单价', '头程单价', '毛利'].includes(h));
    assert.ok(Math.abs(money.reduce((t, [, v]) => t + v, 0) - r['毛利']) < 0.02, '毛利 = 各金额列之和');
    assert.equal(r['采购成本'], Math.round(-r['销量'] * r['采购单价'] * 100) / 100);
    await request(server()).get('/api/finance/sales-rebuild').set(chen).expect(403);
  });

  it('没有经济数据时：仓储按销量分摊，父 ASIN 层出现分摊差异，店铺合计不变', async () => {
    await pool.query(`UPDATE l2_sales.economics SET active = false`);
    const d = await get(hua, '/api/finance/sales-rebuild?period=2026-11');
    assert.equal(d.allocations.find((a: { shop: string; item: string }) => a.shop === '玩具店-US' && a.item === '月仓储').driver, 'units');
    assert.ok(d.summary.parentDiffs > 11);
    assert.ok((d.columns as Col[]).find((c) => c.column === '月仓储')!.ok);
    await pool.query(`UPDATE l2_sales.economics SET active = true`);
  });

  it('发布：重建行 + 其他店铺沿用，隔离写入本月结算口径（批次可回滚）；需要发布权限', async () => {
    // 另一家店铺（没有结算数据）的销售明细行：发布时原样沿用
    const header = (await get(admin, '/api/ingest/importers')).importers.find((i: { code: string }) => i.code === 'sales_detail').expectedHeaders as string[];
    const extra = header.map((h) => ({ 国家: '美国', 日期: '2026-11-01~2026-11-30', MSKU: 'Z1', 店铺: '测试店-US', 父品名汇总: '测试', Listing负责人: '张三', 销量: 5, 销售额: 100, 毛利: 30 } as Record<string, unknown>)[h] ?? '');
    await request(server()).post('/api/ingest/batches').set(admin).send({ importer: 'sales_detail', fileName: 'x.csv', content: Buffer.from([header, extra].map((r) => r.join(',')).join('\n')).toString('base64'), label: 'x', mode: 'merge' }).expect(201);
    const before = (await pool.query(`SELECT count(*)::int AS n FROM l2_sales.sales_rows WHERE active AND scope = '' AND period = '2026-11'`)).rows[0].n;
    assert.equal(before, 15);
    await request(server()).post('/api/finance/sales-rebuild/publish').set(chen).send({ period: '2026-11' }).expect(403);
    const out = (await request(server()).post('/api/finance/sales-rebuild/publish').set(hua).send({ period: '2026-11' }).expect(201)).body;
    assert.deepEqual([out.rebuilt, out.kept, out.stats.deactivated], [15, 1, 15]);
    const now = (await pool.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE shop = '测试店-US')::int AS kept FROM l2_sales.sales_rows WHERE active AND scope = '' AND period = '2026-11'`)).rows[0];
    assert.deepEqual(now, { n: 16, kept: 1 });
    // 发布后再对照：完全一致
    const d = await get(hua, '/api/finance/sales-rebuild?period=2026-11');
    assert.equal(d.summary.columnDiffs, 0);
    assert.equal(d.summary.parentDiffs, 0);
    const [audit] = (await pool.query(`SELECT detail FROM platform_audit.audit_log WHERE action = 'sales.rebuild_published'`)).rows;
    assert.equal(audit.detail.rebuilt, 15);
    // 回滚恢复原来的行
    await request(server()).post(`/api/ingest/batches/${out.batchId}/rollback`).set(admin).expect(201);
    const back = (await pool.query(`SELECT count(*)::int AS n FROM l2_sales.sales_rows WHERE active AND scope = '' AND period = '2026-11'`)).rows[0].n;
    assert.equal(back, 15);
    await request(server()).post('/api/finance/sales-rebuild/publish').set(hua).send({ period: '2025-01' }).expect(400);
  });

  it('导出 XLSX；参数校验', async () => {
    const res = await request(server()).get('/api/finance/sales-rebuild/export?period=2026-11').set(hua).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    const aoa = await readTable('x.xlsx', res.body as Buffer);
    assert.equal(aoa[0].length, 42);
    assert.equal(aoa.length, 16);
    assert.deepEqual(validateSalesRebuild(DEFAULT_SALES_REBUILD), []);
    const bad = validateSalesRebuild({ ...DEFAULT_SALES_REBUILD, allocation: [{ item: '不存在', drivers: ['x'] }], carry_columns: ['毛利'], cost_sources: ['erp'], owner_role: '' });
    assert.equal(bad.length, 5);
    assert.ok(readFileSync(join(STAGE, 'sp_economics_toys_2026-11.jsonl'), 'utf8').split('\n').filter(Boolean).length === 6);
  });
});
