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
import { DEMO_TICKETS_FILE, importStage2bDemo, seedDemo } from '../src/seed/demo-seed';
import { KpiInputRegistry } from '../src/l3/performance/kpi-input.registry';
import { validateTicketSla, DEFAULT_TICKET_SLA } from '../src/platform/ticket/ticket.config';
import { validateCertRequirement } from '../src/l2/compliance/compliance.config';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE2 = join(REPO, 'app/seed/demo');
const DEMO_DAY = '2026-12-11';
const b64 = (s: string) => Buffer.from(s).toString('base64');
/** 上海时区的日期（与服务端口径一致） */
const shDate = (d: Date) => new Date(d.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);

describe('阶段 2：任务工单与认证阻断', () => {
  let app: INestApplication;
  type H = { Authorization: string };
  let admin: H, zhou: H, zhang: H, lv: H, shi: H, han: H, yan: H, sun: H;
  const today = shDate(new Date());
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  const account = async (empNo: string, username: string) => {
    await request(server()).post(`/api/org/employees/${empNo}/account`).set(admin).send({ username, password: `${username}-pw-123` }).expect(201);
    return login(username, `${username}-pw-123`);
  };
  const todos = async (h: H) => (await request(server()).get('/api/todos').set(h).expect(200)).body.items as { kind: string; ref: string; title: string; dueAt: string | null }[];
  const post = (h: H, path: string, body: unknown = {}) => request(server()).post(path).set(h).send(body as object);

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    const pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importStage2bDemo(pool, STAGE2, () => undefined);
    await pool.end();
    admin = await login('admin', 'pw-test');
    zhou = await account('E001', 'zhou');
    zhang = await account('E102', 'zhang');
    lv = await account('E701', 'lv');
    shi = await account('E702', 'shi');
    han = await account('E402', 'han');
    yan = await account('E902', 'yan');
    sun = await account('E203', 'sun');
  });

  after(async () => {
    await app?.close();
  });

  it('配置校验：需求单类型与时限、必备认证', () => {
    assert.deepEqual(validateTicketSla(DEFAULT_TICKET_SLA), []);
    const bad = validateTicketSla({ types: { Design: { name: '', process: 'x', positions: [], sla_days: 0 } }, priority_factor: { P1: 0, P2: 1, P3: 9 } }).join('\n');
    for (const re of [/编码/, /缺少名称/, /process/, /交付岗位/, /时限/, /P1/, /P3/]) assert.match(bad, re);
    assert.match(validateCertRequirement({ requirements: { 玩具: { us: [[]] } }, remind_days: [0] }).join('\n'), /两位大写[\s\S]*非空[\s\S]*remind_days/);
  });

  it('需求单：领取 → 交付 → 退回返工 → 再交付 → 验收；待办随状态流转；职责与可见性', async () => {
    const types = (await request(server()).get('/api/tickets/types').set(zhang).expect(200)).body;
    assert.equal(types.source, 'TICKET-SLA v1');
    assert.deepEqual(types.types.find((t: { code: string }) => t.code === 'design').assignees.map((a: { empNo: string }) => a.empNo), ['E701', 'E702']);
    await post(zhang, '/api/tickets', { type: 'design', title: '' }).expect(400);
    await post(zhang, '/api/tickets', { type: 'video', title: 'x' }).expect(400);
    await post(zhang, '/api/tickets', { type: 'copy', title: 'x', assigneeEmpNo: 'E701' }).expect(400); // 美工不在文案交付岗位
    const t = (await post(zhang, '/api/tickets', { type: 'design', subtype: '主图', title: '磁性画板主图', parentAsin: 'B0TOYT0300', priority: 'P1' }).expect(201)).body;
    assert.equal(t.status, 'open');
    assert.equal(t.slaDays, 3); // 5 天 × 0.5 向上取整
    assert.equal(t.dueDate, addDays(today, 3));
    assert.ok((await todos(lv)).some((x) => x.ref === `ticket_claim:${t.id}`));
    assert.ok(!(await todos(han)).some((x) => x.ref === `ticket_claim:${t.id}`));
    await post(han, `/api/tickets/${t.id}/claim`).expect(403);
    await post(lv, `/api/tickets/${t.id}/claim`).expect(201);
    assert.ok(!(await todos(shi)).some((x) => x.ref === `ticket_claim:${t.id}`)); // 已被领取
    const work = (await todos(lv)).find((x) => x.ref === `ticket_work:${t.id}`)!;
    assert.equal(shDate(new Date(work.dueAt!)), addDays(today, 3)); // 截止日 = 应交付日
    await post(shi, `/api/tickets/${t.id}/deliver`, { link: 'https://x.example.com' }).expect(403);
    await post(lv, `/api/tickets/${t.id}/deliver`, { note: '无附件' }).expect(400);
    await post(lv, `/api/tickets/${t.id}/deliver`, { link: 'ftp://x' }).expect(400);
    const v1 = (await post(lv, `/api/tickets/${t.id}/deliver`, { fileName: '主图v1.png', mime: 'image/png', content: b64('PNG-DEMO'), note: '第一版' }).expect(201)).body;
    assert.equal(v1.status, 'delivered');
    assert.ok((await todos(zhang)).some((x) => x.ref === `ticket_review:${t.id}`));
    await post(lv, `/api/tickets/${t.id}/review`, { accept: true }).expect(403); // 交付人不能验收
    await post(zhang, `/api/tickets/${t.id}/review`, { accept: false }).expect(400);
    const rw = (await post(zhang, `/api/tickets/${t.id}/review`, { accept: false, note: '背景换纯白' }).expect(201)).body;
    assert.equal(rw.status, 'in_progress');
    assert.equal(rw.reworkCount, 1);
    assert.match((await todos(lv)).find((x) => x.ref === `ticket_work:${t.id}`)!.title, /^返工/);
    await post(lv, `/api/tickets/${t.id}/deliver`, { link: 'https://drive.example.com/v2', note: '第二版' }).expect(201);
    const done = (await post(zhang, `/api/tickets/${t.id}/review`, { accept: true, note: '可以' }).expect(201)).body;
    assert.equal(done.status, 'closed');
    assert.equal(done.onTime, true);
    assert.deepEqual(done.events.map((e: { action: string }) => e.action), ['created', 'claimed', 'delivered', 'rework', 'delivered', 'accepted']);
    assert.deepEqual(done.deliverables.map((d: { verdict: string }) => d.verdict), ['rework', 'accepted']);
    const file = await request(server()).get(`/api/tickets/${t.id}/deliverables/${done.deliverables[0].id}/file`).set(zhang).buffer(true).expect(200);
    assert.equal(Buffer.from(file.body).toString() || file.text, 'PNG-DEMO');
    await request(server()).get(`/api/tickets/${t.id}`).set(shi).expect(403); // 同岗位但非交付人、单已关闭
    await request(server()).get(`/api/tickets/${t.id}`).set(zhou).expect(200); // 经营管理者可看全部
    assert.ok(!(await todos(zhang)).some((x) => x.ref === `ticket_review:${t.id}`));
  });

  it('需求单：指派、改派与取消', async () => {
    const t = (await post(zhang, '/api/tickets', { type: 'copy', title: '五点描述重写', assigneeEmpNo: 'E703' }).expect(201)).body;
    assert.equal(t.status, 'assigned');
    assert.equal(t.assigneeName, '张文案');
    await post(zhang, `/api/tickets/${t.id}/assign`, { empNo: 'E703' }).expect(403); // 已指派后只有管理者能改派
    const re = (await post(zhou, `/api/tickets/${t.id}/assign`, { empNo: 'E703', note: '保持' }).expect(201)).body;
    assert.equal(re.events.at(-1).action, 'reassigned');
    await post(zhang, `/api/tickets/${t.id}/cancel`, {}).expect(400);
    const c = (await post(zhang, `/api/tickets/${t.id}/cancel`, { note: '需求合并到 #1' }).expect(201)).body;
    assert.equal(c.status, 'cancelled');
    await post(zhang, `/api/tickets/${t.id}/cancel`, { note: 'x' }).expect(400);
  });

  it('交付统计与绩效专项指标「任务工单」：与 Demo 工单逐人一致', async () => {
    const demo = JSON.parse(readFileSync(join(STAGE2, DEMO_TICKETS_FILE), 'utf8')).tickets as { status: string; assignee: string; closed_at: string; delivered_at: string; due_date: string; rework_count: number; type: string }[];
    const exp = new Map<string, { closed: number; onTime: number; reworked: number; reports: number }>();
    for (const x of demo) {
      if (x.status !== 'closed' || shDate(new Date(x.closed_at)).slice(0, 7) !== '2026-11') continue;
      const e = exp.get(x.assignee) ?? { closed: 0, onTime: 0, reworked: 0, reports: 0 };
      e.closed++;
      if (shDate(new Date(x.delivered_at)) <= x.due_date) e.onTime++;
      if (x.rework_count > 0) e.reworked++;
      if (x.type === 'report') e.reports++;
      exp.set(x.assignee, e);
    }
    assert.ok(exp.size >= 3);
    const stats = (await request(server()).get('/api/tickets/stats?period=2026-11').set(zhou).expect(200)).body;
    const kpi = (await app.get(KpiInputRegistry).inputs('2026-11')).filter((k) => k.type === '任务工单');
    for (const [empNo, e] of exp) {
      const p = stats.people.find((x: { empNo: string }) => x.empNo === empNo);
      assert.equal(p.closed, e.closed, empNo);
      assert.equal(p.onTime, e.onTime, empNo);
      assert.equal(p.reworked, e.reworked, empNo);
      const k = kpi.find((x) => x.subject === empNo)!;
      assert.equal(k.metrics['完成单数'], e.closed);
      assert.equal(k.metrics['交付准时率'], e.onTime / e.closed);
      assert.equal(k.metrics['返工率'], e.reworked / e.closed);
      assert.equal(k.metrics['固化报表数'], e.reports);
    }
    assert.ok(stats.byType.length > 0);
    const own = (await request(server()).get('/api/tickets/stats?period=2026-11').set(lv).expect(200)).body;
    assert.deepEqual(own.people.map((x: { empNo: string }) => x.empNo), exp.has('E701') ? ['E701'] : []);
    assert.deepEqual(own.byType, []);
  });

  it('认证矩阵：缺失 / 过期 / 即将到期按必备认证（品类 × 站点）判定', async () => {
    const m = (await request(server()).get(`/api/compliance/matrix?on=${DEMO_DAY}`).set(zhang).expect(200)).body;
    assert.equal(m.source, 'CERT-REQ v1');
    assert.deepEqual(m.counts, { ok: 4, expiring: 4, expired: 2, missing: 2 });
    const row = (sku: string) => m.rows.find((r: { sku: string }) => r.sku === sku);
    const fcc = row('KKD-L02-A').requirements.find((q: { group: string[] }) => q.group[0] === 'FCC');
    assert.equal(fcc.status, 'expired');
    assert.equal(fcc.daysLeft, -11);
    assert.equal(row('KKD-L03-A').requirements.find((q: { group: string[] }) => q.group.includes('UL')).status, 'missing');
    assert.equal(row('KKD-T03-A').status, 'expiring');
    assert.equal(row('KKD-L01-A').status, 'ok');
  });

  it('放行检查：缺失或过期阻断，即将到期只提示；留痕；未来日期可预判', async () => {
    await post(zhang, '/api/compliance/gate', { skus: ['KKD-T01-A'], action: 'export' }).expect(400);
    await post(han, '/api/compliance/gate', { skus: ['KKD-T01-A'], action: 'shipment' }).expect(403);
    const g = (await post(yan, '/api/compliance/gate', { skus: ['KKD-L02-A', 'KKD-L03-A', 'KKD-T03-A', 'KKD-T01-A', 'NO-SUCH'], action: 'shipment', on: DEMO_DAY, ref: 'FBA-DEMO-1' }).expect(201)).body;
    assert.equal(g.allowed, false);
    assert.deepEqual(g.blocked.sort(), ['KKD-L02-A', 'KKD-L03-A', 'NO-SUCH']);
    const r = (sku: string) => g.results.find((x: { sku: string }) => x.sku === sku);
    assert.match(r('KKD-L02-A').reasons[0], /FCC 已于 2026-11-30 过期/);
    assert.match(r('KKD-L03-A').reasons[0], /UL 或 ETL 缺失/);
    assert.equal(r('KKD-T03-A').allowed, true);
    assert.match(r('KKD-T03-A').warnings[0], /剩 17 天/);
    assert.match(r('NO-SUCH').reasons.join(), /主数据中没有/);
    const later = (await post(yan, '/api/compliance/gate', { skus: ['KKD-T02-A'], action: 'purchase', on: '2027-01-21' }).expect(201)).body;
    assert.deepEqual(later.blocked, ['KKD-T02-A']); // ASTM F963 2027-01-20 到期
    const log = (await request(server()).get('/api/compliance/gate/log').set(zhang).expect(200)).body;
    assert.equal(log.find((l: { ref: string }) => l.ref === 'FBA-DEMO-1').blocked.length, 3);
  });

  it('登记认证与续证待办：采购覆盖全部 SKU，运营按本人负责范围', async () => {
    await post(yan, '/api/compliance/certificates', { certType: 'UL', certNo: 'UL-1', marketplaces: ['US'], expiresOn: addDays(today, 20), skus: ['NO-SUCH'] }).expect(400);
    await post(yan, '/api/compliance/certificates', { certType: 'GS', certNo: 'X', marketplaces: ['US'], expiresOn: addDays(today, 20), skus: ['KKD-L03-A'] }).expect(400);
    await post(han, '/api/compliance/certificates', { certType: 'UL', certNo: 'X', marketplaces: ['US'], expiresOn: addDays(today, 20), skus: ['KKD-L03-A'] }).expect(403);
    const { id } = (await post(yan, '/api/compliance/certificates', { certType: 'UL', certNo: 'UL-TEST-L03A', lab: 'Demo 机构', marketplaces: ['US'], expiresOn: addDays(today, 20), skus: ['KKD-L03-A'], fileName: 'ul.pdf', content: b64('PDF') }).expect(201)).body;
    const m = (await request(server()).get(`/api/compliance/matrix?on=${today}`).set(zhang).expect(200)).body;
    const ul = m.rows.find((r: { sku: string }) => r.sku === 'KKD-L03-A').requirements.find((q: { group: string[] }) => q.group.includes('UL'));
    assert.equal(ul.status, 'expiring');
    assert.equal(ul.daysLeft, 20);
    const ref = 'cert:KKD-L03-A:US:UL 或 ETL';
    const yt = (await todos(yan)).find((x) => x.ref === ref)!;
    assert.match(yt.title, /续证提醒：KKD-L03-A UL 剩 20 天/);
    assert.ok((await todos(yan)).some((x) => x.ref === 'cert:KKD-L03-B:US:UL 或 ETL')); // 缺失也派给采购
    assert.ok((await todos(sun)).some((x) => x.ref === ref)); // 孙七负责星空投影灯
    assert.ok(!(await todos(zhang)).some((x) => x.ref === ref)); // 张三不负责灯具
    assert.ok(!(await todos(han)).some((x) => x.kind === 'cert_renewal')); // 无管理权限
    const f = await request(server()).get(`/api/compliance/certificates/${id}/file`).set(zhang).buffer(true).expect(200);
    assert.equal(Buffer.from(f.body).toString() || f.text, 'PDF');
    await post(yan, `/api/compliance/certificates/${id}/revoke`, {}).expect(400);
    await post(yan, `/api/compliance/certificates/${id}/revoke`, { reason: '登记错误' }).expect(201);
    assert.ok((await todos(yan)).some((x) => x.ref === ref && /补齐/.test(x.title)));
  });

  it('总经理特批：申请人≠审批人，限定动作与有效期，放行检查凭特批放行并留痕', async () => {
    await post(yan, '/api/compliance/waivers', { sku: 'KKD-T01-A', action: 'shipment', reason: 'x', validUntil: addDays(today, 10) }).expect(400); // 认证有效，无需特批
    await post(yan, '/api/compliance/waivers', { sku: 'KKD-L03-B', action: 'shipment', reason: 'x', validUntil: addDays(today, 120) }).expect(400); // 超过 90 天
    const w = (await post(yan, '/api/compliance/waivers', { sku: 'KKD-L03-B', action: 'shipment', reason: 'ETL 已送检，预计 2 周出证；先发 200 件', validUntil: addDays(today, 30) }).expect(201)).body;
    assert.ok((await todos(zhou)).some((x) => x.ref === `cert_waiver:${w.id}`));
    await post(zhang, `/api/compliance/waivers/${w.id}/decide`, { approve: true, note: 'x' }).expect(403);
    await post(zhou, `/api/compliance/waivers/${w.id}/decide`, { approve: true }).expect(400); // 须留审批意见
    await post(zhou, `/api/compliance/waivers/${w.id}/decide`, { approve: true, note: '限本批次 200 件' }).expect(201);
    await post(zhou, `/api/compliance/waivers/${w.id}/decide`, { approve: true, note: 'again' }).expect(400);
    assert.ok(!(await todos(zhou)).some((x) => x.ref === `cert_waiver:${w.id}`));
    const ship = (await post(yan, '/api/compliance/gate', { skus: ['KKD-L03-B'], action: 'shipment' }).expect(201)).body;
    assert.equal(ship.allowed, true);
    assert.deepEqual(ship.waived, ['KKD-L03-B']);
    assert.equal(ship.results[0].waiver.id, w.id);
    const buy = (await post(yan, '/api/compliance/gate', { skus: ['KKD-L03-B'], action: 'purchase' }).expect(201)).body;
    assert.equal(buy.allowed, false); // 特批只覆盖发货
    const after30 = (await post(yan, '/api/compliance/gate', { skus: ['KKD-L03-B'], action: 'shipment', on: addDays(today, 31) }).expect(201)).body;
    assert.equal(after30.allowed, false); // 特批过期
    const audit = (await request(server()).get('/api/platform/audit?action=compliance.waiver_approved').set(admin).expect(200)).body;
    assert.ok(audit.length >= 1);
  });
});
