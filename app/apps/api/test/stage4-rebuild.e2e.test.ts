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
import { importDemoFacts, importStage2Demo, importStage3aDemo, importStage3cDemo, importStage4aDemo, seedDemo } from '../src/seed/demo-seed';
import { economicsImporter } from '../src/l2/sales/economics.importer';
import { readTable } from '../src/platform/ingest/parse';
import { DEFAULT_SALES_REBUILD, validateSalesRebuild } from '../src/l2/finance/rebuild.config';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE = join(REPO, 'app/seed/demo');

describe('SP-API S4：Data Kiosk 经济数据、订单报告、结算 / 发货口径销售明细重建', () => {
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
    assert.deepEqual(validateSalesRebuild({ ...DEFAULT_SALES_REBUILD, shipping: undefined }), [], '旧版参数没有 shipping 也有效');
    const bs = validateSalesRebuild({ ...DEFAULT_SALES_REBUILD, shipping: { per_sales: ['销量'], per_unit: ['平台费'], per_afn_unit: ['平台费'], rate_days: 3 } });
    assert.equal(bs.length, 3, JSON.stringify(bs));
  });

  it('订单报告导入：一行一个订单商品行，按下单日归期；配送方式归为 AFN / MFN；不存收货城市与邮编', async () => {
    const st = (await pool.query(
      `SELECT shop, count(*)::int AS n, count(*) FILTER (WHERE fulfillment = 'MFN')::int AS mfn, count(*) FILTER (WHERE order_status = 'Pending')::int AS pending,
              count(*) FILTER (WHERE order_status = 'Cancelled')::int AS cancelled FROM l2_sales.orders WHERE active GROUP BY 1 ORDER BY 1`,
    )).rows;
    const lines = (f: string) => readFileSync(join(STAGE, f), 'utf8').trim().split('\n').length - 1;
    assert.deepEqual(st, [
      { shop: '灯具店-US', n: lines('orders_lights_2026-11.txt'), mfn: 4, pending: 18, cancelled: 6 },
      { shop: '玩具店-US', n: lines('orders_toys_2026-11.txt'), mfn: 0, pending: 18, cancelled: 6 },
    ]);
    const cols = (await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'l2_sales' AND table_name = 'orders'`)).rows.map((r) => r.column_name);
    for (const c of ['ship_city', 'ship_state', 'ship_postal_code', 'buyer_email', 'buyer_name']) assert.ok(!cols.includes(c), c);
    const imp = (await get(admin, '/api/ingest/importers')).importers.find((i: { code: string }) => i.code === 'sp_orders');
    assert.ok(imp.expectedHeaders.includes('order-item-id'));
  });

  it('发货口径重建：销量与销售额取 FBA 发货 + 自发货订单，平台费 / FBA 发货费按结算费率估算，退款与账户级费用同结算口径', async () => {
    await importStage2Demo(pool, STAGE, () => undefined); // 现有发货口径销售明细（领星格式 Demo）
    await request(server()).get('/api/finance/sales-rebuild?caliber=bad').set(hua).expect(400);
    const sp = await get(hua, '/api/finance/sales-rebuild?period=2026-11&caliber=shipping');
    const st = await get(hua, '/api/finance/sales-rebuild?period=2026-11');
    assert.equal(sp.caliber, 'shipping');
    assert.ok(sp.periods.includes('2026-10'), '发货口径的月份也包括只有发货数据的月份');
    const shipped = (await pool.query(`SELECT shop, sum(quantity)::int AS q FROM l2_finance.shipments WHERE active AND period = '2026-11' GROUP BY 1 ORDER BY 1`)).rows;
    const mfn = (await pool.query(`SELECT coalesce(sum(quantity), 0)::int AS q FROM l2_sales.orders WHERE active AND period = '2026-11' AND fulfillment = 'MFN' AND order_status = 'Shipped'`)).rows[0].q;
    assert.deepEqual(
      sp.shipping.sources.map((x: { shop: string; afnSource: string; afnUnits: number; mfnUnits: number }) => [x.shop, x.afnSource, x.afnUnits, x.mfnUnits]),
      [['灯具店-US', 'shipments', shipped[0].q, mfn], ['玩具店-US', 'shipments', shipped[1].q, 0]],
    );
    type R = { shop: string; msku: string; date: string; values: Record<string, number> };
    const rowsSp: R[] = await get(hua, '/api/finance/sales-rebuild/rows?period=2026-11&caliber=shipping');
    const rowsSt: R[] = await get(hua, '/api/finance/sales-rebuild/rows?period=2026-11');
    const sum = (rows: R[], shop: string, h: string) => rows.filter((r) => r.shop === shop).reduce((t, r) => t + r.values[h], 0);
    assert.equal(sum(rowsSp, '玩具店-US', '销量'), shipped[1].q);
    assert.equal(sum(rowsSp, '灯具店-US', '销量'), shipped[0].q + mfn);
    const one = (rows: R[], msku: string) => rows.find((r) => r.msku === msku)!;
    const [{ sales }] = (await pool.query(`SELECT sum(item_price)::float8 AS sales FROM l2_finance.shipments WHERE active AND period = '2026-11' AND msku = 'T01-A-US'`)).rows;
    const a = one(rowsSp, 'T01-A-US');
    const b = one(rowsSt, 'T01-A-US');
    assert.ok(Math.abs(a.values['销售额'] - sales * 7.1) < 0.01);
    // 费率与结算口径一致（近 90 天只有 11 月结算）
    assert.ok(Math.abs(a.values['平台费'] / a.values['销售额'] - b.values['平台费'] / b.values['销售额']) < 1e-4);
    assert.ok(Math.abs(a.values['FBA发货费'] / a.values['销量'] - b.values['FBA发货费'] / b.values['销量']) < 0.01);
    assert.equal(a.values['退款金额'], b.values['退款金额']);
    assert.equal(a.values['采购成本'], Math.round(-a.values['销量'] * a.values['采购单价'] * 100) / 100);
    // 自发货 MSKU 不估 FBA 发货费
    assert.equal(one(rowsSp, 'L09-X-US').values['FBA发货费'], 0);
    assert.ok(one(rowsSp, 'L09-X-US').values['平台费'] < 0);
    const col = (d: { columns: Col[] }, h: string) => d.columns.find((c) => c.column === h)!.rebuilt;
    for (const h of ['退款金额', '月仓储', '广告费', '长期仓储']) assert.ok(Math.abs(col(sp, h) - col(st, h)) < 0.05, h);
    assert.ok(col(sp, '销量') !== col(st, '销量'));
    assert.deepEqual(sp.shipping.orderStatus.map((o: { shop: string; pending: number; cancelled: number }) => [o.shop, o.pending, o.cancelled]), [['灯具店-US', 18, 6], ['玩具店-US', 18, 6]]);
    const fee = sp.shipping.rates.find((r: { shop: string; item: string }) => r.shop === '玩具店-US' && r.item === '平台费');
    assert.equal(fee.basis, '占销售额');
    assert.ok(fee.rate < -0.1 && fee.rate > -0.2);
    // 对照的是现有发货口径
    const [{ n }] = (await pool.query(`SELECT count(*)::int AS n FROM l2_sales.sales_rows WHERE active AND scope = 'shipping' AND period = '2026-11'`)).rows;
    assert.equal(sp.summary.currentRows, n);
  });

  it('发货口径：店铺没有 FBA 发货报告时，亚马逊配送退回订单报告里已发货的订单（下单日）并提示', async () => {
    await pool.query(`UPDATE l2_finance.shipments SET active = false WHERE shop = '灯具店-US'`);
    try {
      const sp = await get(hua, '/api/finance/sales-rebuild?period=2026-11&caliber=shipping');
      const lights = sp.shipping.sources.find((x: { shop: string }) => x.shop === '灯具店-US');
      const [{ q }] = (await pool.query(
        `SELECT sum(quantity)::int AS q FROM l2_sales.orders WHERE active AND shop = '灯具店-US' AND period = '2026-11' AND fulfillment = 'AFN' AND order_status = 'Shipped'`,
      )).rows;
      assert.deepEqual([lights.afnSource, lights.afnUnits], ['orders', q]);
      assert.ok(sp.warnings.some((w: string) => /灯具店-US 本月没有 FBA 发货报告/.test(w)));
    } finally {
      await pool.query(`UPDATE l2_finance.shipments SET active = true WHERE shop = '灯具店-US'`);
    }
  });

  it('发货口径发布：只替换发货口径，结算口径不动；导出文件名带口径', async () => {
    const stBefore = (await pool.query(`SELECT count(*)::int AS n FROM l2_sales.sales_rows WHERE active AND scope = '' AND period = '2026-11'`)).rows[0].n;
    const out = (await request(server()).post('/api/finance/sales-rebuild/publish').set(hua).send({ period: '2026-11', caliber: 'shipping' }).expect(201)).body;
    assert.equal(out.caliber, 'shipping');
    const [b] = (await pool.query(`SELECT importer, label FROM platform_ingest.batches WHERE id = $1`, [out.batchId])).rows;
    assert.deepEqual(b, { importer: 'sales_detail_shipping', label: 'SP-API 重建 发货口径 2026-11' });
    const [{ sp, st }] = (await pool.query(
      `SELECT count(*) FILTER (WHERE scope = 'shipping')::int AS sp, count(*) FILTER (WHERE scope = '')::int AS st FROM l2_sales.sales_rows WHERE active AND period = '2026-11'`,
    )).rows;
    assert.deepEqual([sp, st], [out.rebuilt + out.kept, stBefore]);
    const d = await get(hua, '/api/finance/sales-rebuild?period=2026-11&caliber=shipping');
    assert.equal(d.summary.parentDiffs, 0);
    const res = await request(server()).get('/api/finance/sales-rebuild/export?period=2026-11&caliber=shipping').set(hua).expect(200);
    assert.match(decodeURIComponent(String(res.headers['content-disposition'])), /发货口径_2026-11\.xlsx/);
    await request(server()).post(`/api/ingest/batches/${out.batchId}/rollback`).set(admin).expect(201);
  });

  it('订单状态更新：同一订单商品行按“替换”导入覆盖旧状态', async () => {
    const text = readFileSync(join(STAGE, 'orders_lights_2026-11.txt'), 'utf8');
    const lines = text.trim().split('\n');
    const hdr = lines[0].split('\t');
    const i = lines.findIndex((l) => l.split('\t')[hdr.indexOf('order-status')] === 'Pending');
    const cells = lines[i].split('\t');
    cells[hdr.indexOf('order-status')] = 'Shipped';
    cells[hdr.indexOf('item-status')] = 'Shipped';
    const order = cells[0];
    const content = Buffer.from([lines[0], cells.join('\t')].join('\n')).toString('base64');
    await request(server()).post('/api/ingest/batches').set(admin).send({ importer: 'sp_orders', fileName: 'orders_update.txt', content, label: '灯具店-US', mode: 'replace' }).expect(201);
    const rows = (await pool.query(`SELECT order_status, active FROM l2_sales.orders WHERE shop = '灯具店-US' AND order_id = $1 ORDER BY id`, [order])).rows;
    assert.deepEqual(rows, [{ order_status: 'Pending', active: false }, { order_status: 'Shipped', active: true }]);
  });
});
