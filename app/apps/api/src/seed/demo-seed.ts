import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Pool, PoolClient } from 'pg';
import { commit, prepare } from '../platform/ingest/engine';
import { Importer } from '../platform/ingest/importer';
import { salesImporter, shippingSalesImporter } from '../l2/sales/sales.importer';
import { adDailyImporter } from '../l2/ads/ads.importer';
import { targetsImporter } from '../l3/planning/targets.importer';
import { gradesImporter } from '../l3/performance/grades.importer';
import { eventsImporter, metricInputsImporter } from '../l3/incentive/inputs.importer';
import { readCsv } from './csv';
import { DEFAULT_TICKET_SLA, TICKET_SLA } from '../platform/ticket/ticket.config';
import { CERT_REQUIREMENT, DEFAULT_CERT_REQUIREMENT } from '../l2/compliance/compliance.config';
import { DEMO_ADS_RULE_SET, RULE_SET } from '../platform/rules/rules.config';
import { AD_STRATEGY, DEFAULT_AD_STRATEGY } from '../l2/ads/strategy.config';
import { launchWeeklyImporter, marketMonthlyImporter } from '../l2/lifecycle/lifecycle.importer';
import { demandMonthlyImporter, inventorySnapshotImporter } from '../l2/forecast/forecast.importer';
import { DEFAULT_FORECAST_SETTINGS, FORECAST_SETTINGS } from '../l2/forecast/forecast.logic';
import { searchTermImporter } from '../l2/keywords/keywords.importer';
import { attributionImporter, edmSendsImporter, memberMonthlyImporter } from '../l2/marketing/marketing.importer';
import { DEFAULT_RULE_PACK, KEYWORD_RULE_PACK, RulePack } from '../l2/keywords/keywords.logic';
import { settlementImporter } from '../l2/finance/settlement.importer';
import { shipmentsImporter } from '../l2/finance/shipments.importer';
import { DEFAULT_SETTLEMENT_SETTINGS, SETTLEMENT_SETTINGS } from '../l2/finance/settlement.logic';
import { fbaStockImporter, inboundImporter, localStockImporter, purchaseImporter, supplierImporter } from '../l2/supply/supply.importers';
import { DEFAULT_SUPPLIER_SCORING, SUPPLIER_SCORING } from '../l2/supply/supply.config';
import { accountHealthImporter, fbaReturnsImporter, feedbackImporter, mfnReturnsImporter } from '../l2/cs/cs.importers';
import { CS_SETTINGS, CsSettings, DEFAULT_CS_SETTINGS } from '../l2/cs/cs.config';
import { reviewTopicsImporter, reviewTrendsImporter } from '../l2/cs/review.importers';
import { spFbaInventoryImporter } from '../l2/supply/fba.sp.importer';
import { reimbursementImporter } from '../l2/finance/reimbursement.importer';
import { listingsAllImporter } from '../l2/listing/listing.importer';
import { economicsImporter } from '../l2/sales/economics.importer';
import { ordersImporter } from '../l2/sales/orders.importer';
import { DEFAULT_LISTING_SETTINGS, LISTING_SETTINGS } from '../l2/listing/listing.config';
import { DEFAULT_LIFECYCLE_RULES, G0_ITEMS, LaunchParams, LIFECYCLE_RULES } from '../l2/lifecycle/lifecycle.logic';
import { abaImporter } from '../l2/keywords/aba.importer';
import { DiligenceInputs } from '../l2/diligence/diligence.logic';

/**
 * M2 种子数据：组织版本 V1（配置基线 V1.1 第 1 节）、19 个岗位与职责落点（PRD v2.0 第 5.3 节）、
 * Demo 员工与任职（04_demo_data/01）、责任归属（02）、店铺 / 父 ASIN / Listing（取自 04 销售明细）。
 * 幂等：组织版本 ORG-V1 已存在时跳过。
 */
export interface SeedPaths {
  orgSeed: string; // app/seed/org_v1.json
  demoDir: string; // eComm-OS-handoff/04_demo_data
  /** app/seed/demo_products.json（默认与 orgSeed 同目录） */
  products?: string;
}

const PARAMS_FILE = '09_提成方案参数（DEMO）.json';
export const DEMO_SALES_FILE = '04_销售明细_2026-09至2026-11.csv';
export const DEMO_TARGET_FILE = '05_年度目标规划_2026（Demo 版本 V1）.csv';
export const DEMO_TARGET_VERSION = '2026 Demo 版本 V1';
export const DEMO_GRADES_FILE = '06_考核结果_绩效等级.csv';
export const DEMO_EVENTS_FILE = '07_扣减与事件输入.csv';
export const DEMO_METRICS_FILE = '08_专项指标与费用输入.csv';
/** 阶段 2 Demo（app/seed/demo，由 gen_stage2.py 从 04 号推导的虚构数据） */
export const DEMO_ADS_FILE = 'ads_daily_2026-09_11.csv';
export const DEMO_SHIPPING_FILE = 'sales_shipping_2026-09_11.csv';

interface Anchor {
  type: 'process' | 'metric' | 'qualitative';
  ref: string | null;
  name: string;
  freq?: string;
}
interface OrgSeed {
  version: { code: string; name: string; mode: string; effective_from: string; source: string };
  units: { code: string; name: string; parent: string | null; type: string; headcount: number }[];
  positions: {
    code: string;
    name: string;
    unit: string;
    family: string;
    grade: string;
    headcount: number;
    incentive: string;
    data_scope: string;
    roles: string[];
    duties: { seq: number; text: string; source: string; anchors: Anchor[] }[];
  }[];
  employee_position_map: Record<string, string>;
  employee_dept_map: Record<string, string>;
}

const RACI_RE = /[（(]([RACI])[）)]/;

