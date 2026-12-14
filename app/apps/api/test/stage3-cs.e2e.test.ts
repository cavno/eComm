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
import { importDemoFacts, importStage3dDemo, seedDemo } from '../src/seed/demo-seed';
import { accountHealthImporter, feedbackImporter, lxShopHealthImporter, mfnReturnsImporter, parseReportDate } from '../src/l2/cs/cs.importers';
import { DEFAULT_CS_SETTINGS, reasonGroup, validateCsSettings } from '../src/l2/cs/cs.config';
import { flattenJson, flattenXml, readTable } from '../src/platform/ingest/parse';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE = join(REPO, 'app/seed/demo');

describe('阶段 3 ③：客服与账户健康（SP-API 报告：Feedback、FBA / 自发货退货、卖家绩效 V2 JSON / V1 XML）', () => {
  let app: INestApplication;
  let pool: Pool;
  type H = { Authorization: string };
  let admin: H, he: H, qin: H, zhang: H;
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  const account = async (empNo: string, username: string) => {
    await request(server()).post(`/api/org/employees/${empNo}/account`).set(admin).send({ username, password: `${username}-pw-123` }).expect(201);
    return login(username, `${username}-pw-123`);
  };
  const get = async (h: H, path: string) => (await request(server()).get(path).set(h).expect(200)).body;

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await importStage3dDemo(pool, STAGE, () => undefined);
    admin = await login('admin', 'pw-test');
    he = await account('E603', 'hekf');
    qin = await account('E601', 'qinkf');
    zhang = await account('E102', 'zhang');
  });

  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('导入中心读 JSON / XML：展开为“路径, 值”；日期与原因归类；参数校验', async () => {
    assert.deepEqual(flattenJson({ a: [{ b: 1, c: null }, { b: 'x' }], d: true }), [['$.a[0].b', 1], ['$.a[1].b', 'x'], ['$.d', 'TRUE']]);
    assert.deepEqual(
      flattenXml('<?xml version="1.0"?><r xmlns="urn:x"><m id="7"><v>1</v><v>2</v></m><t><![CDATA[a&b]]></t><e>&lt;ok&gt;</e></r>'),
      [['/r/m/@id', '7'], ['/r/m/v', '1'], ['/r/m/v[2]', '2'], ['/r/t', 'a&b'], ['/r/e', '<ok>']],
    );
    const aoa = await readTable('h.json', Buffer.from('﻿{"x":{"y":2}}'));
    assert.deepEqual(aoa, [['path', 'value'], ['$.x.y', 2]]);
    await assert.rejects(readTable('h.pdf', Buffer.from('')), /仅支持/);

    assert.equal(parseReportDate('11/23/26'), '2026-11-23');
    assert.equal(parseReportDate('11/23/2026'), '2026-11-23');
    assert.equal(parseReportDate('2026-11-03T08:00:00-08:00'), '2026-11-03');
    assert.equal(parseReportDate('13/01/26'), null);
    const g = DEFAULT_CS_SETTINGS.reason_groups;
    assert.deepEqual(reasonGroup('DEFECTIVE', g), { group: '质量问题', quality: true });
    assert.equal(reasonGroup('ORDERED_WRONG_ITEM', g).group, '买家原因');
    assert.equal(reasonGroup("Item defective or doesn't work", g).group, '质量问题');
    assert.equal(reasonGroup('Inaccurate website description', g).group, '与描述不符');
    assert.equal(reasonGroup('', g).group, '未填原因');
    assert.deepEqual(validateCsSettings(DEFAULT_CS_SETTINGS), []);
    assert.ok(validateCsSettings({ ...DEFAULT_CS_SETTINGS, shop_agents: { A: 'E1' }, return_rate_alert: 2 }).length >= 2);
  });

  it('导入器：Feedback 丢弃 Rater Email、回复补上后取有回复的版本；自发货退货读 A-to-Z；账户健康按站点拆分', () => {
    const fb = feedbackImporter.parse(
      [
        ['Date', 'Rating', 'Comments', 'Your Response', 'Order ID', 'Rater Email'],
        ['11/02/26', '1', 'Broken', '', '111-1', 'deprecated@example.invalid'],
      ],
      { label: '玩具店-US' },
    );
    assert.equal(fb.fatal, undefined);
    assert.equal(feedbackImporter.columns.includes('rater_email'), false);
    assert.deepEqual(fb.rows[0].values, ['玩具店-US', '2026-11-02', 1, 'Broken', '', '111-1']);
    assert.match(feedbackImporter.parse([['Date', 'Rating']], { label: '' }).fatal ?? '', /店铺/);

    const mr = mfnReturnsImporter.parse(
      [
        ['Order ID', 'Order date', 'Return request date', 'Merchant SKU', 'Return quantity', 'Return Reason', 'A-to-Z Claim', 'Refunded Amount', 'Amazon RMA ID'],
        ['112-1', '2026-11-01', '2026-11-09', 'L09-X-US', '1', 'Item defective', 'Y', '29.99', 'R1'],
      ],
      { label: '灯具店-US' },
    );
    const c = (k: string) => mr.rows[0].values[mfnReturnsImporter.columns.indexOf(k)];
    assert.equal(c('channel'), 'MFN');
    assert.equal(c('a_to_z'), true);
    assert.equal(c('refunded_amount'), 29.99);

    const doc = {
      accountStatuses: [{ marketplaceId: 'M1', status: 'NORMAL' }, { marketplaceId: 'M2', status: 'AT_RISK' }],
      performanceMetrics: [
        { marketplaceId: 'M1', orderDefectRate: { afn: { reportingDateRange: { reportingDateFrom: '2026-10-01', reportingDateTo: '2026-11-29' }, orderCount: 100, rate: 0.01, claims: { count: 1 } } } },
        { marketplaceId: 'M2', orderDefectRate: { afn: { reportingDateRange: { reportingDateFrom: '2026-10-02', reportingDateTo: '2026-11-30' }, orderCount: 50, rate: 0.02 } } },
      ],
    };
    const ah = accountHealthImporter.parse([['path', 'value'], ...flattenJson(doc)], { label: '玩具店-US' });
    assert.equal(ah.fatal, undefined);
    const v = (r: { values: unknown[] }, k: string) => r.values[accountHealthImporter.columns.indexOf(k)];
    assert.ok(ah.rows.every((r) => v(r, 'snap_date') === '2026-11-30' && v(r, 'source') === 'V2'));
    const claims = ah.rows.find((r) => v(r, 'metric') === 'orderDefectRate.afn.claims.count')!;
    assert.equal(v(claims, 'marketplace'), 'M1');
    assert.equal(v(claims, 'range_to'), '2026-11-29', '报告期取最近的上级指标组');
    assert.equal(ah.rows.find((r) => v(r, 'metric') === 'accountStatus.status' && v(r, 'marketplace') === 'M2')!.values[6], 'AT_RISK');
    // V1 XML 没有日期时要求在批次标签写快照日
    const xml = [['path', 'value'], ...flattenXml('<r><buyerSellerContactResponseTimeMetrics><responseUnder24Hours>5</responseUnder24Hours></buyerSellerContactResponseTimeMetrics></r>')];
    assert.match(accountHealthImporter.parse(xml, { label: '玩具店-US' }).fatal ?? '', /快照日/);
    const x = accountHealthImporter.parse(xml, { label: '玩具店-US@2026-11-30' });
    assert.equal(x.fatal, undefined);
    assert.equal(v(x.rows[0], 'source'), 'V1');
    assert.equal(v(x.rows[0], 'num_value'), 5);
    assert.match(accountHealthImporter.parse([['Date', 'Rating']], { label: '玩具店-US' }).fatal ?? '', /json/);
  });

  it('店铺总览：灯具店回复率低于 90%、MFN 的 ODR 为 BAD、差评待回复；玩具店健康', async () => {
    const ov = await get(admin, '/api/cs/overview?period=2026-11');
    assert.equal(ov.settings.source, 'CS v1');
    const shop = (s: string) => ov.rows.find((r: { shop: string }) => r.shop === s);
    const L = shop('灯具店-US');
    const T = shop('玩具店-US');
    assert.deepEqual(L.agents, ['E603']);
    assert.equal(L.health.snapDate, '2026-11-30');
    assert.equal(L.health.contact.under, 420);
    assert.equal(L.health.contact.replyRate, Math.round((420 / 475) * 10000) / 10000);
    assert.equal(L.health.odr.status, 'BAD');
    assert.ok(L.health.odr.mfn > 0.01 && L.health.odr.afn < 0.01, 'MFN 单量少，一笔 A-to-Z 就超线');
    assert.equal(L.health.claims, 9);
    assert.equal(L.returns.aToZ, 1);
    assert.ok(L.feedback.open >= 6);
    assert.ok(T.health.contact.replyRate > 0.97);
    assert.equal(T.health.ahrStatus, 'GREAT');
    assert.equal(T.health.odr.mfn, null);
    // 退货量 = 04 号销售明细的退款量
    const [{ n }] = (await pool.query(`SELECT sum(refund_units)::float8 AS n FROM l2_sales.sales_rows WHERE active AND scope = '' AND period = '2026-11' AND shop = '玩具店-US'`)).rows;
    assert.equal(T.returns.units, n);
    // 无权限
    await request(server()).get('/api/cs/overview?period=2026-11').set(zhang).expect(403);
    await request(server()).get('/api/cs/overview?period=2026-1').set(admin).expect(400);
  });

  it('退货按父 ASIN：星空投影灯超警戒线、玩具手机质量类过半；A-to-Z 明细', async () => {
    const rp = await get(he, '/api/cs/returns/parents?period=2026-11');
    const row = (a: string) => rp.rows.find((r: { parentAsin: string | null }) => r.parentAsin === a);
    assert.equal(rp.alertLine, 0.06);
    assert.equal(row('B0LGTL0300').alert, true);
    assert.ok(Object.keys(row('B0LGTL0300').groups)[0] === '与描述不符');
    assert.ok(row('B0TOYT0200').qualityShare > 0.4);
    assert.ok(row('B0TOYT0100').qualityShare < 0.3);
    assert.equal(rp.rows[0].alert, true, '超警戒线的排在前面');
    const un = rp.rows.find((r: { parentAsin: string | null }) => !r.parentAsin);
    assert.match(un.key, /L09-X-US/);
    const rs = await get(he, '/api/cs/returns/reasons?period=2026-11&shop=灯具店-US');
    assert.equal(rs.total, rs.groups.reduce((s: number, g: { units: number }) => s + g.units, 0));
    const az = await get(he, '/api/cs/returns?period=2026-11&aToZ=1');
    assert.equal(az.total, 1);
    assert.equal(az.rows[0].msku, 'L09-X-US');
    const byParent = await get(he, '/api/cs/returns?period=2026-11&parent=B0LGTL0300&limit=5');
    assert.equal(byParent.total, row('B0LGTL0300').returned);
  });

  it('Feedback：待回复清单与待办；后续报告补上回复后待办消失', async () => {
    const open = await get(he, '/api/cs/feedback?status=open&shop=灯具店-US');
    assert.ok(open.total >= 6);
    assert.ok(open.rows.every((r: { rating: number }) => r.rating <= 3));
    const todos = await get(he, '/api/todos');
    const mine = (todos.items ?? todos).filter((t: { kind: string }) => t.kind === 'cs_feedback_open');
    assert.equal(mine.length, 1, '何客服只负责灯具店');
    assert.match(mine[0].title, /灯具店-US/);
    const qinTodos = await get(qin, '/api/todos');
    assert.equal((qinTodos.items ?? qinTodos).filter((t: { kind: string }) => t.kind === 'cs_feedback_open').length, 0, '两个店铺都登记了负责人');

    // 下一份报告：灯具店未回复的都补上回复
    const src = readFileSync(join(STAGE, 'cs_feedback_lights_2026-09_11.txt'), 'utf8').split('\n');
    const head = src[0].split('\t');
    const ri = head.indexOf('Your Response');
    const next = [src[0], ...src.slice(1).filter(Boolean).map((l) => l.split('\t')).filter((c) => !c[ri]).map((c) => { c[ri] = 'Replied later'; return c.join('\t'); })].join('\n');
    await request(server())
      .post('/api/ingest/batches')
      .set(admin)
      .send({ importer: 'sp_feedback', fileName: 'fb_next.txt', content: Buffer.from(next).toString('base64'), label: '灯具店-US', mode: 'merge' })
      .expect(201);
    const after2 = await get(he, '/api/cs/feedback?status=open&shop=灯具店-US');
    assert.equal(after2.total, 0);
    const ov = await get(admin, '/api/cs/overview?period=2026-11');
    assert.equal(ov.rows.find((r: { shop: string }) => r.shop === '灯具店-US').feedback.responseRate, 1);
  });

  it('考核取数「客服」：按负责店铺；客服经理按全部店铺；考核单自动取数', async () => {
    const k = await get(qin, '/api/cs/kpi?period=2026-11');
    const m = (e: string) => k.rows.find((r: { empNo: string }) => r.empNo === e)!.metrics as Record<string, number>;
    assert.deepEqual(k.rows.map((r: { empNo: string }) => r.empNo), ['E601', 'E602', 'E603']);
    assert.equal(m('E603')['消息24小时回复率'], Math.round((420 / 475) * 10000) / 10000);
    assert.ok(m('E602')['消息24小时回复率'] > 0.97);
    assert.equal(m('E601')['消息24小时回复率'], Math.round((800 / 864) * 10000) / 10000);
    assert.equal(m('E601')['负责店铺数'], 2);
    assert.equal(m('E601')['A-to-Z索赔数'], m('E602')['A-to-Z索赔数'] + m('E603')['A-to-Z索赔数']);
    assert.ok(m('E603')['退货率'] > m('E602')['退货率']);

    await request(server()).post('/api/performance/periods/2026-11/generate').set(admin).expect(201);
    const list = (await request(server()).get('/api/performance/appraisals?period=2026-11').set(admin).expect(200)).body as { id: number; empNo: string }[];
    type Ap = { schemeCode: string; items: { code: string; actual: number | null; auto: boolean; score: number | null }[] };
    const ap = (e: string) => request(server()).get(`/api/performance/appraisals/${list.find((a) => a.empNo === e)!.id}`).set(admin).expect(200).then((r) => r.body as Ap);
    const heAp = await ap('E603');
    assert.equal(heAp.schemeCode, 'KPI-POS-10');
    const reply = heAp.items.find((i) => i.code === 'msg_reply')!;
    assert.equal(reply.auto, true);
    assert.equal(reply.actual, m('E603')['消息24小时回复率']);
    assert.equal(heAp.items.find((i) => i.code === 'email_reply')!.auto, false, '非亚马逊渠道邮件仍手工');
    const qinAp = await ap('E601');
    assert.equal(qinAp.schemeCode, 'KPI-POS-09');
    assert.equal(qinAp.items.find((i) => i.code === 'odr')!.actual, m('E601')['订单缺陷率']);
  });
  it('领星店铺绩效导出（过渡来源）：按店铺 × 站点写入同一张表，看板与考核按同一套指标路径读取', async () => {
    const head = ['店铺', '账户状况评级', '账户状况分数', 'FBM订单缺陷率', 'FBA订单缺陷率', '发票缺陷率', '政策合规性', '迟发率', '预配送取消率', '有效追踪率', '准时交货率', '报表日期', '更新时间'];
    const aoa = [
      head,
      ['样例店-US', 'GREAT', 208, '0.00 %', '0.35 %', '0.00 %', 3, '1.20 %', '0.00 %', '-', '-', '2026-11-30', '2026-11-30 23:04:22'],
      ['样例店-CA', 'AT_RISK', 160, '1.50 %', '0.10 %', '100.00 %', 0, '0.00 %', '0.00 %', '-', '-', '2026-11-30', '2026-11-30 23:04:22'],
    ];
    const p = lxShopHealthImporter.parse(aoa, { label: '' });
    assert.equal(p.fatal, undefined);
    const v = (r: { values: unknown[] }, k: string) => r.values[lxShopHealthImporter.columns.indexOf(k)];
    assert.equal(p.rows.filter((r) => v(r, 'shop') === '样例店-US').length, 8, '“-” 不入库');
    assert.equal(v(p.rows.find((r) => v(r, 'metric') === 'orderDefectRate.afn.rate' && v(r, 'shop') === '样例店-US')!, 'num_value'), 0.0035);
    assert.equal(v(p.rows[0], 'marketplace'), 'US');
    assert.equal(v(p.rows[0], 'source'), 'LX');
    assert.match(lxShopHealthImporter.parse([['店铺', '账户状况评级']], { label: '' }).fatal ?? '', /报表日期/);

    const csv = aoa.map((r) => r.join(',')).join('\n');
    await request(server())
      .post('/api/ingest/batches')
      .set(admin)
      .send({ importer: 'lx_shop_health', fileName: 'shop_perf.csv', content: Buffer.from(csv).toString('base64'), mode: 'merge' })
      .expect(201);
    const ov = await get(admin, '/api/cs/overview?period=2026-11');
    const ca = ov.rows.find((r: { shop: string }) => r.shop === '样例店-CA').health;
    assert.equal(ca.source, 'LX');
    assert.equal(ca.ahrStatus, 'AT_RISK');
    assert.equal(ca.ahrScore, 160);
    assert.equal(ca.odr.mfn, 0.015);
    assert.equal(ca.odr.status, 'BAD');
    assert.equal(ca.odr.all, 0.015, '没有订单数时取较高渠道');
    const us = ov.rows.find((r: { shop: string }) => r.shop === '样例店-US').health;
    assert.equal(us.policyDefects, 3);
    assert.equal(us.lateShipmentRate, 0.012);
    assert.equal(us.contact.replyRate, null, '领星导出没有回复时效');
    // 原有 SP-API 店铺不受影响
    assert.equal(ov.rows.find((r: { shop: string }) => r.shop === '灯具店-US').health.source, 'V2');
  });
});
