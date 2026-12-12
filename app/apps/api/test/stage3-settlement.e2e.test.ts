import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { importDemoFacts, importStage3aDemo, seedDemo } from '../src/seed/demo-seed';
import { parseTxnTime, settlementImporter } from '../src/l2/finance/settlement.importer';
import { compileRules, DEFAULT_SETTLEMENT_SETTINGS, validateSettlementSettings } from '../src/l2/finance/settlement.logic';
import { shipmentsImporter } from '../src/l2/finance/shipments.importer';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE = join(REPO, 'app/seed/demo');

interface Cmp { item: string; settlement: number; sales: number; diff: number; ok: boolean; level: string }
interface Rec {
  period: string; summary: { shopDiffs: number; parentDiffs: number; unmatched: number; unclassified: number };
  shops: { shop: string; currency: string; rate: number; items: Cmp[]; diffs: number }[];
  parents: { shop: string; parentAsin: string; items: Cmp[]; diffs: number }[];
  unmatched: { shop: string; msku: string; known: boolean }[];
  unclassified: { shop: string; txnType: string; amountCny: number }[];
  integrity: { badRows: number };
}

const HEADER = '"date/time","settlement id","type","order id","sku","description","quantity","marketplace","account type","fulfillment","order city","order state","order postal","tax collection model","product sales","product sales tax","shipping credits","shipping credits tax","gift wrap credits","giftwrap credits tax","Regulatory Fee","Tax On Regulatory Fee","promotional rebates","promotional rebates tax","marketplace withheld tax","selling fees","fba fees","other transaction fees","other","total"';
const z = (n: number) => Array(n).fill('"0"').join(',');

