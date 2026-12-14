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
import { importDemoFacts, importStage3cDemo, importStage3dDemo, importStage3eDemo, seedDemo } from '../src/seed/demo-seed';
import { flattenJson, unflattenJson } from '../src/platform/ingest/parse';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE = join(REPO, 'app/seed/demo');

/** 库存规划报告（制表符）：只放部分列，其余列缺省 */
const planFile = (header: string[], rows: (string | number)[][]) => Buffer.from([header, ...rows].map((r) => r.join('\t')).join('\n')).toString('base64');

describe('阶段 3 S3：FBA 库存与库龄（库存规划报告）、Review 主题与趋势（Customer Feedback API）', () => {
  let app: INestApplication;
  let pool: Pool;
  type H = { Authorization: string };
  let admin: H, qin: H, lv: H, chen: H, zhang: H;
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  const account = async (empNo: string, username: string) => {
    await request(server()).post(`/api/org/employees/${empNo}/account`).set(admin).send({ username, password: `${username}-pw-123` }).expect(201);
    return login(username, `${username}-pw-123`);
  };
  const get = async (h: H, path: string) => (await request(server()).get(path).set(h).expect(200)).body;
  const upload = async (importer: string, fileName: string, content: string, label: string, mode = 'merge') =>
    (await request(server()).post('/api/ingest/batches').set(admin).send({ importer, fileName, content, label, mode }).expect(201)).body;
  const todos = async (h: H, kind: string) => {
    const d = await get(h, '/api/todos');
    return ((d.items ?? d) as { kind: string; title: string }[]).filter((x) => x.kind === kind).map((x) => x.title);
  };

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await importStage3cDemo(pool, STAGE, () => undefined);
    await importStage3dDemo(pool, STAGE, () => undefined);
    await importStage3eDemo(pool, STAGE, () => undefined);
    admin = await login('admin', 'pw-test');
    qin = await account('E601', 'qinkf');
    lv = await account('E101', 'lvmg');
    chen = await account('E201', 'chen');
    zhang = await account('E102', 'zhang');
  });

  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('库存规划报告：总库存 = 可售 + 预留 + 不可售，库龄并入 8 段；成本、负责人、父 ASIN 按销售明细与主数据补', async () => {
    const rows = (
      await pool.query(
        `SELECT msku, source, shop, marketplace, currency, parent_asin, sku, owner, category, total::float8, available::float8, reserved::float8, unsellable::float8,
                unit_cost::float8, unit_firstleg::float8, stock_cost::float8, cost_source, age_181_270::float8 + age_271_330::float8 AS a181
           FROM l2_supply.fba_stock WHERE active AND source = 'SP' ORDER BY msku`,
      )
    ).rows;
    assert.equal(rows.length, 12);
    const t01 = rows.find((r) => r.msku === 'T01-A-US')!;
    assert.equal(t01.total, t01.available + t01.reserved + t01.unsellable);
    assert.deepEqual([t01.shop, t01.marketplace, t01.currency, t01.parent_asin, t01.sku, t01.owner, t01.category], ['玩具店-US', 'US', 'USD', 'B0TOYT0100', 'KKD-T01-A', '张三', '玩具']);
    // 单位成本取 04 号销售明细最近月份（与领星导出的 22.72 + 7.81 一致）
    assert.deepEqual([t01.unit_cost, t01.unit_firstleg, t01.cost_source], [22.72, 7.81, 'sales']);
    assert.equal(t01.stock_cost, Math.round(t01.total * (22.72 + 7.81) * 100) / 100);
    // 报告文件 181–330 天 = 181–270 + 271–330
    const src = readFileSync(join(STAGE, 'sp_fba_inventory_lights_2026-12-07.txt'), 'utf8').trim().split('\n').map((l) => l.split('\t'));
    const h = src[0];
    const l02 = src.find((r) => r[h.indexOf('sku')] === 'L02-A-US')!;
    assert.equal(rows.find((r) => r.msku === 'L02-A-US')!.a181, Number(l02[h.indexOf('inv-age-181-to-330-days')]));
  });

  it('库存镜像：最新快照取 SP-API（两个店铺）；同一快照日有 SP 数据时不用领星导出，回滚后恢复', async () => {
    const inv = await get(admin, '/api/supply/inventory');
    assert.equal(inv.fbaDate, '2026-12-07');
    assert.deepEqual(inv.fbaSource.map((x: { source: string }) => x.source), ['SP']);
    assert.deepEqual(inv.fbaSource[0].shops.sort(), ['灯具店-US', '玩具店-US']);
    assert.equal(inv.fbaSource[0].noCost, 0);
    const l02 = inv.parents.find((p: { parentAsin: string }) => p.parentAsin === 'B0LGTL0200');
    assert.ok(l02.aged180Share > 0.25, '智能氛围灯库龄 > 180 天占比上升');
    const old = await get(admin, '/api/supply/inventory?snap=2026-11-30');
    assert.deepEqual(old.fbaSource.map((x: { source: string }) => x.source), ['LX']);
    const lxUnits = old.totals.fbaUnits;

    // 同日（11-30）补一份只有一个 MSKU 的 SP 报告：该日只用 SP，领星导出不再计入；没有成本的 MSKU 给出警告
    const header = ['snapshot-date', 'sku', 'fnsku', 'asin', 'available', 'Total Reserved Quantity', 'unfulfillable-quantity', 'inbound-quantity', 'inv-age-0-to-90-days', 'inv-age-91-to-180-days', 'inv-age-181-to-270-days', 'inv-age-271-to-365-days', 'estimated-excess-quantity', 'estimated-storage-cost-next-month', 'currency', 'marketplace'];
    const b = await upload(
      'sp_fba_inventory',
      'plan.txt',
      planFile(header, [
        ['2026-11-30', 'T01-A-US', 'X00T01A9K', 'B0TOYT01A0', 100, 5, 1, 30, 80, 10, 10, 6, 0, '12.50', 'USD', 'US'],
        ['2026-11-30', 'ZZ-NEW-US', 'X00ZZ', 'B0ZZZZZZZZ', 10, 0, 0, 0, 10, 0, 0, 0, 0, '1.00', 'USD', 'US'],
      ]),
      '玩具店-US',
    );
    assert.equal(b.inserted, 2);
    assert.ok(b.issues.warnings.some((w: string) => w.includes('ZZ-NEW-US')), JSON.stringify(b.issues.warnings));
    const [row] = (await pool.query(`SELECT age_0_30::float8 AS a0, age_181_270::float8 AS a181, age_271_330::float8 AS a271, inbound::float8 AS inbound, cost_source FROM l2_supply.fba_stock WHERE batch_id = $1 AND msku = 'T01-A-US'`, [b.batchId])).rows;
    // 旧版列（0–90、271–365）也能落到 8 段；只有 inbound-quantity 时作为在途
    assert.deepEqual([row.a0, row.a181, row.a271, row.inbound, row.cost_source], [80, 10, 6, 30, 'sales']);
    const same = await get(admin, '/api/supply/inventory?snap=2026-11-30');
    assert.deepEqual(same.fbaSource.map((x: { source: string }) => x.source), ['SP']);
    assert.equal(same.totals.fbaUnits, 106 + 10);
    assert.equal(same.fbaSource[0].noCost, 1);
    await request(server()).post(`/api/ingest/batches/${b.batchId}/rollback`).set(admin).expect(201);
    assert.equal((await get(admin, '/api/supply/inventory?snap=2026-11-30')).totals.fbaUnits, lxUnits);
  });

  it('JSON 还原：路径, 值 → 对象；单个响应或 payload 外壳都能导入；批次标签可覆盖快照日', async () => {
    const o = { a: [{ b: 1 }, { b: 'x', c: [true] }], d: { e: 'f' } };
    assert.deepEqual(unflattenJson([['path', 'value'], ...flattenJson(o)]), { a: [{ b: 1 }, { b: 'x', c: ['TRUE'] }], d: { e: 'f' } });
    const one = JSON.parse(readFileSync(join(STAGE, 'review_topics_2026-12-06.json'), 'utf8'))[0];
    const b = await upload('sp_review_topics', 'one.json', Buffer.from(JSON.stringify({ payload: one })).toString('base64'), '2026-12-13');
    assert.ok(b.inserted > 0);
    const [{ d }] = (await pool.query(`SELECT DISTINCT snap_date::text AS d FROM l2_cs.review_topics WHERE batch_id = $1`, [b.batchId])).rows;
    assert.equal(d, '2026-12-13');
    await request(server()).post(`/api/ingest/batches/${b.batchId}/rollback`).set(admin).expect(201);
    const bad = await request(server()).post('/api/ingest/batches').set(admin).send({ importer: 'sp_review_topics', fileName: 'x.json', content: Buffer.from('{"foo":1}').toString('base64'), label: '' }).expect(400);
    assert.match(bad.body.message, /topics/);
  });

  it('Review 主题按父 ASIN 汇总：父体指标、子体明细、6 个月趋势；负面主题上升进待办（按数据范围）', async () => {
    const r = await get(qin, '/api/cs/reviews');
    assert.equal(r.risePts, 5);
    assert.deepEqual(r.marketplaces, ['US']);
    assert.equal(r.rows.length, 6);
    const phone = r.rows[0];
    assert.equal(phone.parentAsin, 'B0TOYT0200', '有上升主题的排在前面');
    assert.equal(phone.children.length, 2);
    const stop = phone.negative[0];
    assert.deepEqual([stop.topic, stop.mentions, stop.occurrence, stop.starImpact, stop.rise, stop.rising], ['Stopped working', 119, 16.4, -0.31, 7.3, true]);
    assert.deepEqual(stop.trend.map((t: { month: string }) => t.month), ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']);
    assert.equal(stop.children.reduce((t: number, c: { mentions: number }) => t + c.mentions, 0), 119);
    assert.ok(stop.snippets.length >= 2);
    const star = r.rows.find((x: { parentAsin: string }) => x.parentAsin === 'B0LGTL0300');
    assert.deepEqual(star.negative.map((t: { topic: string }) => t.topic), ['Brightness', 'Not as pictured']);
    assert.deepEqual(star.rising, [], '占比高但平稳，不预警');

    // 数据范围：灯具事业部经理只看到灯具父 ASIN；没有客服权限的运营 403
    const c = await get(chen, '/api/cs/reviews');
    assert.ok(c.rows.length > 0 && c.rows.every((x: { parentAsin: string }) => x.parentAsin.startsWith('B0LGTL')));
    await request(server()).get('/api/cs/reviews').set(zhang).expect(403);
    assert.equal((await get(qin, '/api/cs/reviews?parent=B0LGTL0300')).rows.length, 1);
    await request(server()).get('/api/cs/reviews?parent=bad').set(qin).expect(400);

    const t = ['儿童玩具手机（US）负面 Review 主题上升：Stopped working'];
    assert.deepEqual(await todos(qin, 'cs_review_rising'), t);
    assert.deepEqual(await todos(lv, 'cs_review_rising'), t, '玩具事业部经理');
    assert.deepEqual(await todos(chen, 'cs_review_rising'), [], '数据范围不含玩具');
    assert.deepEqual(await todos(zhang, 'cs_review_rising'), []);
  });
});
