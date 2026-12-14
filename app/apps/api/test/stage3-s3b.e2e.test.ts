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
import { importDemoFacts, importStage3aDemo, importStage3dDemo, importStage3fDemo, seedDemo } from '../src/seed/demo-seed';
import { reasonGroup } from '../src/l2/finance/reimbursement.service';
import { validateListingSettings } from '../src/l2/listing/listing.config';
import { validateSettlementSettings, DEFAULT_SETTLEMENT_SETTINGS } from '../src/l2/finance/settlement.logic';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE = join(REPO, 'app/seed/demo');

const b64 = (rows: (string | number)[][]) => Buffer.from(rows.map((r) => r.join('\t')).join('\n')).toString('base64');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 上海时区的今天往前 n 天（YYYY-MM-DD） */
const ago = (n: number) => new Date(Date.now() + 8 * 3600_000 - n * 86400_000).toISOString().slice(0, 10);
const pst = (d: string) => `${MON[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}, ${d.slice(0, 4)} 12:00:00 PM PST`;

const TXN_HEADER = [
  'date/time', 'settlement id', 'type', 'order id', 'sku', 'description', 'quantity', 'marketplace', 'account type', 'fulfillment', 'order city', 'order state',
  'order postal', 'tax collection model', 'product sales', 'product sales tax', 'shipping credits', 'shipping credits tax', 'gift wrap credits', 'giftwrap credits tax',
  'Regulatory Fee', 'Tax On Regulatory Fee', 'promotional rebates', 'promotional rebates tax', 'marketplace withheld tax', 'selling fees', 'fba fees',
  'other transaction fees', 'other', 'total',
];
const txn = (day: string, type: string, order: string, sku: string, desc: string, qty: number, sales: number, other: number, fulfillment = 'Amazon') => {
  const r: Record<string, string | number> = { 'date/time': pst(day), 'settlement id': '99900001', type, 'order id': order, sku, description: desc, quantity: qty, marketplace: 'amazon.com', 'account type': 'Standard Orders', fulfillment, 'product sales': sales, other, total: sales + other };
  return TXN_HEADER.map((h) => r[h] ?? 0);
};
const RET_HEADER = ['return-date', 'order-id', 'sku', 'asin', 'fnsku', 'product-name', 'quantity', 'fulfillment-center-id', 'detailed-disposition', 'reason', 'status', 'license-plate-number', 'customer-comments'];
const REIMB_HEADER = [
  'approval-date', 'reimbursement-id', 'case-id', 'amazon-order-id', 'reason', 'sku', 'fnsku', 'asin', 'product-name', 'condition', 'currency-unit',
  'amount-per-unit', 'amount-total', 'quantity-reimbursed-cash', 'quantity-reimbursed-inventory', 'quantity-reimbursed-total', 'original-reimbursement-id', 'original-reimbursement-type',
];