export async function seedDemo(pool: Pool, paths: SeedPaths, log: (m: string) => void = console.log): Promise<boolean> {
  const seed = JSON.parse(readFileSync(paths.orgSeed, 'utf8')) as OrgSeed;
  const client = await pool.connect();
  try {
    const exists = await client.query(`SELECT 1 FROM platform_org.org_versions WHERE code = $1`, [seed.version.code]);
    if (exists.rowCount) {
      log(`[seed] 组织版本 ${seed.version.code} 已存在，跳过`);
      await seedM3(client, paths, log);
      return false;
    }
    await client.query('BEGIN');
    await seedOrg(client, seed);
    const employees = await seedEmployees(client, seed, join(paths.demoDir, '01_员工与任职（含薪资参考）.csv'));
    await seedProducts(client, seed, join(paths.demoDir, '04_销售明细_2026-09至2026-11.csv'));
    await seedOwnership(client, employees, join(paths.demoDir, '02_责任归属.csv'));
    await client.query('COMMIT');
    await seedM3(client, paths, log);
    log(`[seed] 已导入组织版本 ${seed.version.code}、${seed.positions.length} 个岗位、${employees.size} 名员工`);
    return true;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

async function seedOrg(c: PoolClient, seed: OrgSeed) {
  const v = seed.version;
  await c.query(`INSERT INTO platform_org.org_versions(code, name, mode, status, effective_from, source) VALUES ($1,$2,$3,'active',$4,$5)`, [
    v.code,
    v.name,
    v.mode,
    v.effective_from,
    v.source,
  ]);
  for (const [i, u] of seed.units.entries()) {
    await c.query(
      `INSERT INTO platform_org.org_units(version_code, code, name, parent_code, unit_type, headcount, sort) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [v.code, u.code, u.name, u.parent, u.type, u.headcount, i],
    );
  }
  for (const p of seed.positions) {
    await c.query(
      `INSERT INTO platform_org.positions(code, name, family, grade, default_unit, headcount, incentive_code, data_scope) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [p.code, p.name, p.family, p.grade, p.unit, p.headcount, p.incentive, p.data_scope],
    );
    for (const r of p.roles) await c.query(`INSERT INTO platform_org.position_roles(position_code, role_code) VALUES ($1,$2)`, [p.code, r]);
    for (const d of p.duties) {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO platform_org.duties(position_code, seq, text, source) VALUES ($1,$2,$3,$4) RETURNING id`,
        [p.code, d.seq, d.text, d.source],
      );
      for (const a of d.anchors) {
        await c.query(
          `INSERT INTO platform_org.duty_anchors(duty_id, anchor_type, ref_code, name, raci, frequency) VALUES ($1,$2,$3,$4,$5,$6)`,
          [rows[0].id, a.type, a.ref, a.name, a.type === 'process' ? (RACI_RE.exec(a.name)?.[1] ?? 'R') : null, a.freq ?? null],
        );
      }
    }
  }
}

async function seedEmployees(c: PoolClient, seed: OrgSeed, file: string): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const r of readCsv(file)) {
    const position = seed.employee_position_map[r['岗位']];
    const unit = seed.employee_dept_map[r['部门']];
    if (!position || !unit) throw new Error(`无法映射员工 ${r['工号']} 的岗位或部门：${r['岗位']} / ${r['部门']}`);
    const { rows } = await c.query<{ id: string }>(`INSERT INTO platform_org.employees(emp_no, name) VALUES ($1,$2) RETURNING id`, [r['工号'], r['姓名']]);
    ids.set(r['工号'], rows[0].id);
    await c.query(
      `INSERT INTO platform_org.assignments(employee_id, position_code, unit_code, grade, is_primary, valid_from) VALUES ($1,$2,$3,$4,true,$5)`,
      [rows[0].id, position, unit, r['职级'], seed.version.effective_from],
    );
    const salary = r['月薪（元）'];
    if (salary) await c.query(`INSERT INTO platform_org.employee_comp(employee_id, monthly_salary) VALUES ($1,$2)`, [rows[0].id, Number(salary)]);
  }
  return ids;
}

async function seedProducts(c: PoolClient, seed: OrgSeed, file: string) {
  const buUnit: Record<string, string> = { 事业部一: 'ORG-OPS-BU1', 事业部二: 'ORG-OPS-BU2' };
  const marketplace: Record<string, string> = { 美国: 'US', 加拿大: 'CA', 英国: 'UK', 德国: 'DE', 日本: 'JP' };
  const rows = readCsv(file);
  for (const r of rows) {
    const unit = buUnit[r['部门']] ?? null;
    await c.query(`INSERT INTO platform_mdm.shops(code, name, marketplace, bu_unit, source) VALUES ($1,$1,$2,$3,'demo') ON CONFLICT DO NOTHING`, [
      r['店铺'],
      marketplace[r['国家']] ?? r['国家'],
      unit,
    ]);
    await c.query(
      `INSERT INTO platform_mdm.parent_asins(asin, name, category, shop_code, bu_unit, source) VALUES ($1,$2,$3,$4,$5,'demo') ON CONFLICT DO NOTHING`,
      [r['父ASIN'], r['父品名汇总'], r['分类'], r['店铺'], unit],
    );
    await c.query(
      `INSERT INTO platform_mdm.listings(msku, shop_code, asin, parent_asin, sku, name) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [r['MSKU'], r['店铺'], r['ASIN'], r['父ASIN'], r['SKU'], r['品名']],
    );
  }
  void seed;
}

async function seedOwnership(c: PoolClient, employees: Map<string, string>, file: string) {
  for (const r of readCsv(file)) {
    const emp = employees.get(r['工号']);
    if (!emp) throw new Error(`责任归属中的员工不存在：${r['工号']}`);
    await c.query(
      `INSERT INTO platform_mdm.ownerships(object_type, object_id, role_code, employee_id, ratio, valid_from, valid_to, reason)
       VALUES ('parent_asin', $1, $2, $3, $4, $5, $6, 'Demo 导入')`,
      [r['父ASIN'], r['归属角色'], emp, Number(r['比例']), r['生效起'], r['生效止'] || null],
    );
  }
}

/** M3 / M4：父 ASIN 上架月份；业绩归属规则（取自 09 号参数的 attribution 部分，以已发布配置版本写入）。幂等。 */
async function seedM3(c: PoolClient, paths: SeedPaths, log: (m: string) => void) {
  const products = JSON.parse(readFileSync(paths.products ?? join(paths.orgSeed, '..', 'demo_products.json'), 'utf8')) as {
    launch_month: Record<string, string>;
  };
  for (const [asin, ym] of Object.entries(products.launch_month)) {
    await c.query(`UPDATE platform_mdm.parent_asins SET launch_month = $2 WHERE asin = $1 AND launch_month IS NULL`, [asin, ym]);
  }
  const params = JSON.parse(readFileSync(join(paths.demoDir, PARAMS_FILE), 'utf8')) as Record<string, Record<string, unknown>>;
  if (await seedConfig(c, 'attribution_rule', 'DEMO-ATTR-01', 'Demo 业绩分配规则', params.attribution, `04_demo_data/${PARAMS_FILE} → attribution`)) {
    log('[seed] 已发布业绩归属规则 DEMO-ATTR-01 v1');
  }
  const settings = { basis: params.basis, perf_coef: params.perf_coef, target_version: DEMO_TARGET_VERSION, fact_columns: { longterm_storage: '长期仓储' } };
  if (await seedConfig(c, 'incentive_settings', 'DEMO-COMMON', '提成通用设置', settings, `04_demo_data/${PARAMS_FILE} → basis / perf_coef`)) {
    log('[seed] 已发布提成通用设置 DEMO-COMMON v1');
  }
  let n = 0;
  for (const [code, name, extra] of DEMO_SCHEMES) {
    const p = { ...extra, ...params[code] } as Record<string, unknown>;
    // 09 号以事业部名称为键的参数，换成组织单元编码
    if (p.tacos_target) p.tacos_target = Object.fromEntries(Object.entries(p.tacos_target as Record<string, unknown>).map(([k, v]) => [BU_UNIT[k] ?? k, v]));
    if (await seedConfig(c, 'commission_scheme', code, name, p, `04_demo_data/${PARAMS_FILE} → ${code}`)) n++;
  }
  if (n) log(`[seed] 已发布 ${n} 个 Demo 提成方案`);
  const appraisal = JSON.parse(readFileSync(join(paths.orgSeed, '..', 'appraisal_v1.json'), 'utf8')) as {
    source: string;
    schemes: { code: string; name: string; params: unknown }[];
  };
  let k = 0;
  for (const sc of appraisal.schemes) if (await seedConfig(c, 'appraisal_scheme', sc.code, sc.name, sc.params, appraisal.source)) k++;
  if (k) log(`[seed] 已发布 ${k} 个岗位考核方案`);

  // M6：战略意图、资源额度与初始组合角色
  const strat = JSON.parse(readFileSync(join(paths.orgSeed, '..', 'strategy_v1.json'), 'utf8')) as {
    source: string;
    intent: { code: string; name: string; params: unknown };
    quota: { code: string; name: string; params: unknown };
    roles: { effective_from: string; by_parent: Record<string, string> };
  };
  if (await seedConfig(c, 'strategy_intent', strat.intent.code, strat.intent.name, strat.intent.params, strat.source)) log(`[seed] 已发布战略意图 ${strat.intent.code} v1`);
  if (await seedConfig(c, 'resource_quota', strat.quota.code, strat.quota.name, strat.quota.params, strat.source)) log(`[seed] 已发布资源额度 ${strat.quota.code} v1`);
  let r = 0;
  for (const [asin, role] of Object.entries(strat.roles.by_parent)) {
    const x = await c.query(
      `INSERT INTO l3_strategy.portfolio_roles(parent_asin, role, effective_from, note) VALUES ($1,$2,$3,'Demo 种子') ON CONFLICT DO NOTHING`,
      [asin, role, strat.roles.effective_from],
    );
    r += x.rowCount ?? 0;
  }
  if (r) log(`[seed] 已设定 ${r} 个父 ASIN 的初始组合角色`);
}

const BU_UNIT: Record<string, string> = { 事业部一: 'ORG-OPS-BU1', 事业部二: 'ORG-OPS-BU2' };

/** Demo 提成方案：编码、名称、模板与 09 号之外的参数（发放时点、输入映射）。适用对象由岗位的提成方案编码决定。 */
const DEMO_SCHEMES: [string, string, Record<string, unknown>][] = [
  ['DEMO-OPS-01', '运营毛利提成', { template: 'ops_gross', release: 'quarter_end', inputs: { aging_event: '库龄>180天货值', red_event: '账户健康红色事件' } }],
  ['DEMO-OPS-02', '事业部利润提成', { template: 'bu_profit', release: 'year_end', release_note: '（年终）' }],
  ['DEMO-OPS-03', '运营部利润提成', { template: 'dept_profit', release: 'year_end', release_note: '（年终）' }],
  [
    'DEMO-ADS-01',
    '广告效率提成',
    { template: 'ads_efficiency', role: '广告投放', over_band_pp: 0.02, release: 'quarter_end', inputs: { type: '广告门槛指标', acos: '长尾词ACOS', pre_margin: '广告前毛利率', violations: '熔断后强行执行次数' } },
  ],
  ['DEMO-DEV-01', '新品分成', { template: 'dev_share', role: '开发人', apply_roles: ['发射', '增长'], release: 'quarter_end', inputs: { event_type: '开发事件' } }],
  [
    'DEMO-SCM-01',
    '计划绩效奖',
    { template: 'plan_matrix', payout_current: 1, release: 'current', inputs: { type: '计划指标', turnover: '年化库存周转次数', stockout: '断货率', accuracy: '预测准确率' } },
  ],
  [
    'DEMO-PUR-01',
    '采购降本奖',
    { template: 'saving_bonus', payout_current: 0, release: 'quarter_end', release_note: '（季度发放）', inputs: { type: '采购指标', saving: '降本额', on_time: '准时交付率', pass_rate: '质检合格率' } },
  ],
  ['DEMO-BONUS-01', '支持岗奖金池', { template: 'support_pool', payout_current: 1, release: 'current' }],
];

/** 种子配置：直接写入“已发布”的 v1（生效自 DEMO_CONFIG_EFFECTIVE），已存在则跳过。 */
export const DEMO_CONFIG_EFFECTIVE = '2026-01-01';
async function seedConfig(c: PoolClient, type: string, code: string, name: string, params: unknown, source: string): Promise<boolean> {
  const s = await c.query<{ id: string }>(
    `INSERT INTO platform_config.schemes(type, code, name, description) VALUES ($1,$2,$3,$4) ON CONFLICT (type, code) DO NOTHING RETURNING id`,
    [type, code, name, `Demo 种子，来源：${source}`],
  );
  if (!s.rowCount) return false;
  const v = await c.query<{ id: string }>(
    `INSERT INTO platform_config.versions(scheme_id, version_no, status, params, effective_from, note) VALUES ($1, 1, 'published', $2, $3, $4) RETURNING id`,
    [s.rows[0].id, JSON.stringify(params), DEMO_CONFIG_EFFECTIVE, `Demo 种子：${source}`],
  );
  await c.query(`INSERT INTO platform_config.change_log(version_id, action, actor_name, reason) VALUES ($1, 'seeded', 'system', $2)`, [v.rows[0].id, source]);
  return true;
}

/** 通过导入中心的同一套引擎导入 Demo 04 销售明细、05 年度目标、06 考核结果、07 扣减与事件、08 专项指标（同一文件已导入则跳过）。 */
export async function importDemoFacts(pool: Pool, demoDir: string, log: (m: string) => void = console.log) {
  const jobs: [Importer, string, string][] = [
    [salesImporter, DEMO_SALES_FILE, ''],
    [targetsImporter, DEMO_TARGET_FILE, DEMO_TARGET_VERSION],
    [gradesImporter, DEMO_GRADES_FILE, ''],
    [eventsImporter, DEMO_EVENTS_FILE, ''],
    [metricInputsImporter, DEMO_METRICS_FILE, ''],
  ];
  await runJobs(pool, demoDir, jobs, log);
}

/** 阶段 2：广告日报（日粒度）与发货口径销售明细（app/seed/demo）。 */
export async function importStage2Demo(pool: Pool, dir: string, log: (m: string) => void = console.log) {
  await runJobs(
    pool,
    dir,
    [
      [adDailyImporter, DEMO_ADS_FILE, ''],
      [shippingSalesImporter, DEMO_SHIPPING_FILE, ''],
    ],
    log,
  );
}

export const DEMO_TICKETS_FILE = 'tickets_demo.json';
export const DEMO_CERTS_FILE = 'certs_demo.json';

/** 阶段 2：需求单类型与时限、必备认证（配置），Demo 任务工单与认证档案（app/seed/demo，gen_stage2b.py 生成，虚构）。 */
export async function importStage2bDemo(pool: Pool, dir: string, log: (m: string) => void = console.log) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (await seedConfig(c, TICKET_SLA, 'TICKET-SLA', '需求单类型与时限', DEFAULT_TICKET_SLA, 'PRD v2.0 §8.3')) log('[seed] 已发布需求单类型与时限 TICKET-SLA v1');
    if (await seedConfig(c, CERT_REQUIREMENT, 'CERT-REQ', '必备认证（玩具 / 灯具）', DEFAULT_CERT_REQUIREMENT, 'PRD v2.0 §8.4')) log('[seed] 已发布必备认证 CERT-REQ v1');
    if (await seedConfig(c, AD_STRATEGY, 'AD-STRATEGY', '广告策略包（保守 / 敏捷）', DEFAULT_AD_STRATEGY, 'PRD v2.0 D4')) log('[seed] 已发布广告策略包 AD-STRATEGY v1');
    if (await seedConfig(c, RULE_SET, 'ADS-RULES', '广告调整规则（Demo）', DEMO_ADS_RULE_SET, 'PRD v2.0 §6.6 假设参数表')) log('[seed] 已发布规则集 ADS-RULES v1');
    const emp = new Map((await c.query<{ empNo: string; id: string; name: string }>(`SELECT emp_no AS "empNo", id, name FROM platform_org.employees`)).rows.map((r) => [r.empNo, r]));
    if (!(await c.query(`SELECT 1 FROM platform_ticket.tickets LIMIT 1`)).rowCount) {
      const t = JSON.parse(readFileSync(join(dir, DEMO_TICKETS_FILE), 'utf8')) as { tickets: DemoTicket[] };
      const sla = DEFAULT_TICKET_SLA.types;
      for (const x of t.tickets) {
        const req = emp.get(x.requester);
        const asg = x.assignee ? emp.get(x.assignee) : undefined;
        if (!req) throw new Error(`Demo 工单发起人不存在：${x.requester}`);
        const { rows } = await c.query<{ id: string }>(
          `INSERT INTO platform_ticket.tickets(type, subtype, title, parent_asin, priority, requester_id, requester_name, assignee_id, assignee_name, status, sla_days, std_hours, due_date,
                  rework_count, created_at, assigned_at, delivered_at, closed_at, on_time, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,
                   CASE WHEN $18::timestamptz IS NULL THEN NULL ELSE ($17::timestamptz AT TIME ZONE 'Asia/Shanghai')::date <= $13::date END, coalesce($18, $17, $16, $15))
           RETURNING id`,
          [x.type, x.subtype, x.title, x.parent_asin, x.priority, req.id, req.name, asg?.id ?? null, asg?.name ?? null, x.status, x.sla_days, sla[x.type]?.std_hours ?? null, x.due_date,
           x.rework_count, x.created_at, x.assigned_at, x.delivered_at, x.closed_at],
        );
        await c.query(`INSERT INTO platform_ticket.events(ticket_id, action, status_to, note, actor_name, at) VALUES ($1, 'created', $2, 'Demo 种子', $3, $4)`, [rows[0].id, x.status, req.name, x.created_at]);
        for (const d of x.deliverables) {
          await c.query(
            `INSERT INTO platform_ticket.deliverables(ticket_id, version, link, delivered_by, delivered_at, verdict, verdict_note, verdict_by, verdict_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [rows[0].id, d.version, d.link, asg?.name ?? '', d.delivered_at, d.verdict, d.verdict_note, d.verdict ? req.name : null, d.verdict_at],
          );
        }
      }
      log(`[seed] 已写入 ${t.tickets.length} 张 Demo 需求单`);
    }
    if (!(await c.query(`SELECT 1 FROM l2_compliance.certificates LIMIT 1`)).rowCount) {
      const cs = JSON.parse(readFileSync(join(dir, DEMO_CERTS_FILE), 'utf8')) as { certificates: { cert_type: string; cert_no: string; lab: string; marketplaces: string[]; skus: string[]; issued_on: string; expires_on: string }[] };
      for (const x of cs.certificates) {
        const { rows } = await c.query<{ id: string }>(
          `INSERT INTO l2_compliance.certificates(cert_type, cert_no, lab, marketplaces, issued_on, expires_on, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,'Demo 种子（虚构）','system') RETURNING id`,
          [x.cert_type, x.cert_no, x.lab, x.marketplaces, x.issued_on, x.expires_on],
        );
        for (const s of x.skus) await c.query(`INSERT INTO l2_compliance.certificate_skus(cert_id, sku) VALUES ($1,$2)`, [rows[0].id, s]);
      }
      log(`[seed] 已写入 ${cs.certificates.length} 张 Demo 认证`);
    }
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

export const DEMO_MARKET_FILE = 'market_monthly_2025-06_2026-11.csv';
export const DEMO_LAUNCH_WEEKLY_FILE = 'launch_weekly_2026-09_11.csv';
/** Demo 新品判决书（虚构，人民币）：磁性画板声明结构性 CVR 优势、未做详情页手术；星空投影灯已做过一轮手术。 */
export const DEMO_LAUNCHES: { parentAsin: string; name: string; startDate: string; params: LaunchParams; signer: string }[] = [
  {
    parentAsin: 'B0TOYT0300',
    name: '磁性画板 2026 秋季发射',
    startDate: '2026-09-01',
    signer: 'E101',
    params: { price: 128, cm: 50, cpc_lo: 6.4, cpc_hi: 8, prior_cvr: 0.12, nu: 200, p25: 60, vine: 20, review_rate: 0.03, target_week: 12, kws: 60, clicks_kw: 80, subsidy: 25, sub_weeks: 6, rank_cap: 30000, struct_adv: true, surgery: false, claim: '磁吸笔 + 不掉珠结构：家长差评里最多的“珠子脱落”被结构性解决' },
  },
  {
    parentAsin: 'B0LGTL0300',
    name: '星空投影灯 2026 秋季发射',
    startDate: '2026-09-01',
    signer: 'E201',
    params: { price: 175, cm: 49, cpc_lo: 7.6, cpc_hi: 9, prior_cvr: 0.11, nu: 200, p25: 80, vine: 20, review_rate: 0.02, target_week: 12, kws: 50, clicks_kw: 80, subsidy: 30, sub_weeks: 6, rank_cap: 15000, struct_adv: false, surgery: true, claim: '投影清晰度 + 白噪音二合一' },
  },
];

/**
 * 阶段 2：生命周期规则（配置）、市场与品牌拆分（月）、新品作战周报（gen_stage2c.py 生成，虚构），
 * 以及两个 Demo 发射项目：G0 / G1 已签字；磁性画板 G2 已签“满配放量”，G3 待签；星空投影灯 G2 待签。
 */
export async function importStage2cDemo(pool: Pool, dir: string, log: (m: string) => void = console.log) {
  await runJobs(
    pool,
    dir,
    [
      [marketMonthlyImporter, DEMO_MARKET_FILE, ''],
      [launchWeeklyImporter, DEMO_LAUNCH_WEEKLY_FILE, ''],
    ],
    log,
  );
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (await seedConfig(c, LIFECYCLE_RULES, 'LIFECYCLE-RULES', '生命周期规则（老品档位 / 新品阶段门）', DEFAULT_LIFECYCLE_RULES, '老品资产管理台 A1 / A4、新品发射控制台 L0–L6'))
      log('[seed] 已发布生命周期规则 LIFECYCLE-RULES v1');
    if (!(await c.query(`SELECT 1 FROM l2_lifecycle.launches LIMIT 1`)).rowCount) {
      const emp = new Map((await c.query<{ empNo: string; name: string }>(`SELECT emp_no AS "empNo", name FROM platform_org.employees`)).rows.map((r) => [r.empNo, r.name]));
      const who = (no: string) => emp.get(no) ?? no;
      for (const l of DEMO_LAUNCHES) {
        const { rows } = await c.query<{ id: string }>(
          `INSERT INTO l2_lifecycle.launches(parent_asin, name, start_date, params, g0_checks, created_by, created_at) VALUES ($1,$2,$3,$4,$5,'system','2026-08-20T10:00:00+08:00') RETURNING id`,
          [l.parentAsin, l.name, l.startDate, JSON.stringify(l.params), JSON.stringify(G0_ITEMS.map(() => true))],
        );
        const sign = (gate: string, week: number, status: string, verdict: string, at: string, by: string) =>
          c.query(
            `INSERT INTO l2_lifecycle.gate_decisions(launch_id, gate, week, system_status, system_verdict, decision, outcome, snapshot, decided_by, decided_at, note)
             VALUES ($1,$2,$3,$4,$5,'accept',$4,'{"seed": true}',$6,$7,'Demo 种子')`,
            [rows[0].id, gate, week, status, verdict, by, at],
          );
        await sign('G0', 0, 'pass', 'G0 清单齐备', '2026-08-28T15:00:00+08:00', who('E001'));
        await sign('G1', 2, 'pass', 'G1 通过', '2026-09-15T11:00:00+08:00', who(l.signer));
        if (l.parentAsin === 'B0TOYT0300') await sign('G2', 8, 'full', 'G2 通过 · 满配放量', '2026-10-27T16:00:00+08:00', who(l.signer));
      }
      log(`[seed] 已写入 ${DEMO_LAUNCHES.length} 个 Demo 新品发射项目`);
    }
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

export const DEMO_DEMAND_FILE = 'demand_monthly_2025-06_2026-11.csv';
export const DEMO_INVENTORY_FILE = 'inventory_2026-11-30.csv';
export const DEMO_SEARCH_TERMS_FILE = 'search_terms_2026-10_11.csv';

/** 阶段 2：预测与补货参数（配置）、月度需求与流量、库存快照（gen_stage2d.py 生成，虚构）。预测作业由用户在页面运行。 */
export async function importStage2dDemo(pool: Pool, dir: string, log: (m: string) => void = console.log) {
  await runJobs(
    pool,
    dir,
    [
      [demandMonthlyImporter, DEMO_DEMAND_FILE, ''],
      [inventorySnapshotImporter, DEMO_INVENTORY_FILE, ''],
      [searchTermImporter, DEMO_SEARCH_TERMS_FILE, ''],
    ],
    log,
  );
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (await seedConfig(c, FORECAST_SETTINGS, 'FORECAST-SETTINGS', '预测与补货参数', DEFAULT_FORECAST_SETTINGS, '月销预测台 F5 / F6')) log('[seed] 已发布预测与补货参数 FORECAST-SETTINGS v1');
    // 关键词规则包：Demo 词库 + 内置缺省的停用词 / 阈值 / 季节 / Bulk 汇率
    const kw = JSON.parse(readFileSync(join(dir, '..', 'keyword_packs_v1.json'), 'utf8')) as { packs: (Partial<RulePack> & { code: string; name: string })[] };
    for (const { code, ...p } of kw.packs) {
      const params: RulePack = { ...DEFAULT_RULE_PACK, ...p, thresholds: { ...DEFAULT_RULE_PACK.thresholds, ...p.thresholds } };
      if (await seedConfig(c, KEYWORD_RULE_PACK, code, p.name, params, '玩具批处理引擎 / 关键词结构分析台 / 搜索词分组台')) log(`[seed] 已发布关键词规则包 ${code} v1`);
    }
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

export const DEMO_MKT_ATTR_FILE = 'mkt_attribution_2026-09_11.csv';
export const DEMO_MKT_EDM_FILE = 'mkt_edm_sends_2026-09_11.csv';
export const DEMO_MKT_MEMBERS_FILE = 'mkt_members_2026-06_11.csv';

type DemoCampaign = {
  code: string; name: string; channel: string; parents: string[]; owner: string; budget: number; start: string; end: string; tags: string[]; codes: string[];
  target: number | null; plan: string; status: 'draft' | 'submitted' | 'approved' | 'closed'; approver?: string; cost?: number; review?: string;
};
/** Demo 营销活动（虚构）：归因标识与 gen_stage2e.py 对应；TT-SPARK-01 故意不登记，演示“归因标识未关联活动”。 */
export const DEMO_CAMPAIGNS: DemoCampaign[] = [
  { code: 'MKT-2610-EDM-PRIME', name: 'Prime 会员日玩具 EDM', channel: 'edm', parents: ['B0TOYT0100', 'B0TOYT0200', 'B0TOYT0300'], owner: 'E403', budget: 3000, start: '2026-10-06', end: '2026-10-09',
    tags: ['EDM-PD-OCT'], codes: ['PDKIDS15'], target: 15000, plan: '会员分群：近 90 天打开过邮件的家长用户；预告 + 最后 48 小时两封', status: 'closed', approver: 'E101', cost: 2600,
    review: '分群后打开率 31%，高于周报；优惠码贡献约三成订单。下次把预告提前到 3 天前，并给未打开者补发一次。' },
  { code: 'MKT-2610-CMTY-HWN', name: '万圣节会员活动（Facebook 群组）', channel: 'community', parents: ['B0LGTL0300', 'B0LGTL0100'], owner: 'E404', budget: 4000, start: '2026-10-15', end: '2026-10-31',
    tags: ['FB-HWN-26'], codes: ['SPOOKY10'], target: 15000, plan: '群内晒图抽奖 + 专属 9 折码，拉新同时带动星空投影灯', status: 'closed', approver: 'E201', cost: 4200,
    review: '群组新增 306 人、活跃率回升；奖品成本超预算 5%。晒图内容可复用到详情页 A+。' },
  { code: 'MKT-2611-INF-STAR', name: '红人合作：星空投影灯开箱', channel: 'influencer', parents: ['B0LGTL0300'], owner: 'E404', budget: 12000, start: '2026-11-01', end: '2026-11-15',
    tags: ['INF-STAR-01', 'INF-STAR-02'], codes: [], target: 60000, plan: '2 位家居类红人：长视频开箱 + 短视频种草，各自独立归因标签', status: 'closed', approver: 'E201', cost: 11500,
    review: '长视频转化率明显高于短视频；获客成本偏高（约 ¥46 / 单），下次改按归因销售额阶梯付费。' },
  { code: 'MKT-2611-EDM-BF', name: '黑五网一 EDM 系列', channel: 'edm', parents: [], owner: 'E403', budget: 5000, start: '2026-11-20', end: '2026-12-01',
    tags: ['EDM-BF-26'], codes: ['BFVIP20'], target: 40000, plan: '全店：抢先看、开场、VIP 加码、最后一天、网一返场共 5 封', status: 'approved', approver: 'E001' },
  { code: 'MKT-2611-DEAL-BF', name: '站外 Deal：黑五玩具', channel: 'deal', parents: ['B0TOYT0200', 'B0TOYT0300'], owner: 'E404', budget: 6000, start: '2026-11-24', end: '2026-11-30',
    tags: [], codes: ['DEALBF25'], target: 20000, plan: 'Deal 站首页位 + 专属 75 折码（单码限用一次）', status: 'approved', approver: 'E101' },
  { code: 'MKT-2612-EDM-XMAS', name: '圣诞礼物指南 EDM', channel: 'edm', parents: ['B0TOYT0100', 'B0TOYT0200', 'B0TOYT0300'], owner: 'E403', budget: 3500, start: '2026-12-15', end: '2026-12-22',
    tags: ['EDM-XMAS-26'], codes: ['XMAS15'], target: 18000, plan: '按孩子年龄段分 3 组推送礼物指南，最后发货日提醒', status: 'submitted' },
  { code: 'MKT-2612-CMTY-NY', name: '新年会员抽奖（Discord）', channel: 'community', parents: ['B0LGTL0100'], owner: 'E404', budget: 1500, start: '2026-12-28', end: '2027-01-05',
    tags: ['DC-NY-27'], codes: [], target: null, plan: '草稿：奖品与规则待定', status: 'draft' },
];

/** 阶段 2：站外营销——归因明细、邮件发送、会员与私域（gen_stage2e.py 生成，虚构）与 Demo 营销活动。 */
export async function importStage2eDemo(pool: Pool, dir: string, log: (m: string) => void = console.log) {
  await runJobs(
    pool,
    dir,
    [
      [attributionImporter, DEMO_MKT_ATTR_FILE, ''],
      [edmSendsImporter, DEMO_MKT_EDM_FILE, ''],
      [memberMonthlyImporter, DEMO_MKT_MEMBERS_FILE, ''],
    ],
    log,
  );
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (!(await c.query(`SELECT 1 FROM l2_marketing.campaigns LIMIT 1`)).rowCount) {
      const emp = new Map((await c.query<{ empNo: string; id: string; name: string }>(`SELECT emp_no AS "empNo", id, name FROM platform_org.employees`)).rows.map((r) => [r.empNo, r]));
      for (const x of DEMO_CAMPAIGNS) {
        const owner = emp.get(x.owner);
        const appr = x.approver ? emp.get(x.approver) : undefined;
        if (!owner) throw new Error(`Demo 营销活动负责人不存在：${x.owner}`);
        const submitted = x.status === 'draft' ? null : `${x.start}T10:00:00+08:00`;
        const subAt = submitted ? new Date(Date.parse(submitted) - 7 * 86_400_000).toISOString() : null;
        const decAt = appr && subAt ? new Date(Date.parse(subAt) + 86_400_000).toISOString() : null;
        await c.query(
          `INSERT INTO l2_marketing.campaigns(code, name, channel, parent_asins, owner_id, budget, start_date, end_date, tags, promo_codes, target_sales, plan_note, status,
                  actual_cost, review_note, created_at, submitted_at, decided_name, decided_at, decision_note, closed_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, coalesce($16::timestamptz, now()), $16, $17, $18, $19, $20)`,
          [x.code, x.name, x.channel, x.parents, owner.id, x.budget, x.start, x.end, x.tags, x.codes, x.target, x.plan, x.status,
           x.cost ?? null, x.review ?? null, subAt, appr?.name ?? null, decAt, appr ? 'Demo 种子' : null,
           x.status === 'closed' ? new Date(Date.parse(`${x.end}T18:00:00+08:00`) + 16 * 86_400_000).toISOString() : null],
        );
      }
      log(`[seed] 已写入 ${DEMO_CAMPAIGNS.length} 个 Demo 营销活动`);
    }
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

/** Demo 产品树（虚构）：每个父 ASIN 一个 SPU；产品线按用途。 */
const DEMO_PRODUCT_LINES: Record<string, string> = { B0TOYT0100: '绘画写字', B0TOYT0200: '角色扮演', B0TOYT0300: '绘画写字', B0LGTL0100: '氛围灯', B0LGTL0200: '氛围灯', B0LGTL0300: '投影灯' };

/**
 * 阶段 2：产品主数据治理 Demo（虚构）——SPU / SKU 映射；两个店铺同步来的新变体 Listing 没挂父 ASIN（也没映射 SPU）；
 * 张三已为玩具店的新变体提交“挂到儿童液晶写字板”的变更申请（待审批），灯具店的新变体无人处理（进质量待办）。
 */
export async function importStage2fDemo(pool: Pool, log: (m: string) => void = console.log) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (!(await c.query(`SELECT 1 FROM platform_mdm.spus LIMIT 1`)).rowCount) {
      const parents = (await c.query<{ asin: string; name: string; category: string | null }>(`SELECT asin, name, category FROM platform_mdm.parent_asins ORDER BY asin`)).rows;
      for (const p of parents) {
        const code = `SPU-${p.asin.slice(2, 3)}${p.asin.slice(-4, -2)}`;
        await c.query(`INSERT INTO platform_mdm.spus(code, name, category, product_line, parent_asin, source) VALUES ($1,$2,$3,$4,$5,'demo')`, [code, p.name, p.category, DEMO_PRODUCT_LINES[p.asin] ?? null, p.asin]);
        await c.query(
          `INSERT INTO platform_mdm.skus(sku, spu_code, name, source) SELECT DISTINCT ON (sku) sku, $1, name, 'demo' FROM platform_mdm.listings WHERE parent_asin = $2 AND sku IS NOT NULL ORDER BY sku`,
          [code, p.asin],
        );
      }
      await c.query(
        `INSERT INTO platform_mdm.listings(msku, shop_code, asin, parent_asin, sku, name) VALUES
           ('T01-C-US', '玩具店-US', 'B0TOYT01C0', NULL, 'KKD-T01-C', '儿童液晶写字板（款式C，新变体）'),
           ('L03-C-US', '灯具店-US', 'B0LGTL03C0', NULL, 'KKD-L03-C', '星空投影灯（款式C，新变体）')
         ON CONFLICT DO NOTHING`,
      );
      await c.query(
        `INSERT INTO platform_mdm.change_requests(object_type, object_key, action, changes, reason, issue_code, parents, requested_name, requested_at)
         VALUES ('listing', '玩具店-US|T01-C-US', 'update', '{"parent_asin": {"from": null, "to": "B0TOYT0100"}}', '店铺同步来的新颜色变体，挂到儿童液晶写字板父体下', 'listing_no_parent', '{B0TOYT0100}', '张三', '2026-12-09T10:00:00+08:00')`,
      );
      log(`[seed] 已写入 ${parents.length} 个 Demo SPU、2 个待治理的新变体 Listing 与 1 条待审批的主数据变更`);
    }
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

/** 阶段 3 ①：结算对账参数与亚马逊结算交易明细（gen_stage3a.py 生成，虚构，美元）。批次标签 = 店铺编码。 */
export const DEMO_SETTLEMENT_FILES: [string, string][] = [
  ['settlement_toys_2026-11.csv', '玩具店-US'],
  ['settlement_lights_2026-11.csv', '灯具店-US'],
];
/** 逐单计提台账：FBA 发货报告（gen_stage3b.py 由结算交易反推，虚构，个人信息列为空）。 */
export const DEMO_SHIPMENT_FILES: [string, string][] = [
  ['shipments_toys_2026-11.txt', '玩具店-US'],
  ['shipments_lights_2026-11.txt', '灯具店-US'],
];
export async function importStage3aDemo(pool: Pool, dir: string, log: (m: string) => void = console.log) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (await seedConfig(c, SETTLEMENT_SETTINGS, 'SETTLEMENT', '结算对账参数', DEFAULT_SETTLEMENT_SETTINGS, '阶段 3 ROI 评估 §2.1（Demo 汇率 USD 7.10）')) log('[seed] 已发布结算对账参数 SETTLEMENT v1');
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
  await runJobs(
    pool,
    dir,
    [
      ...DEMO_SETTLEMENT_FILES.map(([f, shop]) => [settlementImporter, f, shop] as [Importer, string, string]),
      ...DEMO_SHIPMENT_FILES.map(([f, shop]) => [shipmentsImporter, f, shop] as [Importer, string, string]),
    ],
    log,
  );
}

/** 阶段 3 ②：领星供应链导出（gen_stage3c.py 生成，虚构）。快照类批次标签 = 快照日期。 */
export const DEMO_SUPPLY_FILES: [Importer, string, string][] = [
  [supplierImporter, 'lx_suppliers.csv', ''],
  [purchaseImporter, 'lx_purchase_2026-09_11.csv', ''],
  [inboundImporter, 'lx_inbound_2026-09_11.csv', ''],
  [fbaStockImporter, 'lx_fba_stock_2026-11-30.csv', '2026-11-30'],
  [localStockImporter, 'lx_local_stock_2026-11-30.csv', '2026-11-30'],
];
export async function importStage3cDemo(pool: Pool, dir: string, log: (m: string) => void = console.log) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (await seedConfig(c, SUPPLIER_SCORING, 'SUPPLIER', '供应商评分参数', DEFAULT_SUPPLIER_SCORING, '阶段 3 ROI 评估 §2.2')) log('[seed] 已发布供应商评分参数 SUPPLIER v1');
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
  await runJobs(pool, dir, DEMO_SUPPLY_FILES, log);
}

/** 阶段 3 ③：客服与账户健康（gen_stage3d.py 生成，虚构，SP-API 报告原格式）。批次标签 = 店铺编码。 */
export const DEMO_CS_FILES: [Importer, string, string][] = [
  [feedbackImporter, 'cs_feedback_toys_2026-09_11.txt', '玩具店-US'],
  [feedbackImporter, 'cs_feedback_lights_2026-09_11.txt', '灯具店-US'],
  [fbaReturnsImporter, 'cs_fba_returns_toys_2026-09_11.txt', '玩具店-US'],
  [fbaReturnsImporter, 'cs_fba_returns_lights_2026-09_11.txt', '灯具店-US'],
  [mfnReturnsImporter, 'cs_mfn_returns_lights_2026-09_11.txt', '灯具店-US'],
  ...(['2026-09', '2026-10', '2026-11'] as const).flatMap((p) =>
    (['toys', 'lights'] as const).flatMap((t) => {
      const shop = t === 'toys' ? '玩具店-US' : '灯具店-US';
      return [
        [accountHealthImporter, `cs_health_v2_${t}_${p}.json`, shop],
        [accountHealthImporter, `cs_health_v1_${t}_${p}.xml`, shop],
      ] as [Importer, string, string][];
    }),
  ),
];
/** Demo 客服参数：玩具店 → E602 许客服，灯具店 → E603 何客服；客服经理 E601 不登记店铺（按全部店铺取数）。 */
export const DEMO_CS_SETTINGS: CsSettings = { ...DEFAULT_CS_SETTINGS, shop_agents: { '玩具店-US': ['E602'], '灯具店-US': ['E603'] }, return_rate_alert: 0.06 };
export async function importStage3dDemo(pool: Pool, dir: string, log: (m: string) => void = console.log) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (await seedConfig(c, CS_SETTINGS, 'CS', '客服参数', DEMO_CS_SETTINGS, '阶段 3 ③ / SP-API 接入评估 §2')) log('[seed] 已发布客服参数 CS v1');
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
  await runJobs(pool, dir, DEMO_CS_FILES, log);
}

/**
 * 阶段 3 S3 Demo（gen_stage3e.py）：SP-API 库存规划报告 2026-12-07（两个店铺，成本按销售明细补）、Review 主题与趋势（12 个子 ASIN，美国站）。
 * 依赖 04 号销售明细（单位成本）与主数据 Listing（子 ASIN → 父 ASIN）。
 */
export const DEMO_S3_FILES: [Importer, string, string][] = [
  [spFbaInventoryImporter, 'sp_fba_inventory_toys_2026-12-07.txt', '玩具店-US'],
  [spFbaInventoryImporter, 'sp_fba_inventory_lights_2026-12-07.txt', '灯具店-US'],
  [reviewTopicsImporter, 'review_topics_2026-12-06.json', ''],
  [reviewTrendsImporter, 'review_trends_2026-12-06.json', ''],
];
export async function importStage3eDemo(pool: Pool, dir: string, log: (m: string) => void = console.log) {
  await runJobs(pool, dir, DEMO_S3_FILES, log);
}

/** S3 收尾：FBA 赔偿报告（与 11 月结算里的赔偿行对上）+ 两个店铺 2026-11-24 至 12-07 每天一份全部 Listing 报告（gen_stage3f.py）。 */
export function demoStage3fFiles(): [Importer, string, string][] {
  const out: [Importer, string, string][] = [
    [reimbursementImporter, 'sp_reimbursements_toys_2026-12-07.txt', '玩具店-US'],
    [reimbursementImporter, 'sp_reimbursements_lights_2026-12-07.txt', '灯具店-US'],
  ];
  for (let d = Date.UTC(2026, 10, 24); d <= Date.UTC(2026, 11, 7); d += 86400_000) {
    const day = new Date(d).toISOString().slice(0, 10);
    out.push([listingsAllImporter, `listings/sp_listings_toys_${day}.txt`, `玩具店-US@${day}`], [listingsAllImporter, `listings/sp_listings_lights_${day}.txt`, `灯具店-US@${day}`]);
  }
  return out;
}
export async function importStage3fDemo(pool: Pool, dir: string, log: (m: string) => void = console.log) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (await seedConfig(c, LISTING_SETTINGS, 'LISTING', 'Listing 变更日志参数', DEFAULT_LISTING_SETTINGS, 'SP-API 接入评估 §6 S3')) log('[seed] 已发布 Listing 变更日志参数 LISTING v1');
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
  await runJobs(pool, dir, demoStage3fFiles(), log);
}

interface DemoTicket {
  type: string; subtype: string | null; title: string; parent_asin: string | null; priority: string; requester: string; assignee: string | null; status: string;
  sla_days: number; due_date: string; created_at: string; assigned_at: string | null; delivered_at: string | null; closed_at: string | null; rework_count: number;
  deliverables: { version: number; delivered_at: string; verdict: string | null; verdict_at: string | null; verdict_note: string | null; link: string }[];
}

async function runJobs(pool: Pool, demoDir: string, jobs: [Importer, string, string][], log: (m: string) => void) {
  for (const [importer, file, label] of jobs) {
    const content = readFileSync(join(demoDir, file));
    const p = await prepare(importer, { fileName: basename(file), content, label });
    const client = await pool.connect();
    try {
      const dup = await client.query(`SELECT id FROM platform_ingest.batches WHERE importer = $1 AND file_sha256 = $2 AND label = $3 AND status = 'active'`, [
        importer.code,
        p.sha256,
        p.label,
      ]);
      if (dup.rowCount) {
        log(`[seed] ${file} 已导入（批次 #${dup.rows[0].id}），跳过`);
        continue;
      }
      await client.query('BEGIN');
      const out = await commit(client, importer, p, { fileName: basename(file), mode: 'merge', userId: null });
      await client.query('COMMIT');
      log(`[seed] 已导入 ${file}：批次 #${out.batchId}，${out.stats.inserted} 行`);
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
}

/** SP-API S4：Data Kiosk 经济数据 2026-11（gen_stage4a.py，由 04 号反推），作为重建销售明细时账户级费用的分摊依据。 */
export const DEMO_S4_FILES: [Importer, string, string][] = [
  [economicsImporter, 'sp_economics_toys_2026-11.jsonl', '玩具店-US'],
  [economicsImporter, 'sp_economics_lights_2026-11.jsonl', '灯具店-US'],
  [ordersImporter, 'orders_toys_2026-11.txt', '玩具店-US'],
  [ordersImporter, 'orders_lights_2026-11.txt', '灯具店-US'],
];
export async function importStage4aDemo(pool: Pool, dir: string, log: (m: string) => void = console.log) {
  await runJobs(pool, dir, DEMO_S4_FILES, log);
}

/**
 * 市场尽调 Demo（原「市场尽调记分卡台」的两个演示利基，虚构）：ABA 热门搜索词周报（gen_diligence.py）+ 两份尽调草稿，
 * 负责人 E401 郑开发、目标事业部一（玩具）。A = 成熟拥挤利基（经济维硬否决），B = 早期成长利基。
 */
export const DEMO_DILIGENCE: { code: string; name: string; inputs: DiligenceInputs }[] = [
  {
    code: 'DD-2026-901',
    name: 'lcd writing tablet（成熟拥挤）',
    inputs: {
      demand: { sales360: 588000, g360: 0.07, g90: 0.04, priceAvg: 13.5, products: 380, newShare: 0.06, badgeSum: 31000, targetMonthly: 3000 },
      seedTerms: ['lcd writing tablet', 'writing tablet for kids', 'doodle board', 'drawing tablet for kids', 'kids drawing pad'],
      abaManual: [],
      census: [
        { kw: 'lcd writing tablet', ads: 10, brands: 7, revMed: 2800, revP25: 950, pLo: 6.99, pHi: 25.99, vid: 0.7, aplus: 0.85 },
        { kw: 'writing tablet for kids', ads: 9, brands: 8, revMed: 2100, revP25: 720, pLo: 7.99, pHi: 22.99, vid: 0.65, aplus: 0.8 },
        { kw: 'doodle board', ads: 11, brands: 6, revMed: 3400, revP25: 1100, pLo: 5.99, pHi: 29.99, vid: 0.75, aplus: 0.9 },
      ],
      econ: { price: 15.99, cogs: 3.2, freight: 0.9, commPct: 0.15, fba: 5.1, other: 0.3, cpcLo: 1.05, cpcHi: 1.45, cvr: 0.1, structAdv: false },
      diff: { claim: '更大尺寸 + 更多颜色的常规迭代（与现有头部无本质差异）', rating: 2, arch: true, modGap: false, visual: false },
      timing: { peakMonth: 12, launchMonth: 8, rampWeeks: 10, certWeeks: 4, gated: false, storageRisk: 'high' },
    },
  },
  {
    code: 'DD-2026-902',
    name: 'montessori travel busy kit（早期成长）',
    inputs: {
      demand: { sales360: 132000, g360: 0.28, g90: 0.41, priceAvg: 24.9, products: 85, newShare: 0.14, badgeSum: 6800, targetMonthly: 1200 },
      seedTerms: ['montessori travel toys', 'toddler busy kit', 'travel activities for toddlers', 'quiet book alternative'],
      abaManual: [],
      census: [
        { kw: 'montessori travel toys', ads: 6, brands: 10, revMed: 210, revP25: 90, pLo: 14.99, pHi: 34.99, vid: 0.45, aplus: 0.55 },
        { kw: 'toddler busy kit', ads: 5, brands: 9, revMed: 260, revP25: 105, pLo: 16.99, pHi: 32.99, vid: 0.4, aplus: 0.5 },
        { kw: 'travel activities for toddlers', ads: 7, brands: 11, revMed: 180, revP25: 75, pLo: 12.99, pHi: 29.99, vid: 0.35, aplus: 0.45 },
      ],
      econ: { price: 26.99, cogs: 5.8, freight: 1.6, commPct: 0.15, fba: 6.4, other: 0.4, cpcLo: 0.55, cpcHi: 0.85, cvr: 0.13, structAdv: true },
      diff: { claim: '唯一按 12–36 月龄分阶换件的旅行忙碌板：磁吸模块可单独补购，解决差评榜首"三天玩腻"', rating: 4, arch: true, modGap: true, visual: true },
      timing: { peakMonth: 12, launchMonth: 6, rampWeeks: 10, certWeeks: 3, gated: false, storageRisk: 'low' },
    },
  },
];

export async function importDiligenceDemo(pool: Pool, dir: string, log: (m: string) => void = console.log) {
  await runJobs(pool, dir, [[abaImporter, 'aba_search_terms_US_2026-11-28.csv', 'US 2026-11-28 WEEK']], log);
  const { rows: emp } = await pool.query<{ id: string }>(`SELECT id FROM platform_org.employees WHERE emp_no = 'E401'`);
  if (!emp.length) return;
  for (const d of DEMO_DILIGENCE) {
    const { rowCount } = await pool.query(
      `INSERT INTO l2_diligence.dossiers(code, name, category, marketplace, currency, bu_unit, owner_id, inputs, created_by)
       VALUES ($1, $2, '玩具', 'US', 'USD', 'ORG-OPS-BU1', $3, $4, 'system') ON CONFLICT (code) DO NOTHING`,
      [d.code, d.name, emp[0].id, JSON.stringify(d.inputs)],
    );
    if (rowCount) log(`[seed] 已写入尽调档案 ${d.code} ${d.name}`);
  }
}
