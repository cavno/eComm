import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { importDemoFacts, seedDemo } from '../src/seed/demo-seed';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const P = '2026-11';

type Item = { code: string; source: string; rule: string; auto: boolean; actual: number | null; score: number | null; spec: { target?: number; band?: [number, number] } };

describe('M5 绩效：考核方案 · 评分 · 校准 · 确认与申诉 · 归档回写提成', () => {
  let app: INestApplication;
  let admin: { Authorization: string };
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  const account = async (empNo: string, username: string) => {
    await request(server()).post(`/api/org/employees/${empNo}/account`).set(admin).send({ username, password: `${username}-pw-123` }).expect(201);
    return login(username, `${username}-pw-123`);
  };
  const byEmp = async (who: { Authorization: string }, empNo: string) => {
    const list = (await request(server()).get(`/api/performance/appraisals?period=${P}`).set(who).expect(200)).body as { id: number; empNo: string }[];
    return list.find((a) => a.empNo === empNo)!.id;
  };

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    const pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await pool.end();
    admin = await login('admin', 'pw-test');
  });

  after(async () => {
    await app?.close();
  });

  it('11 个岗位考核方案已发布，且都通过校验（含成对指标）', async () => {
    const schemes = (await request(server()).get('/api/config/schemes?type=appraisal_scheme').set(admin).expect(200)).body as { code: string; activeVersion: { id: number } }[];
    assert.deepEqual(schemes.map((s) => s.code), ['KPI-POS-01', 'KPI-POS-02', 'KPI-POS-03', 'KPI-POS-06', 'KPI-POS-07', 'KPI-POS-08', 'KPI-POS-09', 'KPI-POS-10', 'KPI-POS-16', 'KPI-POS-17', 'KPI-POS-20']);
    for (const s of schemes) {
      const { versionId } = (await request(server()).post(`/api/config/versions/${s.activeVersion.id}/copy`).set(admin).send({ effectiveFrom: '2027-01-01' }).expect(201)).body;
      const v = (await request(server()).post(`/api/config/versions/${versionId}/validate`).set(admin).expect(201)).body;
      assert.deepEqual(v, { ok: true, errors: [] }, s.code);
    }
  });

  it('校验器：主指标缺护栏、缺方案说明、权重不为 100 时阻止提交', async () => {
    const schemes = (await request(server()).get('/api/config/schemes?type=appraisal_scheme').set(admin).expect(200)).body as { code: string; versions: { id: number; state: string }[] }[];
    const draft = schemes.find((s) => s.code === 'KPI-POS-02')!.versions.find((v) => v.state === 'draft')!.id;
    const detail = (await request(server()).get(`/api/config/versions/${draft}`).set(admin).expect(200)).body;
    const items = (detail.params.items as { code: string; guards?: string[] }[])
      .filter((i) => i.code !== 'gross_margin_gate')
      .map((i) => (i.code === 'gross_ach' || i.code === 'sales_ach' ? { ...i, guards: [] } : i));
    await request(server())
      .put(`/api/config/versions/${draft}`)
      .set(admin)
      .send({ params: { ...detail.params, intent: { encourages: '', risks: '' }, items }, reason: 't' })
      .expect(200);
    const v = (await request(server()).post(`/api/config/versions/${draft}/validate`).set(admin).expect(201)).body as { ok: boolean; errors: string[] };
    assert.equal(v.ok, false);
    assert.ok(v.errors.some((e) => e.includes('毛利额达成率') && e.includes('护栏')), v.errors.join('\n'));
    assert.ok(v.errors.some((e) => e.includes('销售目标完成率') && e.includes('毛利率')), v.errors.join('\n'));
    assert.ok(v.errors.some((e) => e.includes('intent')));
  });

  it('生成考核单：适用岗位的 17 人（含采购经理、采购员、客服经理），自动取数并冻结', async () => {
    const r = (await request(server()).post(`/api/performance/periods/${P}/generate`).set(admin).expect(201)).body;
    assert.equal(r.created, 17);
    const again = (await request(server()).post(`/api/performance/periods/${P}/generate`).set(admin).expect(201)).body;
    assert.equal(again.created, 0);
    const d = (await request(server()).get(`/api/performance/appraisals/${await byEmp(admin, 'E102')}`).set(admin).expect(200)).body as { items: Item[] };
    const it = (c: string) => d.items.find((x) => x.code === c)!;
    assert.ok(it('sales_ach').auto && Math.abs(it('sales_ach').actual! - 1.251) < 0.001);
    assert.ok(it('payback_rate').auto && Math.abs(it('payback_rate').actual! - 0.247) < 0.001);
    assert.ok(it('tacos').auto && Math.abs(it('tacos').actual! - 0.113) < 0.001);
    assert.equal(it('stockout').auto, false);
    // 计划专家取 08 号专项指标
    const plan = (await request(server()).get(`/api/performance/appraisals/${await byEmp(admin, 'E501')}`).set(admin).expect(200)).body as { items: Item[] };
    assert.equal(plan.items.find((x) => x.code === 'turnover')!.actual, 9.2);
  });

  it('自评只能本人；上级评分不能评本人、只能评所辖范围；自动取数项不可改', async () => {
    const zhang = await account('E102', 'zhang');
    const zhou = await account('E001', 'zhou');
    const mkt = await account('E403', 'yang'); // 数据范围仅本人
    const id = await byEmp(zhou, 'E102');
    await request(server()).put(`/api/performance/appraisals/${id}/self`).set(zhang).send({ comment: '11 月黑五冲量，毛利达成超额', items: [{ code: 'manager', selfScore: 110 }] }).expect(200);
    await request(server()).put(`/api/performance/appraisals/${id}/self`).set(zhou).send({ comment: 'x' }).expect(403);
    await request(server()).put(`/api/performance/appraisals/${id}/review`).set(zhang).send({ items: [] }).expect(403);
    await request(server()).get(`/api/performance/appraisals/${id}`).set(mkt).expect(403);
    await request(server()).put(`/api/performance/appraisals/${id}/review`).set(zhou).send({ items: [{ code: 'sales_ach', actual: 2 }] }).expect(400);
    const d = (
      await request(server())
        .put(`/api/performance/appraisals/${id}/review`)
        .set(zhou)
        .send({ comment: '达成好', items: [{ code: 'stockout', actual: 0.02 }, { code: 'aging180', actual: 0.05 }, { code: 'manager', score: 100 }] })
        .expect(200)
    ).body;
    // 30 + 0 + 10 + 36 + 10 + 12 + 12 + 5 = 115 → S（与 06 号张三 11 月等级一致）
    assert.equal(d.totalScore, 115);
    assert.equal(d.grade, 'S');
  });

  it('全部评完才能发布；校准须写理由；员工确认或申诉，申诉改判；归档后等级回写提成核算', async () => {
    await request(server()).post(`/api/performance/periods/${P}/release`).set(admin).expect(400);
    // 其余考核单：手工项按目标值录入，定性项 100 分
    const list = (await request(server()).get(`/api/performance/appraisals?period=${P}`).set(admin).expect(200)).body as { id: number; pending: number }[];
    for (const a of list.filter((x) => x.pending > 0)) {
      const d = (await request(server()).get(`/api/performance/appraisals/${a.id}`).set(admin).expect(200)).body as { items: Item[] };
      const items = d.items
        .filter((i) => i.score == null)
        .map((i) => (i.source === 'qualitative' ? { code: i.code, score: 100 } : { code: i.code, actual: i.spec.target ?? i.spec.band?.[0] ?? 0 }));
      await request(server()).put(`/api/performance/appraisals/${a.id}/review`).set(admin).send({ items }).expect(200);
    }
    const sun = await byEmp(admin, 'E203');
    await request(server()).post(`/api/performance/appraisals/${sun}/calibrate`).set(admin).send({ grade: 'B' }).expect(400);
    await request(server()).post(`/api/performance/appraisals/${sun}/calibrate`).set(admin).send({ grade: 'B', note: '强制分布：A 档名额已满' }).expect(201);
    const rel = (await request(server()).post(`/api/performance/periods/${P}/release`).set(admin).expect(201)).body;
    assert.equal(rel.byStatus.released, 17);
    assert.equal(rel.calibrated, 1);

    const zhang = await login('zhang', 'zhang-pw-123');
    await request(server()).post(`/api/performance/appraisals/${await byEmp(zhang, 'E102')}/confirm`).set(zhang).expect(201);
    const sunUser = await account('E203', 'sun');
    const ap = (await request(server()).post(`/api/performance/appraisals/${sun}/appeal`).set(sunUser).send({ reason: '11 月接手 L03 后达成 115%，校准理由不成立' }).expect(201)).body;
    assert.equal(ap.status, 'appealed');
    await request(server()).post(`/api/performance/periods/${P}/archive`).set(admin).expect(400); // 申诉未处理
    await request(server()).post(`/api/performance/appeals/${ap.appeals[0].id}/resolve`).set(sunUser).send({ accept: true, grade: 'A', note: 'x' }).expect(403);
    const res = (await request(server()).post(`/api/performance/appeals/${ap.appeals[0].id}/resolve`).set(admin).send({ accept: false, note: '维持校准结果' }).expect(201)).body;
    assert.equal(res.finalGrade, 'B');
    const arc = (await request(server()).post(`/api/performance/periods/${P}/archive`).set(admin).expect(201)).body;
    assert.equal(arc.byStatus.archived, 17);
    assert.equal(arc.autoConfirmed, 15);
    assert.deepEqual(arc.appeals, { total: 1, open: 0, changed: 0 });

    // 提成核算引用归档后的等级：孙七 11 月由导入的 A 变为 B
    for (const m of ['2026-09', '2026-10', '2026-11']) await request(server()).post('/api/incentive/runs').set(admin).send({ period: m }).expect(201);
    const { rows } = (await request(server()).get(`/api/incentive/results?period=${P}&empNo=E203`).set(admin).expect(200)).body;
    assert.match(rows[0].coefs, /绩效B→1\.0/);
  });
});
