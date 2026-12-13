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
import { importDemoFacts, importStage3cDemo, seedDemo } from '../src/seed/demo-seed';
import { fbaStockImporter, inboundImporter, purchaseImporter, splitPair, unstackLx } from '../src/l2/supply/supply.importers';
import { DEFAULT_SUPPLIER_SCORING, validateSupplierScoring } from '../src/l2/supply/supply.config';
import { resetDb } from './helpers';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ecomm:ecomm@localhost:5432/ecomm_test';
const REPO = resolve(__dirname, '../../../../..');
const DEMO = join(REPO, 'eComm-OS-handoff/04_demo_data');
const STAGE = join(REPO, 'app/seed/demo');

interface Perf {
  key: string; lines: number; dueLines: number; ontimeRate: number | null; fillRate: number | null; qualityPass: number | null; qcSource: string;
  costDown: number; costDownRate: number | null; lateLines: number; score: number | null; grade: string; level?: string; follower?: string; followerEmpNo?: string; inDirectory?: boolean;
}

describe('阶段 3 ②：供应链只读镜像（领星采购单 / 入库单 / 供应商 / 库存导入，供应商绩效，库存镜像）', () => {
  let app: INestApplication;
  let pool: Pool;
  type H = { Authorization: string };
  let admin: H, buyer: H, zhang: H;
  const server = () => app.getHttpServer();
  const login = async (username: string, password: string) => ({
    Authorization: `Bearer ${(await request(server()).post('/api/auth/login').send({ username, password }).expect(200)).body.token}`,
  });
  const account = async (empNo: string, username: string) => {
    await request(server()).post(`/api/org/employees/${empNo}/account`).set(admin).send({ username, password: `${username}-pw-123` }).expect(201);
    return login(username, `${username}-pw-123`);
  };
  const get = async (h: H, path: string) => (await request(server()).get(path).set(h).expect(200)).body;
  const sup = (rows: Perf[], name: string) => rows.find((r) => r.key.startsWith(name))!;

  before(async () => {
    await resetDb(DB_URL);
    app = await createApp({ ...loadConfig({ DATABASE_URL: DB_URL, JWT_SECRET: 'test', ADMIN_PASSWORD: 'pw-test' }), toolsDir: REPO }, { logger: false });
    await app.init();
    pool = new Pool({ connectionString: DB_URL });
    await seedDemo(pool, { orgSeed: join(REPO, 'app/seed/org_v1.json'), demoDir: DEMO }, () => undefined);
    await importDemoFacts(pool, DEMO, () => undefined);
    await importStage3cDemo(pool, STAGE, () => undefined);
    admin = await login('admin', 'pw-test');
    buyer = await account('E901', 'qiancg');
    zhang = await account('E102', 'zhang');
  });

  after(async () => {
    await pool?.end();
    await app?.close();
  });

  it('导入器：组合列拆分、合并单元格续行补齐、父项单独导出、快照必须填日期', () => {
    assert.deepEqual(splitPair('800/1000'), ['800', '1000']);
    assert.deepEqual(splitPair('孔仓储/2026-10-05 14:00:00'), ['孔仓储', '2026-10-05 14:00:00']);
    assert.deepEqual(splitPair('灯带 3/5 米/KKD-L01-A', 'last'), ['灯带 3/5 米', 'KKD-L01-A']);
    assert.deepEqual(splitPair('¥1,200.00\n已付款', 'last'), ['¥1,200.00', '已付款']);

    // 父项只在第一行，第二行（续行）父项为空 → 补齐
    const aoa = [
      ['采购单号', '供应商', '采购员', '下单时间', '采购状态', '采购总额/付款状态', '品名/SKU', '单价', '采购量', '到货量', '退货量', '换货量', '税率', '预计到货时间'],
      ['PO1', '甲供应商', '严采购', '2026-10-01 10:00:00', '已完成', '¥300.00/已付款', '小灯/SKU-A', '1.00', '100', '100', '1', '0', '13%', '2026-10-20'],
      ['', '', '', '', '', '', '小灯/SKU-B', '2.00', '100', '90', '0', '2', '13%', '2026-10-20'],
    ];
    const p = purchaseImporter.parse(aoa, { label: '' });
    assert.equal(p.fatal, undefined);
    assert.equal(p.rows.length, 2);
    const col = (c: string) => purchaseImporter.columns.indexOf(c);
    assert.equal(p.rows[1].values[col('po_no')], 'PO1');
    assert.equal(p.rows[1].values[col('supplier')], '甲供应商');
    assert.equal(p.rows[1].values[col('sku')], 'SKU-B');
    assert.equal(p.rows[1].values[col('pay_status')], '已付款');
    assert.equal(p.rows[1].values[col('tax_rate')], 0.13);
    assert.deepEqual(p.periods, ['2026-10']);
    assert.ok(p.issues.warnings.some((w) => w.includes('覆盖')));

    // 父项单独导出：数量取“到货量/采购量”
    const parentOnly = purchaseImporter.parse([['采购单号', '供应商', '到货量/采购量', '下单时间', '采购状态'], ['PO2', '乙', '80/100', '2026-11-02 09:00:00', '部分到货']], { label: '' });
    assert.equal(parentOnly.rows[0].values[col('qty')], 100);
    assert.equal(parentOnly.rows[0].values[col('received')], 80);

    const inb = inboundImporter.parse([['入库单号', '关联单号', '操作人/入库时间', '总入库量'], ['RK1', 'PO1', '孔仓储/2026-10-19 10:00:00', '190']], { label: '' });
    const icol = (c: string) => inboundImporter.columns.indexOf(c);
    assert.equal(inb.rows[0].values[icol('operator')], '孔仓储');
    assert.equal(inb.rows[0].values[icol('received_at')], '2026-10-19 10:00:00');
    assert.equal(inb.rows[0].values[icol('qty')], 190);
    assert.equal(inb.rows[0].values[icol('good_qty')], null, '没有良品 / 次品列时质检留空（以退换货近似）');

    // 领星父项 / 子项导出：父项行下跟子项行（子项不带单号；图片列可能是链接；表头可能重复；父项可能没有子项）
    const stacked = [
      ['采购单号', '供应商', '采购员', '到货量/采购量', '下单时间', '采购状态'],
      ['图片', '明细编号', '品名/SKU', '单价', '采购量', '到货量', '预计到货时间'],
      ['PO7', '丙供应商', '钱采购', '50/120', '2026-11-03 10:00:00', '部分到货'],
      ['https://img.example/a.jpg', 'PO7-1', '灯/SKU-X', '3.00', '100', '50', '2026-11-20'],
      ['', 'PO7-2', '灯/SKU-Y', '4.00', '20', '0', '2026-11-20'],
      ['采购单号', '供应商', '采购员', '到货量/采购量', '下单时间', '采购状态'],
      ['PO8', '丁供应商', '严采购', '0/10', '2026-11-04 10:00:00', '待到货'],
    ];
    const u = unstackLx(stacked, '采购单号', ['品名/SKU', '采购量']);
    assert.equal(u.length, 4, '表头 + 2 个子项 + 1 个无子项的父项');
    const sp = purchaseImporter.parse(stacked, { label: '' });
    assert.equal(sp.fatal, undefined);
    assert.equal(sp.rows.length, 3);
    assert.deepEqual(sp.rows.map((r) => [r.values[col('po_no')], r.values[col('sku')], r.values[col('qty')], r.values[col('received')], r.values[col('buyer')]]), [
      ['PO7', 'SKU-X', 100, 50, '钱采购'],
      ['PO7', 'SKU-Y', 20, 0, '钱采购'],
      ['PO8', '', 10, 0, '严采购'],
    ]);
    const si = inboundImporter.parse(
      [
        ['入库单号', '关联单号', '操作人/入库时间', '总入库量'],
        ['图片', '品名/SKU', 'FNSKU/店铺', '入库量', '良品量', '次品量', '待检量', '入库成本(¥)'],
        ['RK7', 'PO7', '孔仓储/2026-11-21 10:00:00', '50'],
        ['', '灯/SKU-X', 'X00ABC/灯具店-US', '50', '47', '2', '1', '150.00'],
      ],
      { label: '' },
    );
    assert.equal(si.rows.length, 1);
    assert.deepEqual(
      ['sku', 'shop', 'qty', 'good_qty', 'defect_qty', 'pending_qc', 'cost'].map((k) => si.rows[0].values[icol(k)]),
      ['SKU-X', '灯具店-US', 50, 47, 2, 1, 150],
    );

    assert.match(fbaStockImporter.parse([['MSKU', 'FBA总库存'], ['X', 1]], { label: '' }).fatal ?? '', /快照日期/);
    const fba = fbaStockImporter.parse([['MSKU', 'FBA总库存'], ['X', 1]], { label: '2026-11-30' });
    assert.deepEqual(fba.scopes, ['2026-11-30']);
  });

  it('评分参数校验：权重之和为 1、评级线从高到低', () => {
    assert.deepEqual(validateSupplierScoring(DEFAULT_SUPPLIER_SCORING), []);
    const bad = validateSupplierScoring({ ...DEFAULT_SUPPLIER_SCORING, weights: { ontime: 0.5, quality: 0.5, fill: 0.2, cost: 0 }, grades: [{ grade: 'A', min: 0.6 }, { grade: 'B', min: 0.8 }] });
    assert.equal(bad.length, 2);
  });

  it('供应商绩效：迟到、退换货、涨价、议价降本、样本不足、作废单不计', async () => {
    const d = await get(buyer, '/api/supply/performance');
    assert.deepEqual(d.range, { from: '2026-09', to: '2026-11' });
    assert.equal(d.cutoff, '2026-11-30');
    assert.equal(d.source, 'SUPPLIER v1');
    assert.equal(d.suppliers.length, 5);
    assert.deepEqual(d.notInDirectory, []);

    const yiwu = sup(d.suppliers, '义乌');
    assert.equal(yiwu.lines, 10, '11 月作废的磁性画板采购单不计');
    assert.equal(yiwu.ontimeRate, 1);
    assert.ok(yiwu.costDown > 0 && yiwu.costDownRate! > 0.01, '10 月起议价降 2%');
    assert.equal(yiwu.grade, 'A');
    assert.equal(yiwu.level, 'A');
    assert.equal(yiwu.follower, '钱采购');

    const zs = sup(d.suppliers, '中山');
    assert.equal(zs.ontimeRate, 0);
    assert.equal(zs.lateLines, 12);
    assert.ok(zs.fillRate! < 0.7, '11 月两张单应到未到');
    assert.equal(zs.grade, 'D');

    const dg = sup(d.suppliers, '东莞');
    assert.ok(dg.qualityPass! < 0.96, '退换货约 4%');
    assert.equal(dg.qcSource, '入库质检', '入库单子项带良品 / 次品量');
    assert.ok(dg.fillRate! < 1, '10 月缺货结单');
    assert.equal(dg.grade, 'B');

    const sz = sup(d.suppliers, '深圳');
    assert.ok(sz.costDown < 0 && sz.costDownRate! < 0, '11 月涨价');

    assert.equal(sup(d.suppliers, '宁波').grade, '样本不足');

    // 采购员、跟进人是员工姓名 → 对上工号
    assert.deepEqual(d.buyers.map((b: Perf & { empNo: string }) => `${b.key}${b.empNo}`).sort(), ['严采购E902', '钱采购E901']);
    assert.equal(yiwu.followerEmpNo, 'E901');
    assert.deepEqual(d.unmatchedPeople, []);
    // 迟到明细：已到货迟到 + 应到未到（首次入库为空）
    const pending = d.late.filter((l: { firstReceivedAt: string | null }) => !l.firstReceivedAt);
    assert.equal(pending.length, 4);
    assert.ok(pending.every((l: { supplier: string }) => l.supplier.startsWith('中山')));
    assert.ok(d.late[0].lateDays >= d.late[d.late.length - 1].lateDays, '按迟到天数降序');
  });

  it('补到货：新入库单（合并）后应到未到变迟到，截止日前移；同一采购单文件“覆盖”重导不重复', async () => {
    const csv = '入库单号,入库仓库,类型,供应商,关联单号,创建人/创建时间,操作人/入库时间,总入库量\nRK261202001,深圳仓,采购入库,中山市光谷照明科技有限公司,PO261103001,孔仓储/2026-12-02 09:00:00,孔仓储/2026-12-02 10:00:00,6100\n';
    await request(server()).post('/api/ingest/batches').set(admin).send({ importer: 'lx_inbound', fileName: 'in.csv', content: Buffer.from(csv).toString('base64'), mode: 'merge' }).expect(201);
    const d = await get(buyer, '/api/supply/performance');
    assert.equal(d.cutoff, '2026-12-02');
    const l = d.late.filter((x: { poNo: string }) => x.poNo === 'PO261103001');
    assert.equal(l.length, 2);
    assert.ok(l.every((x: { firstReceivedAt: string | null; lateDays: number }) => x.firstReceivedAt?.startsWith('2026-12-02') && x.lateDays === 4));

    const content = readFileSync(join(STAGE, 'lx_purchase_2026-09_11.csv')).toString('base64');
    await request(server()).post('/api/ingest/batches').set(admin).send({ importer: 'lx_purchase', fileName: 'po.csv', content, mode: 'replace' }).expect(201);
    const [{ n }] = (await pool.query(`SELECT count(*)::int AS n FROM l2_supply.po_lines WHERE active`)).rows;
    assert.equal(n, 37);
  });

  it('采购单镜像：按单汇总、筛选状态', async () => {
    const all = await get(buyer, '/api/supply/orders');
    assert.equal(all.total, 19);
    const cancelled = await get(buyer, `/api/supply/orders?status=${encodeURIComponent('已作废')}`);
    assert.equal(cancelled.total, 1);
    assert.equal(cancelled.rows[0].lines, 2);
    const nov = await get(buyer, `/api/supply/orders?period=2026-11&supplier=${encodeURIComponent('中山市光谷照明科技有限公司')}`);
    assert.equal(nov.total, 2);
    assert.ok(nov.rows.some((r: { firstReceivedAt: string | null }) => r.firstReceivedAt?.startsWith('2026-12-02')));
  });

  it('库存镜像：FBA 库龄 > 180 天与冗余集中在智能氛围灯，本地仓 2 个 SKU 低于安全库存', async () => {
    const d = await get(buyer, '/api/supply/inventory');
    assert.equal(d.fbaDate, '2026-11-30');
    assert.equal(d.localDate, '2026-11-30');
    assert.equal(d.salesPeriod, '2026-11');
    assert.equal(d.parents.length, 6);
    const l2 = d.parents.find((p: { parentAsin: string }) => p.parentAsin === 'B0LGTL0200');
    assert.equal(l2.parentName, '智能氛围灯');
    assert.ok(l2.aged180Share > 0.25);
    assert.ok(l2.excessCost > 100000);
    assert.ok(l2.coverDays > 100, '可售 6400 件、月销约 1660 件');
    const t1 = d.parents.find((p: { parentAsin: string }) => p.parentAsin === 'B0TOYT0100');
    assert.equal(t1.aged180, 0);
    assert.ok(t1.turnover > 8);
    assert.equal(d.local.length, 1);
    assert.equal(d.local[0].warehouse, '深圳仓');
    assert.equal(d.local[0].belowSafety, 2);
    assert.ok(d.totals.excessCost > 0 && d.totals.storage30d > 0 && d.totals.localCost > 0);
    await request(server()).get('/api/supply/inventory?snap=2026-11').set(buyer).expect(400);
  });

  it('考核取数：采购员 / 采购经理 / 计划 / 运营的「供应链」专项指标', async () => {
    const d = await get(buyer, '/api/supply/kpi?period=2026-11');
    const m = (e: string) => d.rows.find((r: { empNo: string }) => r.empNo === e)?.metrics as Record<string, number>;
    const yan = m('E902');
    assert.ok(yan['准时交付率'] < 0.5, '中山两张单应到未到 + 已到的迟到');
    assert.ok(yan['质检合格率'] > 0.98 && yan['质检合格率'] < 1);
    assert.equal(yan['团队应到明细数'], yan['应到明细数'] + m('E901')['应到明细数']);
    assert.ok(yan['供应商评分'] < 0.7, '严采购跟进中山、东莞、宁波');
    assert.equal(yan['D级供应商数'], 1);
    const qian = m('E901');
    assert.ok(qian['降本额'] < 0, '深圳星辰 11 月涨价');
    assert.ok(qian['供应商评分'] > 0.85);
    assert.ok(m('E203')['超龄库存货值占比'] > 0.2, '孙七负责智能氛围灯');
    assert.ok(m('E203')['冗余库存成本'] > 100000);
    assert.equal(m('E102')['超龄库存货值占比'], 0);
    const plan = m('E501');
    assert.ok(plan['冗余库存货值占比'] > 0.1 && plan['年化库存周转（系统）'] > 5);
    await request(server()).get('/api/supply/kpi?period=2026-1').set(buyer).expect(400);

    // 生成 11 月考核单：采购员的考核项按「供应链」自动取数
    await request(server()).post('/api/performance/periods/2026-11/generate').set(admin).expect(201);
    const list = (await request(server()).get('/api/performance/appraisals?period=2026-11').set(admin).expect(200)).body as { id: number; empNo: string }[];
    const ap = (await request(server()).get(`/api/performance/appraisals/${list.find((a) => a.empNo === 'E902')!.id}`).set(admin).expect(200)).body as { schemeCode: string; items: { code: string; actual: number | null; auto: boolean }[] };
    assert.equal(ap.schemeCode, 'KPI-POS-17');
    const ontime = ap.items.find((i) => i.code === 'ontime')!;
    assert.equal(ontime.auto, true);
    assert.equal(ontime.actual, yan['准时交付率']);
    const sun = (await request(server()).get(`/api/performance/appraisals/${list.find((a) => a.empNo === 'E203')!.id}`).set(admin).expect(200)).body as { items: { code: string; actual: number | null; auto: boolean }[] };
    assert.equal(sun.items.find((i) => i.code === 'aging180')!.auto, true);
  });

  it('库存资金占用对照资源额度：智能氛围灯接近额度；战略地图读到库存资金', async () => {
    const cap = await get(admin, '/api/strategy/inventory-capital');
    assert.equal(cap.fbaDate, '2026-11-30');
    assert.equal(cap.quota, 'QUOTA-2026 v1');
    assert.equal(cap.bound, 3600000);
    const all = cap.units.flatMap((u: { parents: { parentAsin: string; status: string; ratio: number; openPo: number; actual: number; fba: number; inbound: number; local: number }[] }) => u.parents);
    const l2 = all.find((p: { parentAsin: string }) => p.parentAsin === 'B0LGTL0200');
    assert.equal(l2.status, 'near');
    assert.ok(l2.openPo > 0, '11 月单部分到货，余量计入未到货采购');
    assert.ok(Math.abs(l2.actual - (l2.fba + l2.inbound + l2.local + l2.openPo)) < 0.05);
    const raw = await get(buyer, '/api/supply/capital');
    assert.equal(raw.total, cap.total);
    const map = await get(admin, '/api/strategy/map?period=2026-11');
    const inv = map.perspectives.flatMap((x: { kpis: unknown[] }) => x.kpis).find((k: { code: string }) => k.code === 'F_INVENTORY');
    assert.equal(inv.actual, cap.total);
    assert.equal(inv.target, 3600000);
    assert.equal(inv.status, 'ok');
  });

  it('补货建议采纳：确认后窗口内的采购单按父 ASIN 对上', async () => {
    const [{ id: run }] = (await pool.query(`INSERT INTO l2_forecast.runs(as_of, horizon, settings, settings_ref, created_by) VALUES ('2026-11', 3, '{}', 'test', 'test') RETURNING id::int`)).rows;
    const today = (await pool.query(`SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS d`)).rows[0].d as string;
    await pool.query(
      `INSERT INTO l2_forecast.replenishments(run_id, parent_asin, calc, suggested_qty, status, final_qty, decided_by, decided_at)
       VALUES ($1, 'B0TOYT0300', '{}', 1200, 'confirmed', 1000, '冯计划', now()), ($1, 'B0LGTL0300', '{}', 500, 'confirmed', 500, '冯计划', now())`,
      [run],
    );
    let a = await get(buyer, '/api/supply/adoption');
    assert.equal(a.summary.suggestions, 2);
    assert.equal(a.summary.notOrdered, 2);
    assert.equal(a.summary.rate, 0);
    // 确认后下单：磁性画板 600 + 300 件
    const csv = [
      '采购单号,供应商,采购员,下单时间,采购状态,到货量/采购量',
      '图片,明细编号,品名/SKU,单价,采购量,到货量,预计到货时间',
      `PO-ADOPT-1,义乌市彩虹文具有限公司,钱采购,${today} 10:00:00,待到货,0/900`,
      `,PO-ADOPT-1-1,磁性画板（款式A）/KKD-T03-A,21.32,600,0,${today}`,
      `,PO-ADOPT-1-2,磁性画板（款式B）/KKD-T03-B,21.32,300,0,${today}`,
    ].join('\n');
    await request(server()).post('/api/ingest/batches').set(admin).send({ importer: 'lx_purchase', fileName: 'po2.csv', content: Buffer.from(csv).toString('base64'), mode: 'merge' }).expect(201);
    a = await get(buyer, '/api/supply/adoption');
    const t3 = a.rows.find((r: { parentAsin: string }) => r.parentAsin === 'B0TOYT0300');
    assert.equal(t3.ordered, 900);
    assert.equal(t3.rate, 0.9);
    assert.deepEqual(t3.pos, ['PO-ADOPT-1']);
    assert.equal(a.summary.rate, Math.round((900 / 1500) * 1e4) / 1e4);
    assert.equal(a.summary.notOrdered, 1);
    const kpi = await get(buyer, `/api/supply/kpi?period=${today.slice(0, 7)}`);
    assert.equal(kpi.rows.find((r: { empNo: string }) => r.empNo === 'E501').metrics['补货建议采纳率'], a.summary.rate);
  });

  it('权限：仓储（新增 warehouse 角色）可看，运营专员看不到；评分参数是可配置类型', async () => {
    const wh = await account('E801', 'kongcc');
    await request(server()).get('/api/supply/inventory').set(wh).expect(200);
    await request(server()).get('/api/supply/performance').set(zhang).expect(403);
    const types = (await request(server()).get('/api/config/types').set(admin).expect(200)).body;
    assert.ok(types.some((t: { code: string }) => t.code === 'supplier_scoring'));
  });
});
