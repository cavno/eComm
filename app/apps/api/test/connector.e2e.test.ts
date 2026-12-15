import 'reflect-metadata';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { importDemoFacts, importStage3aDemo, seedDemo } from '../src/seed/demo-seed';
import { ConnectorService } from '../src/platform/connector/connector.service';
import { FetchLike, SpApiClient } from '../src/platform/connector/spapi.client';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE = join(REPO, 'app/seed/demo');

/** 录制式的假 SP-API：按 URL 与方法返回固定响应，记录每次调用。 */
function fakeAmazon() {
  const calls: { method: string; url: string; headers: Record<string, string>; body?: string }[] = [];
  const reports = new Map<string, { type: string; polls: number; doc: string; final: 'DONE' | 'CANCELLED' | 'FATAL' }>();
  const docs = new Map<string, { body: Buffer; gzip: boolean; charset?: string }>();
  let seq = 0;
  let throttleNext = 0;
  const files: Record<string, string> = {
    GET_SELLER_FEEDBACK_DATA: 'cs_feedback_toys_2026-09_11.txt',
    GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA: 'cs_fba_returns_toys_2026-09_11.txt',
    GET_V2_SELLER_PERFORMANCE_REPORT: 'cs_health_v2_toys_2026-11.json',
    GET_V1_SELLER_PERFORMANCE_REPORT: 'cs_health_v1_toys_2026-11.xml',
    GET_AMAZON_FULFILLED_SHIPMENTS_DATA_GENERAL: 'shipments_toys_2026-11.txt',
    GET_FBA_INVENTORY_PLANNING_DATA: 'sp_fba_inventory_toys_2026-12-07.txt',
    GET_FBA_REIMBURSEMENTS_DATA: 'sp_reimbursements_toys_2026-12-07.txt',
    GET_MERCHANT_LISTINGS_ALL_DATA: 'listings/sp_listings_toys_2026-12-07.txt',
    GET_FLAT_FILE_ALL_ORDERS_DATA_BY_LAST_UPDATE_GENERAL: 'orders_toys_2026-11.txt',
  };
  // Data Kiosk：11 月的查询分两页（前 3 行 + 后 3 行），12 月的查询没有数据，10 月的查询出错
  const econ = readFileSync(join(STAGE, 'sp_economics_toys_2026-11.jsonl'), 'utf8').trim().split('\n');
  const queries = new Map<string, { body: { query: string; paginationToken?: string }; polls: number }>();
  // Customer Feedback API：按 ASIN 返回 Demo 响应；没有的 ASIN 返回 404（Review 不足）
  const cf = {
    topics: JSON.parse(readFileSync(join(STAGE, 'review_topics_2026-12-06.json'), 'utf8')) as { asin: string }[],
    trends: JSON.parse(readFileSync(join(STAGE, 'review_trends_2026-12-06.json'), 'utf8')) as { asin: string }[],
  };
  // Amazon Ads API（报告 v3）：按报告类型返回 Demo 文件；同样的请求在生成中再发返回 425
  const adsFiles: Record<string, string> = {
    spAdvertisedProduct: 'ads_sp_product_toys_2026-11.json',
    sdAdvertisedProduct: 'ads_sd_product_toys_2026-11.json',
    spSearchTerm: 'ads_sp_search_terms_toys_2026-11.json',
  };
  const adsReports = new Map<string, { type: string; polls: number; name: string }>();
  let adsFail = '';
  const res = (status: number, body: string | Buffer, ct = 'application/json') => ({
    status,
    headers: { get: (n: string) => (n.toLowerCase() === 'content-type' ? ct : null) },
    text: async () => body.toString(),
    arrayBuffer: async () => {
      const b = Buffer.isBuffer(body) ? body : Buffer.from(body);
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    },
  });
  const fetchImpl: FetchLike = async (url, init = {}) => {
    calls.push({ method: init.method ?? 'GET', url, headers: init.headers ?? {}, body: init.body });
    if (url === 'https://api.amazon.com/auth/o2/token') {
      const p = new URLSearchParams(init.body ?? '');
      if (p.get('refresh_token') === 'bad') return res(400, '{"error":"invalid_grant"}');
      return res(200, JSON.stringify({ access_token: `at-${p.get('refresh_token')}`, expires_in: 3600 }));
    }
    if (url.startsWith('https://s3.example/')) {
      const d = docs.get(url.slice('https://s3.example/'.length))!;
      return res(200, d.gzip ? gzipSync(d.body) : d.body, `text/plain; charset=${d.charset ?? 'UTF-8'}`);
    }
    const u = new URL(url);
    if (throttleNext > 0) {
      throttleNext--;
      return res(429, JSON.stringify({ errors: [{ code: 'QuotaExceeded', message: 'You exceeded your quota' }] }));
    }
    if (u.host === 'advertising-api.amazon.com') {
      if (u.pathname === '/v2/profiles')
        return res(200, JSON.stringify([
          { profileId: 1234567890123, countryCode: 'US', currencyCode: 'USD', timezone: 'America/Los_Angeles', accountInfo: { marketplaceStringId: 'ATVPDKIKX0DER', id: 'A1SELLER', type: 'seller', name: '玩具店' } },
          { profileId: 2234567890123, countryCode: 'CA', currencyCode: 'CAD', timezone: 'America/Los_Angeles', accountInfo: { marketplaceStringId: 'A2EUQ1WTGCTBG2', id: 'A1SELLER', type: 'seller', name: '玩具店' } },
        ]));
      if (u.pathname === '/reporting/reports' && init.method === 'POST') {
        const b = JSON.parse(init.body!) as { name: string; configuration: { reportTypeId: string } };
        const same = [...adsReports.entries()].find(([, r]) => r.name === b.name && r.polls < 2);
        if (same) return res(425, JSON.stringify({ code: '425', detail: `The Request is a duplicate of : ${same[0]}` }));
        const id = `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
        adsReports.set(id, { type: b.configuration.reportTypeId, polls: 0, name: b.name });
        return res(200, JSON.stringify({ reportId: id, status: 'PENDING' }));
      }
      const m = /^\/reporting\/reports\/([\w-]+)$/.exec(u.pathname);
      if (m) {
        const r = adsReports.get(m[1])!;
        if (++r.polls < 2) return res(200, JSON.stringify({ reportId: m[1], status: 'PROCESSING', url: null }));
        if (r.type === adsFail) return res(200, JSON.stringify({ reportId: m[1], status: 'FAILED', failureReason: 'Report generation failed' }));
        docs.set(`A${m[1]}`, { body: readFileSync(join(STAGE, adsFiles[r.type])), gzip: true });
        return res(200, JSON.stringify({ reportId: m[1], status: 'COMPLETED', url: `https://s3.example/A${m[1]}` }));
      }
      return res(404, '{}');
    }
    if (u.pathname === '/reports/2021-06-30/reports' && init.method === 'POST') {
      const b = JSON.parse(init.body!) as { reportType: string };
      const id = `R${++seq}`;
      const doc = `D${seq}`;
      const file = files[b.reportType];
      reports.set(id, { type: b.reportType, polls: 0, doc, final: file ? 'DONE' : 'CANCELLED' });
      if (file) docs.set(doc, { body: readFileSync(join(STAGE, file)), gzip: b.reportType !== 'GET_V1_SELLER_PERFORMANCE_REPORT' });
      return res(202, JSON.stringify({ reportId: id }));
    }
    if (u.pathname === '/reports/2021-06-30/reports' && (init.method ?? 'GET') === 'GET') {
      // 结算报告：两份已生成
      const v2 = [
        ['settlement-id', 'settlement-start-date', 'settlement-end-date', 'deposit-date', 'total-amount', 'currency', 'transaction-type', 'order-id', 'posted-date', 'sku', 'price-type', 'price-amount'],
        ['900001', '2026-11-01T00:00:00+00:00', '2026-11-15T00:00:00+00:00', '2026-11-17T00:00:00+00:00', '40.00', 'USD', '', '', '', '', '', ''],
        ['900001', '', '', '', '', '', 'Order', '111-9000000-0000001', '2026-11-05T10:00:00+00:00', 'T01-A-US', 'Principal', '40.00'],
      ].map((r) => r.join('\t')).join('\n');
      for (const d of ['S1', 'S2']) if (!docs.has(d)) docs.set(d, { body: Buffer.from(v2), gzip: false });
      return res(200, JSON.stringify({ reports: [{ reportId: 'SR1', reportDocumentId: 'S1' }, { reportId: 'SR2', reportDocumentId: 'S2' }, { reportId: 'SR3' }] }));
    }
    const fb = /^\/customerFeedback\/2024-06-01\/items\/(\w+)\/reviews\/(topics|trends)$/.exec(u.pathname);
    if (fb) {
      const hit = cf[fb[2] as 'topics' | 'trends'].find((x) => x.asin === fb[1]);
      return hit ? res(200, JSON.stringify(hit)) : res(404, JSON.stringify({ errors: [{ code: 'NotFound', message: 'Not enough reviews' }] }));
    }
    if (u.pathname === '/dataKiosk/2023-11-15/queries' && init.method === 'POST') {
      const id = `Q${++seq}`;
      queries.set(id, { body: JSON.parse(init.body!), polls: 0 });
      return res(202, JSON.stringify({ queryId: id }));
    }
    let m = /^\/dataKiosk\/2023-11-15\/queries\/(\w+)$/.exec(u.pathname);
    if (m) {
      const q = queries.get(m[1])!;
      if (++q.polls < 2) return res(200, JSON.stringify({ queryId: m[1], processingStatus: 'IN_QUEUE' }));
      if (q.body.query.includes('startDate:"2026-10-01"')) {
        docs.set(`E${m[1]}`, { body: Buffer.from('{"errorMessage":"Invalid marketplace"}'), gzip: false });
        return res(200, JSON.stringify({ queryId: m[1], processingStatus: 'FATAL', errorDocumentId: `E${m[1]}` }));
      }
      if (!q.body.query.includes('startDate:"2026-11-01"')) return res(200, JSON.stringify({ queryId: m[1], processingStatus: 'DONE' }));
      const second = q.body.paginationToken === 'tok2';
      docs.set(`K${m[1]}`, { body: Buffer.from((second ? econ.slice(3) : econ.slice(0, 3)).join('\n')), gzip: true });
      return res(200, JSON.stringify({ queryId: m[1], processingStatus: 'DONE', dataDocumentId: `K${m[1]}`, ...(second ? {} : { pagination: { nextToken: 'tok2' } }) }));
    }
    m = /^\/dataKiosk\/2023-11-15\/documents\/(\w+)$/.exec(u.pathname);
    if (m) return res(200, JSON.stringify({ documentId: m[1], documentUrl: `https://s3.example/${m[1]}` }));
    m = /^\/reports\/2021-06-30\/reports\/(\w+)$/.exec(u.pathname);
    if (m) {
      const r = reports.get(m[1])!;
      r.polls++;
      if (r.polls < 2) return res(200, JSON.stringify({ reportId: m[1], processingStatus: 'IN_PROGRESS' }));
      return res(200, JSON.stringify({ reportId: m[1], processingStatus: r.final, ...(r.final === 'DONE' ? { reportDocumentId: r.doc } : {}) }));
    }
    m = /^\/reports\/2021-06-30\/documents\/(\w+)$/.exec(u.pathname);
    if (m) {
      const d = docs.get(m[1])!;
      return res(200, JSON.stringify({ reportDocumentId: m[1], url: `https://s3.example/${m[1]}`, ...(d.gzip ? { compressionAlgorithm: 'GZIP' } : {}) }));
    }
    return res(404, '{}');
  };
  return { fetchImpl, calls, throttle: (n: number) => (throttleNext = n), failAds: (t: string) => (adsFail = t) };
}

