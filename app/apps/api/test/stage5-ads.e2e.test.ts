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
import { importDemoFacts, importStage2Demo, importStage3aDemo, seedDemo } from '../src/seed/demo-seed';
import { readTable } from '../src/platform/ingest/parse';
import { adsProductImporter } from '../src/l2/ads/ads.api.importer';
import { adsSearchTermImporter, matchTypeOf } from '../src/l2/keywords/keywords.api.importer';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE = join(REPO, 'app/seed/demo');

/** 读 Demo CSV（领星格式，人民币）：按表头取列 */
function csv(file: string) {
  const [head, ...lines] = readFileSync(join(STAGE, file), 'utf8').replace(/^﻿/, '').trim().split(/\r?\n/);
  const h = head.split(',');
  return lines.map((l) => Object.fromEntries(l.split(',').map((v, i) => [h[i], v])) as Record<string, string>);
}

describe('SP-API S5：Amazon Ads API 推广商品日报与搜索词报告（原格式导入，折人民币）', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: { Authorization: string };
  const server = () => app.getHttpServer();
  const upload = (importer: string, file: string, label: string, mode = 'merge') =>
    request(server()).post('/api/ingest/batches').set(admin).send({ importer, fileName: file, content: readFileSync(join(STAGE, file)).toString('base64'), label, mode });

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await importStage3aDemo(pool, STAGE, () => undefined); // 结算对账参数（USD 7.10）
    admin = { Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username: 'admin', password: 'pw-test' }).expect(200)).body.token}` };
  });
  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('推广商品报告（商品推广 + 展示型推广）：按日 × 广告组 × MSKU 写入广告日报，美元按 7.10 折人民币，与领星格式的同一份数据一致', async () => {
    for (const [tag, shop] of [['toys', '玩具店-US'], ['lights', '灯具店-US']])
      for (const t of ['sp', 'sd']) await upload('ads_api_product', `ads_${t}_product_${tag}_2026-11.json`, shop).expect(201);
    const db = (await pool.query(
      `SELECT shop, ad_type, count(*)::int AS n, sum(spend)::float8 AS spend, sum(ad_sales)::float8 AS sales, sum(clicks)::int AS clicks, sum(ad_units)::int AS units,
              min(currency) AS cur, min(fx_rate)::float8 AS fx, min(source) AS src, min(country) AS country
         FROM l2_ads.ad_daily WHERE active GROUP BY 1, 2 ORDER BY 1, 2`,
    )).rows;
    const src = csv('ads_daily_2026-09_11.csv').filter((r) => r['日期'].startsWith('2026-11'));
    for (const d of db) {
      const rows = src.filter((r) => r['店铺'] === d.shop && r['广告类型'] === d.ad_type);
      assert.equal(d.n, rows.length);
      assert.ok(Math.abs(d.spend - rows.reduce((t, r) => t + Number(r['花费']), 0)) < rows.length * 0.04, `${d.shop} ${d.ad_type} 花费`);
      assert.ok(Math.abs(d.sales - rows.reduce((t, r) => t + Number(r['广告销售额']), 0)) < rows.length * 0.04);
      assert.equal(d.clicks, rows.reduce((t, r) => t + Number(r['点击量']), 0));
      assert.equal(d.units, rows.reduce((t, r) => t + Number(r['广告销量']), 0));
      assert.deepEqual([d.cur, d.fx, d.src, d.country], ['USD', 7.1, 'api', '美国']);
    }
    assert.equal(db.length, 4);
    // 广告看板照常取数（父 ASIN 由 MSKU 补）
    const rep = (await request(server()).get('/api/ads/daily?period=2026-11').set(admin).expect(200)).body;
    assert.ok(JSON.stringify(rep).includes('B0TOYT0100'));
  });

  it('搜索词报告：投放取关键词或表达式，自动投放记“自动”；MSKU 按同一广告组的推广商品补上，补不上的提示', async () => {
    const out = (await upload('ads_api_search_terms', 'ads_sp_search_terms_toys_2026-11.json', '玩具店-US').expect(201)).body;
    await upload('ads_api_search_terms', 'ads_sp_search_terms_lights_2026-11.json', '灯具店-US').expect(201);
    const [b] = (await pool.query(`SELECT issues FROM platform_ingest.batches WHERE id = $1`, [out.batchId ?? out.batch?.id ?? out.id])).rows;
    assert.ok(b.issues.warnings.some((w: string) => /1 行找不到推广商品/.test(w)), JSON.stringify(b.issues.warnings));
    const src = csv('search_terms_2026-10_11.csv').filter((r) => r['结束日期'].startsWith('2026-11'));
    const db = (await pool.query(
      `SELECT search_term AS t, campaign, ad_group AS g, targeting, match_type AS m, msku, spend::float8 AS spend FROM l2_keywords.search_terms WHERE active AND source = 'api'`,
    )).rows;
    assert.equal(db.length, src.length + 1);
    for (const r of src) {
      const x = db.find((d) => d.t === r['客户搜索词'] && d.g === r['广告组'] && d.targeting === r['投放'] && d.m === r['匹配类型']);
      assert.ok(x, `${r['广告组']} ${r['客户搜索词']}`);
      assert.equal(x.msku, r['MSKU']);
      assert.ok(Math.abs(x.spend - Number(r['花费'])) < 0.04);
    }
    assert.equal(db.find((d) => d.g === 'auto-test')!.msku, '');
    // 关键词批处理作业照常运行
    const run = (await request(server()).post('/api/keywords/runs').set(admin).send({ period: '2026-11' }).expect(201)).body;
    assert.ok(run.run?.id);
  });

  it('解析：只收按日报告、缺店铺标签报错、匹配类型归一；缺汇率整批回滚', async () => {
    const aoa = await readTable('x.json', Buffer.from(JSON.stringify([
      { startDate: '2026-11-01', endDate: '2026-11-30', advertisedSku: 'A', cost: 1 },
      { date: '2026-11-02', campaignName: 'c', adGroupName: 'g', promotedSku: 'B', promotedAsin: 'b0x', cost: '2.5', sales: 10, purchases: 1, unitsSold: 2, campaignBudgetCurrencyCode: 'usd' },
    ])));
    const p = adsProductImporter.parse(aoa, { label: 'S' });
    assert.equal(p.rows.length, 1);
    assert.deepEqual(p.rows[0].values.slice(3, 4).concat(p.rows[0].values.slice(6, 8), p.rows[0].values.slice(11, 15), p.rows[0].values[16]), ['SD', 'B', 'B0X', 2.5, 1, 2, 10, 'USD']);
    assert.ok(p.issues.warnings.some((w) => /SUMMARY/.test(w)));
    assert.match(adsProductImporter.parse(aoa, { label: '' }).fatal!, /店铺/);
    assert.match(adsSearchTermImporter.parse(await readTable('x.csv', Buffer.from('a,b\n1,2')), { label: 'S' }).fatal!, /json/);
    assert.deepEqual(['EXACT', 'TARGETING_EXPRESSION', 'TARGETING_EXPRESSION_PREDEFINED'].map((m, i) => matchTypeOf(m, ['x', 'asin="B0X"', 'close-match'][i])), ['EXACT', 'ASIN', '自动']);
    const bad = Buffer.from(JSON.stringify([{ date: '2026-11-03', campaignName: 'c', adGroupName: 'g', advertisedSku: 'T01-A-US', cost: 1, campaignBudgetCurrencyCode: 'XYZ' }]));
    const res = await request(server()).post('/api/ingest/batches').set(admin).send({ importer: 'ads_api_product', fileName: 'x.json', content: bad.toString('base64'), label: '玩具店-US', mode: 'merge' }).expect(400);
    assert.match(res.body.message, /缺少汇率：XYZ/);
    const [{ n }] = (await pool.query(`SELECT count(*)::int AS n FROM l2_ads.ad_daily WHERE day = '2026-11-03' AND currency = 'XYZ'`)).rows;
    assert.equal(n, 0);
  });

  it('覆盖模式重拉：归因回补的新值替换旧值；同一天还有领星来源时提示重复', async () => {
    const file = JSON.parse(readFileSync(join(STAGE, 'ads_sp_product_toys_2026-11.json'), 'utf8')) as Record<string, unknown>[];
    const first: Record<string, unknown> = { ...file[0], sales7d: Number(file[0].sales7d) + 10 };
    const content = Buffer.from(JSON.stringify([first])).toString('base64');
    await request(server()).post('/api/ingest/batches').set(admin).send({ importer: 'ads_api_product', fileName: 'again.json', content, label: '玩具店-US', mode: 'replace' }).expect(201);
    const rows = (await pool.query(
      `SELECT active, ad_sales::float8 AS s FROM l2_ads.ad_daily WHERE day = $1 AND campaign = $2 AND ad_group = $3 AND msku = $4 AND source = 'api' ORDER BY id`,
      [first.date, first.campaignName, first.adGroupName, first.advertisedSku],
    )).rows;
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((r) => r.active), [false, true]);
    assert.ok(Math.abs(rows[1].s - rows[0].s - 71) < 0.01);
    await importStage2Demo(pool, STAGE, () => undefined); // 领星格式的同一份广告日报
    const again = (await request(server()).post('/api/ingest/batches').set(admin).send({ importer: 'ads_api_product', fileName: 'again2.json', content: Buffer.from(JSON.stringify([{ ...first, sales7d: 1 }])).toString('base64'), label: '玩具店-US', mode: 'replace' }).expect(201)).body;
    const [b] = (await pool.query(`SELECT issues FROM platform_ingest.batches WHERE importer = 'ads_api_product' ORDER BY id DESC LIMIT 1`)).rows;
    assert.ok(b.issues.warnings.some((w: string) => /重复计算/.test(w)), JSON.stringify(again));
  });
});