describe('阶段 3 S3 收尾：FBA 赔偿进结算中心、Listing 变更日志', () => {
  let app: INestApplication;
  let pool: Pool;
  type H = { Authorization: string };
  let admin: H, hua: H, chen: H, zhang: H, lv: H;
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  const account = async (empNo: string, username: string) => {
    await request(server()).post(`/api/org/employees/${empNo}/account`).set(admin).send({ username, password: `${username}-pw-123` }).expect(201);
    return login(username, `${username}-pw-123`);
  };
  const get = async (h: H, path: string) => (await request(server()).get(path).set(h).expect(200)).body;
  const upload = async (importer: string, fileName: string, content: string, label: string) =>
    (await request(server()).post('/api/ingest/batches').set(admin).send({ importer, fileName, content, label, mode: 'merge' }).expect(201)).body;
  const todos = async (h: H, kind: string) => {
    const d = await get(h, '/api/todos');
    return ((d.items ?? d) as { kind: string; title: string; route: string }[]).filter((x) => x.kind === kind);
  };

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await importStage3aDemo(pool, STAGE, () => undefined);
    await importStage3dDemo(pool, STAGE, () => undefined);
    await importStage3fDemo(pool, STAGE, () => undefined);
    admin = await login('admin', 'pw-test');
    hua = await account('E951', 'hua');
    chen = await account('E201', 'chen');
    zhang = await account('E102', 'zhang');
    lv = await account('E101', 'lvmg');
  });

  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('赔偿报告导入：原因、现金 / 补库存件数、冲回负金额；原因归类', async () => {
    const rows = (await pool.query(`SELECT shop, reason, msku, amount_total::float8 AS amt, qty_cash, qty_inventory, qty_total, original_id, period FROM l2_finance.reimbursements WHERE active ORDER BY approval_at`)).rows;
    assert.equal(rows.length, 8);
    const rev = rows.find((r) => r.reason === 'Reimbursement_Reversal')!;
    assert.deepEqual([rev.amt, rev.qty_cash, rev.original_id], [-14.6, 1, '5203216990']);
    const inv = rows.find((r) => r.reason === 'Damaged_Warehouse')!;
    assert.deepEqual([inv.amt, inv.qty_cash, inv.qty_inventory, inv.qty_total], [0, 0, 3, 3]);
    assert.equal(reasonGroup('Lost_Inbound'), '入库丢失 / 损坏');
    assert.equal(reasonGroup('CustomerReturn'), '买家退货未退回 / 退回损坏');
    assert.equal(reasonGroup('Reimbursement_Reversal'), '冲回');
  });

  it('11 月：3 笔现金赔偿与结算交易对上（金额、MSKU、过账日 +1 天），批准晚于结算截止的待结算；10 月入库丢失在结算里找不到', async () => {
    const nov = await get(hua, '/api/finance/settlement/reimbursements?period=2026-11');
    assert.deepEqual(nov.periods, ['2026-11', '2026-10']);
    const r = nov.reconcile;
    assert.deepEqual([r.summary.lines, r.summary.matched, r.summary.pending, r.summary.missing, r.summary.orphans], [5, 3, 2, 0, 0]);
    const m = r.lines.filter((x: { status: string }) => x.status === 'matched').map((x: { msku: string; amount: number; lagDays: number }) => [x.msku, x.amount, x.lagDays]);
    assert.deepEqual(m.sort(), [['L02-B-US', 39.75, 1], ['L03-B-US', 5.33, 1], ['T01-A-US', 113.52, 1]]);
    const toys = nov.shops.find((s: { shop: string }) => s.shop === '玩具店-US');
    assert.deepEqual([toys.lines, toys.amount, toys.qtyCash, toys.qtyInventory], [4, 125.92, 3, 4]);
    // 汇率 7.10（结算对账参数）
    assert.equal(toys.amountCny, Math.round(125.92 * 7.1 * 100) / 100);
    assert.ok(nov.reasons.some((g: { group: string; qtyInventory: number }) => g.group === '仓内损坏' && g.qtyInventory === 3));
    const oct = await get(hua, '/api/finance/settlement/reimbursements?period=2026-10');
    assert.deepEqual([oct.reconcile.summary.missing, oct.reconcile.lines[0].msku], [1, 'L01-A-US']);
    const lines = await get(hua, '/api/finance/settlement/reimbursements/lines?period=2026-11&group=%E4%BB%93%E5%86%85%E4%B8%A2%E5%A4%B1');
    assert.equal(lines.length, 4);
    // 结算里有、赔偿报告里没有 → 单列
    await pool.query(`UPDATE l2_finance.reimbursements SET active = false WHERE reimbursement_id = '5203217003'`);
    const o = (await get(hua, '/api/finance/settlement/reimbursements?period=2026-11')).reconcile;
    assert.deepEqual([o.summary.orphans, o.orphans[0].msku, o.orphans[0].amount], [1, 'L03-B-US', 5.33]);
    await pool.query(`UPDATE l2_finance.reimbursements SET active = true WHERE reimbursement_id = '5203217003'`);
    // 权限：运营看不到结算中心
    await request(server()).get('/api/finance/settlement/reimbursements').set(zhang).expect(403);
  });

  it('待索赔线索：退款满 60 天未退货也未赔偿 → 可申请；不足 60 天观察中；超 120 天过期；退货数据不全的店铺不出线索；财务待办', async () => {
    // Demo 店铺的退货订单号与结算退款对不上 → 视为退货数据不全
    const demo = await get(hua, '/api/finance/settlement/reimbursements/leads');
    assert.ok(demo.shops.every((s: { usable: boolean; matured: number }) => !s.usable && s.matured >= 10));
    assert.equal(demo.total, 0);
    // 测试店：13 笔 FBA 退款，满 30 天的 12 笔里 8 笔有退货（67%）
    const shop = '测试店-US';
    const refunds: [string, number, boolean][] = [];
    for (let i = 0; i < 8; i++) refunds.push([`111-0000000-10000${i}`, 31 + i, true]);
    refunds.push(['111-0000000-200001', 70, false], ['111-0000000-200002', 100, false], ['111-0000000-200003', 150, false], ['111-0000000-200004', 45, false], ['111-0000000-200005', 10, false]);
    // 一笔自发货退款不算（只看 FBA）
    const txns = [TXN_HEADER, ...refunds.map(([o, a]) => txn(ago(a), 'Refund', o, 'T01-A-US', '儿童液晶写字板', 1, -19.99, 0)), txn(ago(80), 'Refund', '111-0000000-300001', 'T01-A-US', 'x', 1, -9.99, 0, 'Seller')];
    await upload('settlement_txn', 'txn.csv', Buffer.from(txns.map((r) => r.map((x) => `"${x}"`).join(',')).join('\n')).toString('base64'), shop);
    const rets = [RET_HEADER, ...refunds.filter((x) => x[2]).map(([o, a]) => [`${ago(a - 5)}T08:00:00+00:00`, o, 'T01-A-US', 'B0TOYT01A0', 'X00T01A9K', 'x', 1, 'MDW2', 'SELLABLE', 'DEFECTIVE', 'Unit returned to inventory', 'LPN1', ''])];
    await upload('sp_fba_returns', 'ret.txt', b64(rets), shop);
    // 退款 100 天那单已有买家退货赔偿（补库存）→ 不是线索
    await upload('sp_reimbursements', 'rb.txt', b64([REIMB_HEADER, [`${ago(20)}T08:00:00+00:00`, '5209990001', '', '111-0000000-200002', 'CustomerReturn', 'T01-A-US', 'X00T01A9K', 'B0TOYT01A0', 'x', 'NewItem', 'USD', '0', '0', 0, 1, 1, '', '']]), shop);
    const all = await get(hua, `/api/finance/settlement/reimbursements/leads?shop=${encodeURIComponent(shop)}&status=`);
    const st = all.shops[0];
    assert.deepEqual([st.refunds, st.matured, st.returnedMatured, st.usable, st.eligible, st.waiting, st.expired], [13, 12, 8, true, 1, 2, 1]);
    assert.equal(all.total, 3, '缺省不列过期');
    const el = await get(hua, `/api/finance/settlement/reimbursements/leads?shop=${encodeURIComponent(shop)}&status=eligible`);
    assert.deepEqual(el.rows.map((x: { orderId: string; amount: number; ageDays: number }) => [x.orderId, x.amount, x.ageDays]), [['111-0000000-200001', 19.99, 70]]);
    assert.equal(el.rows[0].claimUntil, ago(70 - 120));
    const td = await todos(hua, 'reimbursement_claim');
    assert.equal(td.length, 1);
    assert.match(td[0].title, /测试店-US 有 1 笔/);
    assert.match(td[0].route, /tab=reimbursements&leads=eligible/);
    assert.equal((await todos(chen, 'reimbursement_claim')).length, 0);
  });

  it('赔偿参数校验', () => {
    assert.deepEqual(validateSettlementSettings(DEFAULT_SETTLEMENT_SETTINGS), []);
    const bad = validateSettlementSettings({ ...DEFAULT_SETTLEMENT_SETTINGS, reimbursement: { claim_after_days: 130, claim_until_days: 120, post_lag_days: -1 } });
    assert.ok(bad.length >= 1);
  });

  it('Listing 变更日志：相邻快照逐字段比较；大幅 / 月末调价、不可售标记；按数据范围', async () => {
    const d = await get(admin, '/api/listing/changes');
    assert.deepEqual([d.from, d.to], ['2026-11-08', '2026-12-07']);
    assert.equal(d.snapshots.length, 28);
    const s = d.summary;
    assert.deepEqual([s.changes, s.priceChanges, s.bigPrice, s.monthEndPrice, s.inactive], [7, 3, 2, 2, 1]);
    const t02 = d.rows.filter((c: { msku: string }) => c.msku === 'T02-A-US').map((c: { day: string; before: number; after: number; pct: number; flags: string[] }) => [c.day, c.before, c.after, c.pct, c.flags]);
    assert.deepEqual(t02, [
      ['2026-12-02', 13.99, 15.99, 0.143, ['big_price']],
      ['2026-11-26', 15.99, 13.99, -0.1251, ['big_price', 'month_end']],
    ]);
    const fields = new Set(d.rows.map((c: { field: string }) => c.field));
    for (const f of ['price', 'title', 'image', 'ship_group', 'status']) assert.ok(fields.has(f), f);
    const me = await get(admin, '/api/listing/changes?flag=month_end');
    assert.deepEqual(me.rows.map((c: { msku: string }) => c.msku).sort(), ['L02-B-US', 'T02-A-US']);
    const narrow = await get(admin, '/api/listing/changes?from=2026-12-03&to=2026-12-04&field=title');
    assert.deepEqual(narrow.rows.map((c: { msku: string }) => c.msku), ['T03-B-US']);
    // 数据范围：陈（事业部二）只看灯具；吕（事业部一）只看玩具
    const c = await get(chen, '/api/listing/changes');
    assert.ok(c.rows.length && c.rows.every((x: { shop: string }) => x.shop === '灯具店-US'));
    const l = await get(lv, '/api/listing/changes');
    assert.ok(l.rows.length && l.rows.every((x: { shop: string }) => x.shop === '玩具店-US'));
    await request(server()).get('/api/listing/changes').set(hua).expect(403);
    await request(server()).get('/api/listing/changes?from=2026-13-01').set(admin).expect(400);
    await request(server()).get('/api/listing/changes?from=2026-12-05&to=2026-12-01').set(admin).expect(400);
  });

  it('不可售待办：派给数据范围内的运营经理；恢复可售后消失并标“恢复在售”；没有快照日的标签被拒', async () => {
    const td = await todos(chen, 'listing_inactive');
    assert.equal(td.length, 1);
    assert.match(td[0].title, /灯具店-US 智能氛围灯 有 1 个 Listing 变为不可售/);
    assert.equal((await todos(lv, 'listing_inactive')).length, 0);
    // 12-08 快照：L02-A-US 恢复 Active（文件内容与 12-06 相同，但标签不同，不能被当成重复文件）
    const content = readFileSync(join(STAGE, 'listings/sp_listings_lights_2026-12-06.txt')).toString('base64');
    const bad = await request(server()).post('/api/ingest/batches').set(admin).send({ importer: 'sp_listings_all', fileName: 'l.txt', content, label: '灯具店-US', mode: 'merge' });
    assert.equal(bad.status, 400);
    assert.match(JSON.stringify(bad.body), /快照日/);
    const up = await upload('sp_listings_all', 'l.txt', content, '灯具店-US@2026-12-08');
    assert.ok(up.batchId);
    assert.equal((await todos(chen, 'listing_inactive')).length, 0);
    const d = await get(admin, '/api/listing/changes?flag=reactivated');
    assert.deepEqual(d.rows.map((c: { msku: string; day: string }) => [c.msku, c.day]), [['L02-A-US', '2026-12-08']]);
    // 消失也算不可售
    await upload('sp_listings_all', 'l.txt', b64([['seller-sku', 'price', 'status', 'asin1'], ['L01-A-US', '22.99', 'Active', 'B0LGTL01A0']]), '灯具店-US@2026-12-09');
    const gone = await todos(chen, 'listing_inactive');
    assert.equal(gone.length, 3, '每个父 ASIN 一条');
    const removed = await get(admin, '/api/listing/changes?from=2026-12-09&flag=inactive');
    assert.equal(removed.rows.length, 5);
    assert.ok(removed.rows.every((c: { field: string; after: string }) => c.field === 'listing' && c.after === '从报告中消失'));
    assert.deepEqual(validateListingSettings({ watch_fields: ['price', 'qty'], price_change_alert: 2, month_end_days: 0, inactive_statuses: [] }).length, 3);
  });
});