describe('阶段 3 ①：结算中心（结算交易导入、费用项归类、与销售明细对账、回款跟踪）', () => {
  let app: INestApplication;
  let pool: Pool;
  type H = { Authorization: string };
  let admin: H, fin: H, zhang: H;
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  const account = async (empNo: string, username: string) => {
    await request(server()).post(`/api/org/employees/${empNo}/account`).set(admin).send({ username, password: `${username}-pw-123` }).expect(201);
    return login(username, `${username}-pw-123`);
  };
  const get = async (h: H, path: string) => (await request(server()).get(path).set(h).expect(200)).body;
  const upload = (content: string, label: string) => ({ importer: 'settlement_txn', fileName: 'stl.csv', content: Buffer.from(content).toString('base64'), label });

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await importStage3aDemo(pool, STAGE, () => undefined);
    admin = await login('admin', 'pw-test');
    fin = await account('E951', 'huacw');
    zhang = await account('E102', 'zhang');
  });

  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('导入器：亚马逊格式（说明行 + 千分位 + 12 小时制 PST）、中文表头别名、批次标签即店铺', () => {
    assert.deepEqual(parseTxnTime('Nov 1, 2026 12:13:05 AM PST'), { day: '2026-11-01', ts: '2026-11-01 00:13:05' });
    assert.deepEqual(parseTxnTime('Dec 31, 2026 11:59:59 PM PST'), { day: '2026-12-31', ts: '2026-12-31 23:59:59' });
    assert.deepEqual(parseTxnTime('01.12.2026 08:00:00 UTC'), { day: '2026-12-01', ts: '2026-12-01 08:00:00' });
    const aoa = [
      ['All amounts in USD, unless specified'],
      ['日期/时间', '结算编号', '类型', '订单编号', 'sku', '描述', '数量', '商城', '商品销售额', '销售佣金', '总计'],
      ['2026-12-02 10:00:00', 'S1', 'Order', '111-1', 'T01-A-US', 'x', 2, 'amazon.com', '1,000.00', '-150.00', '850.00'],
      ['2026-12-02 10:00:00', 'S1', 'Order', '111-1', 'T01-A-US', 'x', 2, 'amazon.com', '1,000.00', '-150.00', '850.00'],
    ];
    const p = settlementImporter.parse(aoa, { label: '玩具店-US' });
    assert.equal(p.fatal, undefined);
    assert.equal(p.rows.length, 2);
    assert.notEqual(p.rows[0].fp, p.rows[1].fp, '同一文件里完全相同的两行按出现次序区分');
    assert.deepEqual(p.scopes, ['玩具店-US']);
    assert.deepEqual(p.periods, ['2026-12']);
    assert.equal(settlementImporter.parse(aoa, { label: '' }).fatal?.includes('店铺编码'), true);
  });

  it('归类规则：数量只进数量项、税忽略、首条命中；配置校验拒绝坏正则与错配列', () => {
    const c = compileRules(DEFAULT_SETTLEMENT_SETTINGS);
    assert.equal(c('Order', 'Widget', 'product_sales'), '销售额');
    assert.equal(c('Order', 'Widget', 'quantity'), '销量');
    assert.equal(c('Refund', 'Widget', 'quantity'), '退款量');
    assert.equal(c('Refund', 'Widget', 'promo_rebates'), '退款金额');
    assert.equal(c('Order', 'Widget', 'withheld_tax'), '忽略');
    assert.equal(c('FBA Inventory Fee', 'FBA Long-Term Storage Fee', 'other'), '长期仓储');
    assert.equal(c('FBA Inventory Fee', 'FBA storage fee', 'other'), '月仓储');
    assert.equal(c('Service Fee', 'Cost of Advertising', 'other_txn_fees'), '广告费');
    assert.equal(c('Service Fee', 'Lightning Deal Fee', 'other_txn_fees'), '推广费');
    assert.equal(c('Transfer', 'To account ending in: 042', 'other'), '回款');
    assert.equal(c('Liquidations', 'Liquidations Proceeds', 'other'), null);
    assert.deepEqual(validateSettlementSettings(DEFAULT_SETTLEMENT_SETTINGS), []);
    const bad = validateSettlementSettings({
      ...DEFAULT_SETTLEMENT_SETTINGS,
      tolerance: { abs: -1, rel: 0.2 },
      items: ['销售额', '不存在的列'],
      rules: [{ type: '(', item: '销售额' }, { type: 'order', column: 'quantity', item: '销售额' }, { type: 'order', column: 'nope', item: '销量' }],
    });
    assert.equal(bad.length, 5, bad.join('\n'));
  });

  it('月度对账：玩具店全部在容差内；灯具店的在途退款、未匹配 MSKU 被识别；账户级费用只在店铺层对账', async () => {
    const d = (await get(fin, '/api/finance/settlement/reconcile')) as Rec;
    assert.equal(d.period, '2026-11');
    const toy = d.shops.find((s) => s.shop === '玩具店-US')!;
    const lgt = d.shops.find((s) => s.shop === '灯具店-US')!;
    assert.equal(toy.currency, 'USD');
    assert.equal(toy.rate, 7.1);
    assert.equal(toy.diffs, 0, JSON.stringify(toy.items.filter((i) => !i.ok)));
    assert.ok(toy.items.length >= 15);
    // 结算报告里广告 / 仓储不带 MSKU：店铺层对账，父 ASIN 层不比较
    assert.equal(toy.items.find((i) => i.item === '广告费')!.level, 'shop');
    assert.equal(toy.items.find((i) => i.item === '销售额')!.level, 'sku');
    assert.ok(d.parents.every((p) => !p.items.some((i) => i.item === '广告费' || i.item === '月仓储')));
    // 销售额逐父 ASIN 一致（汇率四舍五入误差在容差内）
    for (const p of d.parents.filter((x) => x.shop === '玩具店-US')) assert.ok(p.items.find((i) => i.item === '销售额')!.ok, p.parentAsin);
    // 灯具店：B0LGTL0200 有 3 件退款在途（结算少退 3 件）
    const p2 = d.parents.find((p) => p.parentAsin === 'B0LGTL0200')!;
    assert.deepEqual(p2.items.filter((i) => !i.ok).map((i) => i.item).sort(), ['退款量', '退款金额']);
    assert.equal(p2.items.find((i) => i.item === '退款量')!.diff, -3);
    // 未匹配 MSKU 的收支落在“未匹配父 ASIN”行，并让店铺层销售额出现差异
    const um = d.parents.find((p) => p.shop === '灯具店-US' && p.parentAsin === '')!;
    assert.equal(um.items.find((i) => i.item === '销量')!.settlement, 24);
    assert.deepEqual(d.unmatched.map((u) => [u.shop, u.msku, u.known]), [['灯具店-US', 'L09-X-US', false]]);
    const sales = lgt.items.find((i) => i.item === '销售额')!;
    assert.equal(sales.ok, false);
    assert.ok(Math.abs(sales.diff - 5110.3) < 0.2, String(sales.diff));
    // 没有规则的交易类型进“未分类”
    assert.deepEqual(d.unclassified.map((u) => [u.shop, u.txnType]), [['玩具店-US', 'Liquidations']]);
    assert.ok(Math.abs(d.unclassified[0].amountCny - 606.34) < 0.01);
    assert.equal(d.integrity.badRows, 0);
  });

  it('费用构成与回款：按费用项汇总；结算周期已回款 / 回款差额（预留金）/ 未回款', async () => {
    const b = await get(fin, `/api/finance/settlement/breakdown?period=2026-11&shop=${encodeURIComponent('玩具店-US')}`);
    const items = new Map((b.items as { item: string; amountCny: number }[]).map((x) => [x.item, x.amountCny]));
    assert.ok(items.get('销售额')! > 1_240_000);
    assert.ok(items.get('回款')! < 0);
    assert.ok((b.rows as { shop: string }[]).every((r) => r.shop === '玩具店-US'));
    const s = await get(fin, '/api/finance/settlement/settlements');
    const rows = s.rows as { shop: string; settlementId: string; status: string; gap: number; net: number; transferred: number }[];
    assert.equal(rows.length, 6);
    assert.equal(rows.filter((r) => r.status === 'open').length, 2);
    const gap = rows.filter((r) => r.status === 'gap');
    assert.equal(gap.length, 1);
    assert.equal(gap[0].shop, '灯具店-US');
    assert.equal(gap[0].gap, 1500);
    assert.ok(rows.filter((r) => r.status === 'paid').every((r) => Math.abs(r.net - r.transferred) < 0.01));
    assert.equal(s.summary.gapCny, 10650);
    const t = await get(fin, `/api/finance/settlement/txns?settlementId=${gap[0].settlementId}&type=transfer`);
    assert.equal(t.total, 1);
    assert.equal(t.rows[0].total, -gap[0].transferred);
  });

  it('逐单计提台账：发货 ↔ 结算按订单对上；在途 / 超期 / 无发货记录 / 前期发货本月结算；计提滚动与桥接平衡', async () => {
    const a = await get(fin, '/api/finance/settlement/accrual?period=2026-11');
    assert.equal(a.period, '2026-11');
    assert.deepEqual(a.months, ['2026-11', '2026-10']);
    const step = (code: string) => (a.bridge.steps as { code: string; lines: number; amount: number }[]).find((x) => x.code === code)!;
    assert.equal(step('transit').lines, 48);
    assert.equal(step('overdue').lines, 4);
    assert.equal(step('no_ship').lines, 4);
    assert.ok(step('reversed').lines > 0);
    assert.equal(a.bridge.check, 0, '发货口径 ± 各项 = 结算口径');
    const [oct, nov] = a.roll as { month: string; partial: boolean; begin: number; added: number; reversed: number; end: number; estimated: number }[];
    assert.equal(oct.partial, true, '发货数据从 10 月下旬开始');
    assert.equal(nov.begin, oct.end);
    assert.equal(nov.reversed, step('reversed').amount);
    assert.ok(Math.abs(nov.begin + nov.added - nov.reversed - nov.end) < 0.02);
    assert.ok(Math.abs(nov.estimated - (step('transit').amount + step('overdue').amount)) < 0.02);
    const od = await get(fin, '/api/finance/settlement/ledger?status=overdue');
    assert.equal(od.total, 4);
    for (const r of od.rows) {
      assert.equal(r.shop, '灯具店-US');
      assert.equal(r.estimated, true);
      assert.ok(r.daysOpen > 14 && r.value > 0, JSON.stringify(r));
    }
    const ns = await get(fin, '/api/finance/settlement/ledger?status=no_ship');
    assert.deepEqual([...new Set(ns.rows.map((r: { msku: string }) => r.msku))], ['L09-X-US']);
    // 待办：财务看到“超期未结算”，运营看不到
    const kinds = async (h: H) => ((await get(h, '/api/todos')).items as { kind: string }[]).map((x) => x.kind);
    assert.ok((await kinds(fin)).includes('settlement_overdue'));
    assert.ok(!(await kinds(zhang)).includes('settlement_overdue'));
    await request(server()).get('/api/finance/settlement/ledger?status=bogus').set(fin).expect(400);
  });

  it('FBA 发货报告导入器：买家 / 收件人个人信息不入库；计提参数校验', () => {
    const aoa = [
      ['amazon-order-id', 'shipment-item-id', 'shipment-date', 'buyer-email', 'buyer-name', 'recipient-name', 'ship-address-1', 'ship-phone-number', 'sku', 'quantity-shipped', 'item-price', 'currency'],
      ['111-0000000-0000009', 'DX1', '2026-11-03T10:00:00-08:00', 'someone@example.com', 'Someone', 'Someone', '1 Main St', '555-0100', 'T01-A-US', '2', '39.20', 'usd'],
    ];
    const p = shipmentsImporter.parse(aoa, { label: '玩具店-US' });
    assert.equal(p.fatal, undefined);
    assert.deepEqual(p.issues.unknown, []);
    assert.equal(p.rows.length, 1);
    const flat = JSON.stringify(p.rows[0].values);
    for (const pii of ['someone@example.com', 'Someone', '1 Main St', '555-0100']) assert.ok(!flat.includes(pii), pii);
    assert.deepEqual(p.periods, ['2026-11']);
    assert.equal(p.rows[0].values[shipmentsImporter.columns.indexOf('currency')], 'USD');
    assert.equal(validateSettlementSettings({ ...DEFAULT_SETTLEMENT_SETTINGS, accrual: { overdue_days: 0, lookback_days: 3, default_net_rate: 2 } }).length, 3);
  });

  it('结算报告 Flat File V2（制表符 .txt）：分项落到同一套列与规则，表头行记为存款，退款按商品行计件', async () => {
    const H = ['settlement-id', 'settlement-start-date', 'settlement-end-date', 'deposit-date', 'total-amount', 'currency', 'transaction-type', 'order-id', 'merchant-order-id', 'adjustment-id', 'shipment-id', 'marketplace-name', 'shipment-fee-type', 'shipment-fee-amount', 'order-fee-type', 'order-fee-amount', 'fulfillment-id', 'posted-date', 'order-item-code', 'merchant-order-item-id', 'merchant-adjustment-item-id', 'sku', 'quantity-purchased', 'price-type', 'price-amount', 'item-related-fee-type', 'item-related-fee-amount', 'misc-fee-amount', 'other-fee-amount', 'other-fee-reason-description', 'promotion-id', 'promotion-type', 'promotion-amount', 'direct-payment-type', 'direct-payment-amount', 'other-amount'];
    const row = (o: Record<string, string>) => H.map((h) => o[h] ?? '').join('\t');
    const S = '9000000001';
    const it = { 'settlement-id': S, 'transaction-type': 'Order', 'order-id': '111-9000000-0000001', 'marketplace-name': 'Amazon.com', 'fulfillment-id': 'AFN', 'posted-date': '2027-01-05T10:00:00+00:00', 'order-item-code': '70001', sku: 'T02-A-US' };
    const rf = { ...it, 'transaction-type': 'Refund', 'adjustment-id': 'A1', 'merchant-adjustment-item-id': 'MA1', 'posted-date': '2027-01-09T10:00:00+00:00' };
    const fee = (type: string, amt: string, day = '12') => row({ 'settlement-id': S, 'transaction-type': type, 'posted-date': `2027-01-${day}T08:00:00+00:00`, 'other-amount': amt });
    const lines = [
      row({ ...it, 'quantity-purchased': '2' }),
      row({ ...it, 'price-type': 'Principal', 'price-amount': '40.00' }),
      row({ ...it, 'price-type': 'Tax', 'price-amount': '2.80' }),
      row({ ...it, 'item-related-fee-type': 'MarketplaceFacilitatorTax-Principal', 'item-related-fee-amount': '-2.80' }),
      row({ ...it, 'item-related-fee-type': 'Commission', 'item-related-fee-amount': '-6.00' }),
      row({ ...it, 'item-related-fee-type': 'FBAPerUnitFulfillmentFee', 'item-related-fee-amount': '-7.00' }),
      row({ ...it, 'promotion-type': 'Principal', 'promotion-amount': '-2.00' }),
      row({ ...rf, 'price-type': 'Principal', 'price-amount': '-20.00' }),
      row({ ...rf, 'item-related-fee-type': 'RefundCommission', 'item-related-fee-amount': '0.60' }),
      fee('Subscription Fee', '-39.99', '02'),
      fee('Cost of Advertising', '-50.00'),
      fee('Storage Fee', '-10.00'),
      fee('Previous Reserve Amount Balance', '5.00', '01'),
      fee('Current Reserve Amount', '-5.00', '20'),
    ];
    const net = 40 + 2.8 - 2.8 - 6 - 7 - 2 - 20 + 0.6 - 39.99 - 50 - 10;
    const header = row({ 'settlement-id': S, 'settlement-start-date': '2027-01-01T00:00:00+00:00', 'settlement-end-date': '2027-01-15T00:00:00+00:00', 'deposit-date': '2027-01-17T00:00:00+00:00', 'total-amount': net.toFixed(2), currency: 'USD' });
    const txt = [H.join('\t'), header, ...lines].join('\n');
    const up = { importer: 'settlement_v2', fileName: 'settlement.txt', content: Buffer.from(txt).toString('base64'), label: '玩具店-US' };
    const pv = (await request(server()).post('/api/ingest/preview').set(admin).send(up).expect(201)).body;
    assert.deepEqual(pv.issues.unknown, []);
    assert.deepEqual(pv.periods, ['2027-01']);
    await request(server()).post('/api/ingest/batches').set(admin).send(up).expect(201);
    const b = await get(fin, `/api/finance/settlement/breakdown?period=2027-01`);
    const items = Object.fromEntries((b.items as { item: string; amountCny: number }[]).map((x) => [x.item, x.amountCny]));
    const cny = (usd: number) => Math.round(usd * 7.1 * 100) / 100;
    assert.equal(items['销售额'], cny(40));
    assert.equal(items['平台费'], cny(-6 + 0.6));
    assert.equal(items['FBA发货费'], cny(-7));
    assert.equal(items['促销折扣'], cny(-2));
    assert.equal(items['退款金额'], cny(-20));
    assert.equal(items['平台其他费'], cny(-39.99));
    assert.equal(items['广告费'], cny(-50));
    assert.equal(items['月仓储'], cny(-10));
    assert.equal(items['回款'], cny(-net));
    assert.equal(items['未分类'], undefined);
    const d = (await get(fin, '/api/finance/settlement/reconcile?period=2027-01')) as Rec;
    const toy = d.shops.find((x) => x.shop === '玩具店-US')!;
    assert.equal(toy.currency, 'USD');
    assert.equal(toy.items.find((i) => i.item === '销量')!.settlement, 2, '数量只计一次');
    assert.equal(toy.items.find((i) => i.item === '退款量')!.settlement, 1, '退款没有数量时按商品行计 1 件');
    assert.equal(d.integrity.badRows, 0);
    const st = (await get(fin, `/api/finance/settlement/settlements?shop=${encodeURIComponent('玩具店-US')}`)).rows as { settlementId: string; status: string; net: number; transferred: number }[];
    const x = st.find((r) => r.settlementId === S)!;
    assert.equal(x.status, 'paid', JSON.stringify(x));
    assert.equal(x.transferred, Math.round(net * 100) / 100);
    // 重复下载同一份报告：全部去重
    const again = (await request(server()).post('/api/ingest/batches').set(admin).send(up).expect(201)).body;
    assert.equal(again.inserted, 0);
  });

  it('导入中心：按店铺导入新月份、重复下载去重、行合计不平被标出；未匹配 MSKU 进主数据质量检查；权限', async () => {
    const line = (when: string, id: string, typ: string, order: string, sku: string, qty: string, sales: string, fee: string, total: string) =>
      `"${when}","${id}","${typ}","${order}","${sku}","x","${qty}","amazon.com","Standard Orders","Amazon","","","","MarketplaceFacilitator","${sales}",${z(9)},"0","${fee}","0","0","0","${total}"`;
    const csv = [
      '"Includes Amazon Marketplace, Fulfillment by Amazon (FBA), and Amazon Webstore transactions"',
      '"All amounts in USD, unless specified"',
      HEADER,
      line('Dec 1, 2026 9:00:00 AM PST', '24891650004', 'Order', '111-0000001-0000001', 'T01-A-US', '1', '19.99', '-3.00', '16.99'),
      line('Dec 1, 2026 9:05:00 AM PST', '24891650004', 'Order', '111-0000001-0000002', 'T01-A-US', '2', '1,039.98', '-156.00', '880.00'),
    ].join('\n');
    const p = (await request(server()).post('/api/ingest/preview').set(admin).send(upload(csv, '玩具店-US')).expect(201)).body;
    assert.equal(p.rows, 2);
    assert.deepEqual(p.periods, ['2026-12']);
    await request(server()).post('/api/ingest/batches').set(admin).send(upload(csv, '玩具店-US')).expect(201);
    const again = (await request(server()).post('/api/ingest/batches').set(admin).send({ ...upload(csv, '玩具店-US'), mode: 'merge' }).expect(201)).body;
    assert.equal(again.inserted, 0);
    const d = (await get(fin, '/api/finance/settlement/reconcile?period=2026-12')) as Rec;
    assert.equal(d.period, '2026-12');
    assert.equal(d.integrity.badRows, 1, '880.00 ≠ 1039.98 − 156.00');
    assert.deepEqual(await get(fin, '/api/finance/settlement/periods'), ['2027-01', '2026-12', '2026-11']);

    const q = (await get(admin, '/api/mdm/governance/quality')).checks as { code: string; issues: { key: string }[] }[];
    assert.deepEqual(q.find((c) => c.code === 'settlement_unmatched_msku')?.issues.map((i) => i.key), ['灯具店-US|L09-X-US']);

    await request(server()).get('/api/finance/settlement/reconcile').set(zhang).expect(403);
    await request(server()).get('/api/finance/settlement/reconcile?period=2026-1').set(fin).expect(400);
  });
});