describe('SP-API 连接器（离线：录制式假接口）：授权店铺 → 排任务 → 请求 / 轮询 / 下载 → 现有导入器', () => {
  let app: INestApplication;
  let pool: Pool;
  type H = { Authorization: string };
  let admin: H, zhang: H;
  let svc: ConnectorService;
  let client: SpApiClient;
  let fake: ReturnType<typeof fakeAmazon>;
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  /** 让所有未完成任务立即到期，再推进一轮 */
  const due = async () => {
    await pool.query(`UPDATE platform_connector.jobs SET next_at = now() - interval '1 second' WHERE status IN ('pending','requested','done')`);
    client.resetLimits();
    return svc.tick();
  };

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    admin = await login('admin', 'pw-test');
    await request(server()).post('/api/org/employees/E102/account').set(admin).send({ username: 'zhang', password: 'zhang-pw-123' }).expect(201);
    zhang = await login('zhang', 'zhang-pw-123');
    svc = app.get(ConnectorService);
    client = app.get(SpApiClient);
  });
  beforeEach(() => {
    fake = fakeAmazon();
    client.fetchImpl = fake.fetchImpl;
    client.resetLimits();
    svc.env = { SPAPI_CLIENT_ID: 'amzn1.application-oa2-client.x', SPAPI_CLIENT_SECRET: 'secret', SPAPI_REFRESH_TOKEN_TOYS_US: 'rt-toys' };
  });
  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('登记授权店铺：只存环境变量名，不收 token 本身；状态只报凭据有无', async () => {
    await request(server()).post('/api/connector/accounts').set(admin).send({ shopCode: '玩具店-US', region: 'na', marketplaceIds: ['ATVPDKIKX0DER'], refreshTokenEnv: 'Atzr|IwEB...' }).expect(400);
    await request(server()).post('/api/connector/accounts').set(admin).send({ shopCode: '玩具店-US', region: 'cn', marketplaceIds: ['ATVPDKIKX0DER'], refreshTokenEnv: 'X' }).expect(400);
    await request(server()).post('/api/connector/accounts').set(zhang).send({ shopCode: '玩具店-US' }).expect(403);
    await request(server())
      .post('/api/connector/accounts')
      .set(admin)
      .send({ shopCode: '玩具店-US', region: 'na', marketplaceIds: ['ATVPDKIKX0DER'], refreshTokenEnv: 'SPAPI_REFRESH_TOKEN_TOYS_US', reports: ['feedback', 'fba_returns', 'health_v2', 'health_v1', 'settlement', 'mfn_returns'] })
      .expect(201);
    const st = (await request(server()).get('/api/connector/status').set(admin).expect(200)).body;
    assert.equal(st.accounts.length, 1);
    assert.equal(st.accounts[0].tokenPresent, true, '按登记的变量名检查服务器环境');
    assert.equal(JSON.stringify(st).includes('rt-toys'), false);
    assert.deepEqual(Object.keys(st.credentials).sort(), ['adsClientId', 'adsClientSecret', 'clientId', 'clientSecret', 'enabled']);
  });

  it('排任务 → 请求 → 轮询（生成中）→ 下载解压 → 交给同一导入器；无数据的报告记为跳过', async () => {
    assert.equal(await svc.plan(new Date('2026-12-01T08:00:00Z')), 6);
    assert.equal(await svc.plan(new Date('2026-12-01T20:00:00Z')), 0, '同一天不重复排');
    const t1 = await svc.tick();
    assert.equal(t1.processed, 6);
    // 结算报告（list）：两份文档各成一个任务；没有文档号的跳过
    const lists = (await pool.query(`SELECT count(*)::int AS n FROM platform_connector.jobs WHERE report_code = 'settlement' AND plan_key LIKE '%doc:%'`)).rows[0].n;
    assert.equal(lists, 2);
    const createCalls = fake.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/reports/2021-06-30/reports'));
    assert.equal(createCalls.length, 5);
    const fb = JSON.parse(createCalls.find((c) => c.body!.includes('GET_SELLER_FEEDBACK_DATA'))!.body!);
    assert.deepEqual(fb.marketplaceIds, ['ATVPDKIKX0DER']);
    assert.equal(fb.dataStartTime, '2026-11-01T00:00:00.000Z');
    assert.equal(fb.dataEndTime, '2026-12-01T00:00:00.000Z');
    assert.equal(JSON.parse(createCalls.find((c) => c.body!.includes('V2_SELLER_PERFORMANCE'))!.body!).dataStartTime, undefined, '卖家绩效不带时间窗');
    assert.equal(createCalls[0].headers['x-amz-access-token'], 'at-rt-toys');
    assert.equal(fake.calls.filter((c) => c.url.includes('auth/o2/token')).length, 1, 'access token 缓存');

    await due(); // 第一次轮询：生成中；结算文档直接下载导入
    const t3 = await due(); // 第二次轮询：DONE → 下载 → 导入
    assert.ok(t3.byStatus.imported >= 4, JSON.stringify(t3));
    const jobs = (await pool.query(`SELECT report_code AS code, status, batch_id, rows, error FROM platform_connector.jobs ORDER BY id`)).rows;
    const by = (c: string) => jobs.filter((j) => j.code === c);
    assert.equal(by('mfn_returns')[0].status, 'skipped', '假接口对自发货退货返回 CANCELLED');
    for (const c of ['feedback', 'fba_returns', 'health_v2', 'health_v1']) assert.equal(by(c)[0].status, 'imported', c);
    const batches = (await pool.query(`SELECT importer, label, file_name FROM platform_ingest.batches WHERE file_name LIKE 'GET_%' ORDER BY id`)).rows;
    assert.ok(batches.some((b) => b.importer === 'sp_feedback' && b.label === '玩具店-US'));
    assert.ok(batches.some((b) => b.importer === 'sp_account_health' && b.file_name.endsWith('.xml')));
    // 与手动导入同一文件的结果一致
    const [{ n }] = (await pool.query(`SELECT count(*)::int AS n FROM l2_cs.feedback WHERE active AND shop = '玩具店-US'`)).rows;
    assert.equal(n, readFileSync(join(STAGE, 'cs_feedback_toys_2026-09_11.txt'), 'utf8').trim().split('\n').length - 1);
    const s = by('settlement').filter((j) => j.batch_id);
    assert.equal(s.length, 2);
    assert.equal(s[0].batch_id, s[1].batch_id, '两份相同内容的结算文档只导入一次');
    const audit = (await pool.query(`SELECT count(*)::int AS n FROM platform_audit.audit_log WHERE action = 'ingest.batch_committed' AND actor_name = 'SP-API 连接器'`)).rows[0].n;
    assert.ok(audit >= 5);
  });

  it('库存规划报告 → FBA 库存表（来源 SP）；Review 主题按子 ASIN × 站点拆任务，每周一轮，Review 不足的跳过', async () => {
    await pool.query(`DELETE FROM platform_connector.jobs`);
    await request(server())
      .post('/api/connector/accounts')
      .set(admin)
      // 加拿大站（A2EUQ1WTGCTBG2）不在 Customer Feedback API 支持范围内，不拆任务
      .send({ shopCode: '玩具店-US', region: 'na', marketplaceIds: ['ATVPDKIKX0DER', 'A2EUQ1WTGCTBG2'], refreshTokenEnv: 'SPAPI_REFRESH_TOKEN_TOYS_US', reports: ['fba_inventory', 'review_topics', 'review_trends'] })
      .expect(201);
    assert.equal(await svc.plan(new Date('2026-12-07T08:00:00Z')), 3);
    assert.equal(await svc.plan(new Date('2026-12-08T08:00:00Z')), 1, 'Review 每 7 天一轮，库存每天');
    await svc.tick();
    const asins = (await pool.query(`SELECT DISTINCT asin FROM platform_mdm.listings WHERE shop_code = '玩具店-US'`)).rowCount!;
    const kids = (await pool.query(`SELECT report_code, params FROM platform_connector.jobs WHERE params IS NOT NULL`)).rows;
    assert.equal(kids.length, asins * 2, '主题、趋势各按子 ASIN 一个任务');
    assert.ok(kids.every((k) => k.params.marketplaceId === 'ATVPDKIKX0DER'));
    for (let i = 0; i < 4; i++) await due();
    const jobs = (await pool.query(`SELECT report_code AS code, status, error, params FROM platform_connector.jobs WHERE params IS NOT NULL OR report_code = 'fba_inventory' ORDER BY id`)).rows;
    const withData = new Set(['B0TOYT01A0', 'B0TOYT01B0', 'B0TOYT02A0', 'B0TOYT02B0', 'B0TOYT03A0', 'B0TOYT03B0']);
    for (const j of jobs.filter((x) => x.params)) assert.equal(j.status, withData.has(j.params.asin) ? 'imported' : 'skipped', `${j.code} ${j.params.asin} ${j.error}`);
    assert.ok(jobs.filter((x) => x.code === 'fba_inventory').every((x) => x.status === 'imported'));
    const call = fake.calls.find((c) => c.url.includes('/reviews/topics'))!;
    assert.match(call.url, /marketplaceId=ATVPDKIKX0DER/);
    assert.match(call.url, /sortBy=MENTIONS/);
    const [{ n, cost }] = (await pool.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE cost_source = 'sales')::int AS cost FROM l2_supply.fba_stock WHERE active AND source = 'SP' AND shop = '玩具店-US'`)).rows;
    assert.deepEqual([n, cost], [6, 6]);
    const [{ t }] = (await pool.query(`SELECT count(DISTINCT asin)::int AS t FROM l2_cs.review_topics WHERE active`)).rows;
    assert.equal(t, 6);
    const st = (await request(server()).get('/api/connector/status').set(admin).expect(200)).body;
    assert.equal(st.reports.find((r: { code: string }) => r.code === 'review_topics').everyDays, 7);
  });

  it('赔偿报告按 30 天窗口拉取；全部 Listing 报告只传一个站点、以请求日为快照日', async () => {
    await pool.query(`DELETE FROM platform_connector.jobs`);
    await request(server())
      .post('/api/connector/accounts')
      .set(admin)
      .send({ shopCode: '玩具店-US', region: 'na', marketplaceIds: ['ATVPDKIKX0DER', 'A2EUQ1WTGCTBG2'], refreshTokenEnv: 'SPAPI_REFRESH_TOKEN_TOYS_US', reports: ['reimbursements', 'listings'] })
      .expect(201);
    assert.equal(await svc.plan(new Date('2026-12-08T08:00:00Z')), 2);
    for (let i = 0; i < 4; i++) await due();
    const jobs = (await pool.query(`SELECT report_code AS code, status, error FROM platform_connector.jobs ORDER BY id`)).rows;
    for (const j of jobs) assert.equal(j.status, 'imported', `${j.code} ${j.error}`);
    const creates = fake.calls.filter((c) => c.url.endsWith('/reports/2021-06-30/reports') && c.method === 'POST').map((c) => JSON.parse(c.body!));
    const lst = creates.filter((b) => b.reportType === 'GET_MERCHANT_LISTINGS_ALL_DATA').at(-1);
    assert.deepEqual(lst.marketplaceIds, ['ATVPDKIKX0DER']);
    assert.equal(lst.dataStartTime, undefined);
    const rb = creates.filter((b) => b.reportType === 'GET_FBA_REIMBURSEMENTS_DATA').at(-1);
    assert.equal(rb.marketplaceIds.length, 2);
    assert.equal(rb.dataStartTime, '2026-11-08T00:00:00.000Z');
    const [snap] = (await pool.query(`SELECT shop, snap_date::text AS d, count(*)::int AS n FROM l2_listing.snapshots WHERE active GROUP BY 1, 2`)).rows;
    assert.deepEqual(snap, { shop: '玩具店-US', d: '2026-12-08', n: 6 });
    const [{ n }] = (await pool.query(`SELECT count(*)::int AS n FROM l2_finance.reimbursements WHERE active AND shop = '玩具店-US'`)).rows;
    assert.equal(n, 4);
  });

  it('订单报告按最后更新拉取、按“替换”导入；Data Kiosk 经济数据：按月查询、分页、无数据跳过、错误文档', async () => {
    await pool.query(`DELETE FROM platform_connector.jobs`);
    await request(server())
      .post('/api/connector/accounts')
      .set(admin)
      .send({ shopCode: '玩具店-US', region: 'na', marketplaceIds: ['ATVPDKIKX0DER'], refreshTokenEnv: 'SPAPI_REFRESH_TOKEN_TOYS_US', reports: ['orders', 'economics'] })
      .expect(201);
    // 12-05：订单 1 个；经济数据 本月（12-01~12-04）+ 上月全月（月初 10 天内）
    assert.equal(await svc.plan(new Date('2026-12-05T08:00:00Z')), 3);
    // 12-20：上月不再重查
    assert.equal(await svc.plan(new Date('2026-12-20T08:00:00Z')), 2);
    // 11-01：昨天是 10 月末，只查 10 月全月（假接口返回错误文档）
    assert.equal(await svc.plan(new Date('2026-11-01T08:00:00Z')), 2);
    for (let i = 0; i < 6; i++) await due();
    const jobs = (await pool.query(`SELECT id, report_code AS code, status, error, params, batch_id FROM platform_connector.jobs ORDER BY id`)).rows;
    const kiosk = jobs.filter((j) => j.code === 'economics');
    const nov = kiosk.filter((j) => j.params.start === '2026-11-01');
    assert.deepEqual(nov.map((j) => [j.params.page, j.status]), [[1, 'imported'], [2, 'imported']], JSON.stringify(nov));
    assert.ok(kiosk.filter((j) => j.params.start === '2026-12-01').every((j) => j.status === 'skipped' && /没有数据/.test(j.error)));
    const oct = kiosk.find((j) => j.params.start === '2026-10-01')!;
    assert.equal(oct.status, 'failed');
    assert.match(oct.error, /Invalid marketplace/);
    const q = fake.calls.find((c) => c.url.endsWith('/dataKiosk/2023-11-15/queries') && c.body!.includes('2026-11-01'))!;
    const body = JSON.parse(q.body!);
    assert.match(body.query, /economics\(startDate:"2026-11-01",endDate:"2026-11-30",aggregateBy:\{date:RANGE,productId:MSKU\},marketplaceIds:\["ATVPDKIKX0DER"\]\)/);
    assert.ok(body.query.replace(/\s+/g, ' ').length <= 8000);
    assert.ok(fake.calls.some((c) => c.url.endsWith('/queries') && c.body!.includes('"paginationToken":"tok2"')), '第二页带分页令牌');
    const bm = (await pool.query(`SELECT b.mode, b.label FROM platform_ingest.batches b WHERE b.id = ANY($1) ORDER BY b.id`, [nov.map((j) => j.batch_id)])).rows;
    assert.deepEqual(bm.map((b) => b.mode), ['isolate', 'merge'], '第一页同月同店铺整体替换，后续页追加');
    const [{ n }] = (await pool.query(`SELECT count(*)::int AS n FROM l2_sales.economics WHERE active AND shop = '玩具店-US' AND period = '2026-11'`)).rows;
    assert.equal(n, 6);
    // 订单报告：替换模式（同一订单商品行覆盖旧状态）
    const ord = jobs.filter((j) => j.code === 'orders');
    assert.ok(ord.every((j) => j.status === 'imported'), JSON.stringify(ord));
    const ob = (await pool.query(`SELECT mode FROM platform_ingest.batches WHERE importer = 'sp_orders' ORDER BY id`)).rows;
    assert.ok(ob.length >= 1 && ob.every((b) => b.mode === 'replace'));
    const cr = fake.calls.filter((c) => c.url.endsWith('/reports/2021-06-30/reports') && c.method === 'POST').map((c) => JSON.parse(c.body!)).find((b) => b.reportType.includes('ALL_ORDERS'));
    assert.equal(cr.dataStartTime, '2026-12-02T00:00:00.000Z', '按最后更新、近 3 天');
  });

  it('Amazon Ads API：查广告账户、登记 profile；推广商品 / 搜索词报告按 v3 请求、轮询、下载、覆盖导入；没登记广告账户的店铺不排广告报告', async () => {
    await pool.query(`DELETE FROM platform_connector.jobs`);
    await importStage3aDemo(pool, STAGE, () => undefined); // 结算对账参数：USD 7.10
    svc.env = { ...svc.env, ADS_CLIENT_ID: 'amzn1.application-oa2-client.ads', ADS_CLIENT_SECRET: 'ads-secret', ADS_REFRESH_TOKEN_NA: 'rt-ads' };
    // 查广告账户：变量名校验；返回 profileId（字符串）与站点
    await request(server()).post('/api/connector/ads-profiles').set(admin).send({ region: 'na', refreshTokenEnv: 'Atzr|xxx' }).expect(400);
    await request(server()).post('/api/connector/ads-profiles').set(zhang).send({ region: 'na', refreshTokenEnv: 'ADS_REFRESH_TOKEN_NA' }).expect(403);
    const profiles = (await request(server()).post('/api/connector/ads-profiles').set(admin).send({ region: 'na', refreshTokenEnv: 'ADS_REFRESH_TOKEN_NA' }).expect(201)).body;
    assert.deepEqual(profiles[0], { profileId: '1234567890123', countryCode: 'US', currencyCode: 'USD', timezone: 'America/Los_Angeles', marketplaceId: 'ATVPDKIKX0DER', type: 'seller', name: '玩具店' });
    const pcall = fake.calls.find((c) => c.url.endsWith('/v2/profiles'))!;
    assert.equal(pcall.headers['amazon-advertising-api-clientid'], 'amzn1.application-oa2-client.ads');
    assert.equal(pcall.headers['amazon-advertising-api-scope'], undefined, '查账户不带 scope');
    assert.equal(pcall.headers.authorization, 'Bearer at-rt-ads');

    const ads = ['ads_sp_product', 'ads_sd_product', 'ads_sp_search_terms'];
    // profileId 与变量名要一起填
    await request(server()).post('/api/connector/accounts').set(admin).send({ shopCode: '玩具店-US', region: 'na', marketplaceIds: ['ATVPDKIKX0DER'], refreshTokenEnv: 'SPAPI_REFRESH_TOKEN_TOYS_US', reports: ads, adsProfileId: '1234567890123' }).expect(400);
    await request(server()).post('/api/connector/accounts').set(admin).send({ shopCode: '玩具店-US', region: 'na', marketplaceIds: ['ATVPDKIKX0DER'], refreshTokenEnv: 'SPAPI_REFRESH_TOKEN_TOYS_US', reports: ads }).expect(201);
    assert.equal(await svc.plan(new Date('2026-12-01T08:00:00Z')), 0, '没登记广告账户不排广告报告');
    await request(server())
      .post('/api/connector/accounts')
      .set(admin)
      .send({ shopCode: '玩具店-US', region: 'na', marketplaceIds: ['ATVPDKIKX0DER'], refreshTokenEnv: 'SPAPI_REFRESH_TOKEN_TOYS_US', reports: ads, adsProfileId: '1234567890123', adsRefreshTokenEnv: 'ADS_REFRESH_TOKEN_NA' })
      .expect(201);
    const st = (await request(server()).get('/api/connector/status').set(admin).expect(200)).body;
    assert.equal(st.accounts[0].adsTokenPresent, true);
    assert.equal(JSON.stringify(st).includes('rt-ads'), false);
    assert.equal(await svc.plan(new Date('2026-12-01T08:00:00Z')), 3);
    fake.failAds('sdAdvertisedProduct');
    await svc.tick();
    const creates = fake.calls.filter((c) => c.url === 'https://advertising-api.amazon.com/reporting/reports' && c.method === 'POST');
    assert.equal(creates.length, 3);
    const sp = JSON.parse(creates.find((c) => c.body!.includes('spAdvertisedProduct'))!.body!);
    assert.equal(sp.startDate, '2026-11-17', '近 14 天（归因回补）');
    assert.equal(sp.endDate, '2026-11-30', '到请求日前一天');
    assert.deepEqual([sp.configuration.adProduct, sp.configuration.groupBy, sp.configuration.timeUnit, sp.configuration.format], ['SPONSORED_PRODUCTS', ['advertiser'], 'DAILY', 'GZIP_JSON']);
    assert.ok(sp.configuration.columns.includes('advertisedSku') && sp.configuration.columns.includes('sales7d'));
    assert.equal(creates[0].headers['content-type'], 'application/vnd.createasyncreportrequest.v3+json');
    assert.equal(creates[0].headers['amazon-advertising-api-scope'], '1234567890123');
    // 同样的请求还在生成：425 带原报告编号，接着查那个报告
    const c = { clientId: 'amzn1.application-oa2-client.ads', clientSecret: 'ads-secret', refreshToken: 'rt-ads' };
    const dup = await client.adsCreateReport(c, 'na', '1234567890123', sp);
    assert.equal(dup.duplicate, true);
    const [{ rid }] = (await pool.query(`SELECT report_id AS rid FROM platform_connector.jobs WHERE report_code = 'ads_sp_product'`)).rows;
    assert.equal(dup.reportId, rid);

    for (let i = 0; i < 3; i++) await due();
    const jobs = (await pool.query(`SELECT report_code AS code, status, error, batch_id FROM platform_connector.jobs ORDER BY id`)).rows;
    const by = (k: string) => jobs.find((j) => j.code === k)!;
    assert.equal(by('ads_sp_product').status, 'imported', by('ads_sp_product').error);
    assert.equal(by('ads_sp_search_terms').status, 'imported', by('ads_sp_search_terms').error);
    assert.equal(by('ads_sd_product').status, 'failed');
    assert.match(by('ads_sd_product').error, /Report generation failed/);
    const bm = (await pool.query(`SELECT importer, mode, label FROM platform_ingest.batches WHERE id = ANY($1) ORDER BY importer`, [jobs.filter((j) => j.batch_id).map((j) => j.batch_id)])).rows;
    assert.deepEqual(bm, [
      { importer: 'ads_api_product', mode: 'replace', label: '玩具店-US' },
      { importer: 'ads_api_search_terms', mode: 'replace', label: '玩具店-US' },
    ]);
    const [{ n, fx }] = (await pool.query(`SELECT count(*)::int AS n, min(fx_rate)::float8 AS fx FROM l2_ads.ad_daily WHERE active AND source = 'api' AND shop = '玩具店-US'`)).rows;
    assert.deepEqual([n, fx], [JSON.parse(readFileSync(join(STAGE, 'ads_sp_product_toys_2026-11.json'), 'utf8')).length, 7.1]);
    const [{ t }] = (await pool.query(`SELECT count(*)::int AS t FROM l2_keywords.search_terms WHERE active AND source = 'api' AND shop = '玩具店-US'`)).rows;
    assert.ok(t > 0);

    // 缺 Ads 应用凭据：广告任务直接失败，提示缺哪个变量
    await pool.query(`DELETE FROM platform_connector.jobs`);
    svc.env = { SPAPI_CLIENT_ID: 'x', SPAPI_CLIENT_SECRET: 'y', SPAPI_REFRESH_TOKEN_TOYS_US: 'rt-toys' };
    await svc.plan(new Date('2026-12-02T08:00:00Z'));
    await svc.tick();
    const f = (await pool.query(`SELECT status, error FROM platform_connector.jobs WHERE report_code = 'ads_sp_product'`)).rows[0];
    assert.equal(f.status, 'failed');
    assert.match(f.error, /ADS_CLIENT_ID/);
    assert.match(f.error, /ADS_REFRESH_TOKEN_NA/);
    // 还原：后面的用例按订单 / 经济数据店铺排任务
    await request(server()).post('/api/connector/accounts').set(admin).send({ shopCode: '玩具店-US', region: 'na', marketplaceIds: ['ATVPDKIKX0DER'], refreshTokenEnv: 'SPAPI_REFRESH_TOKEN_TOYS_US', reports: ['orders', 'economics'] }).expect(201);
  });

  it('限流 429 顺延重试；缺凭据直接失败并可重试；令牌桶不足时不发请求', async () => {
    await pool.query(`DELETE FROM platform_connector.jobs`);
    await svc.plan(new Date('2026-12-02T08:00:00Z'));
    fake.throttle(1);
    await svc.tick();
    const t = (await pool.query(`SELECT report_code, status, attempts, error, next_at > now() AS later FROM platform_connector.jobs WHERE error LIKE '%429%' LIMIT 1`)).rows[0];
    assert.equal(t.status, 'pending');
    assert.equal(t.attempts, 1);
    assert.equal(t.later, true);

    svc.env = { SPAPI_CLIENT_ID: 'x' };
    await due();
    const failed = (await pool.query(`SELECT id, error FROM platform_connector.jobs WHERE status = 'failed' LIMIT 1`)).rows[0];
    assert.match(failed.error, /SPAPI_CLIENT_SECRET/);
    assert.match(failed.error, /SPAPI_REFRESH_TOKEN_TOYS_US/);
    await request(server()).post(`/api/connector/jobs/${failed.id}/retry`).set(admin).expect(201);
    await request(server()).post(`/api/connector/jobs/${failed.id}/retry`).set(admin).expect(400);

    // 令牌桶：createReport 突发 15 次后不再发请求
    client.resetLimits();
    for (let i = 0; i < 15; i++) client.take('createReport', 'k');
    assert.throws(() => client.take('createReport', 'k'), /秒后再试/);
  });

  it('下载：GZIP 解压、Cp1252 转 UTF-8', async () => {
    const latin = Buffer.from([0x43, 0x61, 0x66, 0xe9]); // “Café” in Cp1252
    client.fetchImpl = async () => ({
      status: 200,
      headers: { get: () => 'text/plain; charset=Cp1252' },
      text: async () => '',
      arrayBuffer: async () => {
        const g = gzipSync(latin);
        return g.buffer.slice(g.byteOffset, g.byteOffset + g.byteLength) as ArrayBuffer;
      },
    });
    const out = await client.download({ url: 'https://s3.example/x', compressionAlgorithm: 'GZIP' });
    assert.equal(out.toString('utf8'), 'Café');
  });
});
