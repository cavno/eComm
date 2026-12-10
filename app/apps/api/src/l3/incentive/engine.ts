/**
 * 提成与奖金核算引擎（v1.0 §17.3；配置基线 V1.1 第 3 节 8 个 Demo 方案；金标准 calc_demo.py 第七节）。
 *
 * 纯函数：输入为某期间的业绩事实、考核等级、扣减/事件、专项指标、上期结转，以及当期生效的方案参数；
 * 输出为结果行（与 10 号预期结果同结构）与结转状态。方案按“模板”实现，模板之间的依赖
 * （事业部贡献利润 → 运营部贡献利润 → 支持岗奖金池）通过共享状态传递，执行顺序固定。
 * 所有费率、门槛、系数、封顶、发放比例均来自方案参数，无硬编码业务常量。
 */

export type Bracket = [number, number | null, number];

export interface IncEmployee {
  id: string;
  empNo: string;
  name: string;
  positionName: string;
  unitCode: string;
  /** 任职职级（P1 / P2 / M1…） */
  grade: string;
  salary: number | null;
  incentiveCode: string | null;
}

export interface IncParent {
  asin: string;
  name: string;
  buUnit: string | null;
  category: string | null;
  /** 该月生效的组合角色（战略与组合模块） */
  role?: string | null;
}

/** 父 ASIN × 月合计（结算口径）。ad / refund / longterm 为原始符号（费用为负）。 */
export interface IncParentMonth {
  sales: number;
  gross: number;
  payback: number;
  invest: number;
  ad: number;
  refund: number;
  longterm: number;
}

export interface IncPersonMonth {
  attrGross: Record<string, number>;
  opsGross: number;
  opsGrossTarget: number;
  salesActual: number;
  salesTarget: number;
  scope: string[];
}

export interface IncEvent {
  type: string;
  key: string;
  parentAsin: string;
  empRef: string;
  value: number | null;
  note: string;
}

export interface IncMetricInput {
  type: string;
  subject: string;
  metrics: Record<string, number>;
}

export interface IncScheme {
  code: string;
  name: string;
  versionNo: number;
  params: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface IncSettings {
  perf_coef: Record<string, number>;
}

export interface IncomeInput {
  period: string;
  /** 有销售数据的月份（升序），滚动窗口只计这些月份 */
  monthsWithData: string[];
  employees: IncEmployee[];
  grades: Map<string, string>;
  settings: IncSettings;
  parents: IncParent[];
  pm: Map<string, IncParentMonth>;
  /** `${employeeId}|${YYYY-MM}` → 个人业绩事实（窗口内各月） */
  people: Map<string, IncPersonMonth>;
  /** 当期销售明细行（归属到角色的逐行份额用于新品分成、广告投放所属事业部） */
  rows: { parentAsin: string; dateFrom: string; gross: number }[];
  sharesOn: (parentAsin: string, day: string) => Map<string, Map<string, number>>;
  opsFraction: (parentAsin: string) => Map<string, number>;
  /** unit 是否在 ancestor 的子树内（含自身） */
  underUnit: (unit: string, ancestor: string) => boolean;
  events: IncEvent[];
  metrics: IncMetricInput[];
  /** 上期结转：方案编码 → 状态 */
  carryIn: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface IncResult {
  employeeId: string;
  empNo: string;
  name: string;
  positionName: string;
  unitCode: string;
  schemeCode: string;
  schemeLabel: string;
  versionNo: number;
  base: number;
  gate: string;
  calc: number;
  coefs: string;
  deduct: number;
  cap: number | null;
  poolOut: number;
  poolIn: number;
  final: number;
  current: number;
  deferred: number;
  releaseAt: string;
  note: string;
  trace: string[];
}

export interface IncOutput {
  results: IncResult[];
  carryOut: Record<string, unknown>;
  warnings: string[];
  shared: { buContrib: Record<string, number>; deptContrib: number | null };
}

/** 模板执行顺序：利润类在前（产出贡献利润），奖金池在后。 */
export const TEMPLATES: Record<string, string> = {
  ops_gross: '运营毛利提成（累进 + 达成/资金效率/绩效系数 + 扣减 + 团队池）',
  bu_profit: '事业部利润提成（贡献利润 × 费率，滚动 ROI 门槛）',
  dept_profit: '部门利润提成（各事业部贡献利润 − 部门固定费用）',
  ads_efficiency: '广告效率提成（归属毛利 × 费率，TACOS 系数）',
  dev_share: '新品分成（开发人归属毛利 × 费率 + 里程碑事件）',
  plan_matrix: '计划绩效奖（周转 × 断货率矩阵 × 预测准确率）',
  saving_bonus: '降本奖（降本额 × 费率，交付与质检门槛）',
  support_pool: '支持岗奖金池（公司贡献利润 × 比例，按职级基数 × 绩效分配）',
};
export const TEMPLATE_ORDER = Object.keys(TEMPLATES);

// ───────── 工具 ─────────
export function tierLookup(table: Bracket[], x: number): number {
  const sorted = [...table].sort((a, b) => a[0] - b[0]);
  for (const [lo, hi, v] of sorted) if (x >= lo && (hi == null || x < hi)) return v;
  return sorted[0][2];
}

export function progressive(amount: number, brackets: Bracket[]): number {
  let total = 0;
  for (const [lo, hi, rate] of brackets) {
    if (amount <= lo) break;
    const upper = hi == null ? amount : Math.min(amount, hi);
    total += (upper - lo) * rate;
  }
  return total;
}

const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`;
const fix = (x: number, d = 2) => x.toFixed(d);
/** 系数、门槛按小数显示（1 → 1.0），与金标准的展示一致。 */
const fl = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
const mark = (ok: boolean) => (ok ? '✓' : '✗');
const r2 = (x: number) => Math.round(x * 100) / 100;
const join = (a: string, b: string) => (a ? `${a}；${b}` : b);

function addMonths(ym: string, n: number) {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

function lastDay(ym: string) {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}

/** 发放时点：quarter_end 季末 · year_end 年末 · current 当月；release_note 为附加说明。 */
export function releaseText(kind: string | undefined, ym: string, note?: string) {
  const [y, m] = ym.split('-').map(Number);
  let s: string;
  if (kind === 'quarter_end') s = lastDay(`${y}-${String(Math.ceil(m / 3) * 3).padStart(2, '0')}`);
  else if (kind === 'year_end') s = `${y}-12-31`;
  else s = '当月';
  return s + (note ?? '');
}

// ───────── 引擎 ─────────
type Ctx = IncomeInput & {
  shared: IncOutput['shared'];
  carryOut: Record<string, unknown>;
  warnings: string[];
  results: IncResult[];
  byRef: Map<string, IncEmployee>;
};

export function computeIncentives(input: IncomeInput, schemes: IncScheme[]): IncOutput {
  const byRef = new Map<string, IncEmployee>();
  for (const e of input.employees) {
    byRef.set(e.empNo, e);
    if (!byRef.has(e.name)) byRef.set(e.name, e);
  }
  const ctx: Ctx = { ...input, shared: { buContrib: {}, deptContrib: null }, carryOut: {}, warnings: [], results: [], byRef };
  const ordered = [...schemes].sort(
    (a, b) => TEMPLATE_ORDER.indexOf(a.params.template) - TEMPLATE_ORDER.indexOf(b.params.template) || a.code.localeCompare(b.code),
  );
  for (const s of ordered) {
    const fn = RUNNERS[s.params.template as string];
    if (!fn) throw new Error(`方案 ${s.code} 的模板 ${s.params.template} 未实现`);
    const members = input.employees.filter((e) => e.incentiveCode === s.code).sort((a, b) => a.empNo.localeCompare(b.empNo));
    if (!members.length && s.params.template !== 'bu_profit') {
      ctx.warnings.push(`方案 ${s.code} 没有适用员工（岗位的提成方案编码未指向它）`);
      continue;
    }
    fn(ctx, s, members);
  }
  return { results: ctx.results, carryOut: ctx.carryOut, warnings: ctx.warnings, shared: ctx.shared };
}

function perfOf(ctx: Ctx, e: IncEmployee) {
  const g = ctx.grades.get(e.empNo);
  if (!g) throw new Error(`${e.empNo} ${e.name} 缺少 ${ctx.period} 绩效等级`);
  const c = ctx.settings.perf_coef[g];
  if (c == null) throw new Error(`绩效等级 ${g} 未配置系数（提成通用设置 perf_coef）`);
  return { grade: g, coef: c };
}

function windowMonths(ctx: Ctx, n: number) {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const m = addMonths(ctx.period, -i);
    if (ctx.monthsWithData.includes(m)) out.push(m);
  }
  return out;
}

function sumPm(ctx: Ctx, asins: Iterable<string>, months: string[], key: keyof IncParentMonth) {
  let s = 0;
  for (const m of months) for (const a of asins) s += ctx.pm.get(`${a}|${m}`)?.[key] ?? 0;
  return s;
}

function person(ctx: Ctx, e: IncEmployee, ym: string): IncPersonMonth {
  return ctx.people.get(`${e.id}|${ym}`) ?? { attrGross: {}, opsGross: 0, opsGrossTarget: 0, salesActual: 0, salesTarget: 0, scope: [] };
}

function metricFor(ctx: Ctx, type: string, e: IncEmployee) {
  return ctx.metrics.find((m) => m.type === type && ctx.byRef.get(m.subject)?.id === e.id)?.metrics ?? null;
}

function payout(ctx: Ctx, s: IncScheme, final: number) {
  const rate = Number(s.params.payout_current ?? 1);
  return { current: final * rate, deferred: final * (1 - rate), releaseAt: releaseText(s.params.release, ctx.period, s.params.release_note) };
}

function push(ctx: Ctx, s: IncScheme, e: IncEmployee, r: Omit<IncResult, 'employeeId' | 'empNo' | 'name' | 'positionName' | 'unitCode' | 'schemeCode' | 'schemeLabel' | 'versionNo'>) {
  ctx.results.push({
    employeeId: e.id,
    empNo: e.empNo,
    name: e.name,
    positionName: e.positionName,
    unitCode: e.unitCode,
    schemeCode: s.code,
    schemeLabel: `${s.code} ${s.name}`,
    versionNo: s.versionNo,
    ...r,
  });
}

/** 当期有销售的事业部（父 ASIN 所属利润中心），按父 ASIN 顺序。 */
function businessUnits(ctx: Ctx) {
  const units: string[] = [];
  for (const p of ctx.parents) if (p.buUnit && ctx.pm.has(`${p.asin}|${ctx.period}`) && !units.includes(p.buUnit)) units.push(p.buUnit);
  return units;
}
const asinsOf = (ctx: Ctx, pred: (bu: string) => boolean) => ctx.parents.filter((p) => p.buUnit && pred(p.buUnit)).map((p) => p.asin);

type Runner = (ctx: Ctx, s: IncScheme, members: IncEmployee[]) => void;

const RUNNERS: Record<string, Runner> = {
  // ───────── DEMO-OPS-01 运营毛利提成 ─────────
  ops_gross(ctx, s, members) {
    const p = s.params;
    const inputs = p.inputs ?? {};
    const carryIn: Record<string, number> = ctx.carryIn[s.code]?.negative ?? {};
    const negative: Record<string, number> = {};
    const wm = windowMonths(ctx, Number(p.payback_rate_window_months ?? 1));
    type Pre = { e: IncEmployee; personal: number; poolOut: number; row: Omit<IncResult, 'employeeId' | 'empNo' | 'name' | 'positionName' | 'unitCode' | 'schemeCode' | 'schemeLabel' | 'versionNo' | 'poolIn' | 'final' | 'current' | 'deferred' | 'releaseAt'> };
    const pre: Pre[] = [];
    for (const e of members) {
      const st = person(ctx, e, ctx.period);
      const attrG = st.opsGross;
      const scope = st.scope;
      const sSales = sumPm(ctx, scope, [ctx.period], 'sales');
      const sGross = sumPm(ctx, scope, [ctx.period], 'gross');
      const margin = sSales ? sGross / sSales : 0;
      const completion = st.salesTarget ? st.salesActual / st.salesTarget : 0;
      let wSales = 0, wPayback = 0, wInvest = 0; // prettier-ignore
      for (const m of wm) {
        const sc = person(ctx, e, m).scope;
        wSales += sumPm(ctx, sc, [m], 'sales');
        wPayback += sumPm(ctx, sc, [m], 'payback');
        wInvest += sumPm(ctx, sc, [m], 'invest');
      }
      const paybackRateR = wSales ? (wPayback - wInvest) / wSales : 0;
      const grossAch = st.opsGrossTarget ? attrG / st.opsGrossTarget : 0;
      const okMargin = margin >= p.gate_min_margin;
      const okCompletion = completion >= p.gate_min_sales_completion;
      const gateOk = okMargin && okCompletion;
      const gate = `毛利率 ${pct(margin)}${mark(okMargin)}；销售完成率 ${pct(completion)}${mark(okCompletion)}`;
      const calc = gateOk ? progressive(Math.max(0, attrG), p.progressive) : 0;
      const c1 = tierLookup(p.gross_ach_coef, grossAch);
      const c2 = paybackRateR >= p.payback_rate_threshold ? p.payback_coef_pass : p.payback_coef_fail;
      const perf = perfOf(ctx, e);
      const afterCoef = calc * c1 * c2 * perf.coef;
      let deduct = 0;
      const dedDetail: string[] = [];
      if (gateOk || p.deductions_when_gate_failed) {
        for (const asin of scope) {
          const frac = ctx.opsFraction(asin).get(e.id) ?? 0;
          const a = ctx.pm.get(`${asin}|${ctx.period}`);
          if (!a) continue;
          const info = ctx.parents.find((x) => x.asin === asin);
          const agingValue = ctx.events.filter((ev) => ev.type === (inputs.aging_event ?? '库龄>180天货值') && ev.parentAsin === asin).reduce((t, ev) => t + (ev.value ?? 0), 0);
          const dAging = agingValue * p.ded_aging_rate * frac;
          const dLt = -a.longterm * p.ded_longterm_rate * frac;
          const bench = info?.category != null ? p.refund_benchmark?.[info.category] : undefined;
          if (bench == null) ctx.warnings.push(`${asin} 的类目「${info?.category ?? '未设置'}」没有退款率基准，未计退款超标扣减`);
          const refundRate = a.sales ? -a.refund / a.sales : 0;
          const m = a.sales ? a.gross / a.sales : 0;
          const dRef = bench == null ? 0 : Math.max(0, refundRate - bench) * a.sales * Math.max(0, m) * p.ded_refund_excess_gross_rate * frac;
          deduct += dAging + dLt + dRef;
          if (dAging || dLt || dRef) dedDetail.push(`${asin}：库龄 ${fix(dAging)} / 长期仓储 ${fix(dLt)} / 退款超标 ${fix(dRef)}（分摊比例 ${fix(frac, 4)}）`);
        }
      }
      const carried = carryIn[e.empNo] ?? 0;
      let value = afterCoef - deduct - carried;
      let note = '';
      const red = ctx.events.find((ev) => ev.type === (inputs.red_event ?? '账户健康红色事件') && ctx.byRef.get(ev.empRef)?.id === e.id);
      if (p.account_red_veto && red) {
        value = 0;
        note = `${red.type}，一票否决`;
      }
      if (value < 0) {
        negative[e.empNo] = -value;
        value = 0;
        note = join(note, `负数 ${fix(r2(negative[e.empNo]))} 结转下月`);
      }
      const cap = e.salary == null ? null : e.salary * p.cap_salary_multiple;
      if (cap == null) ctx.warnings.push(`${e.empNo} ${e.name} 未维护月薪，${s.code} 不封顶`);
      const capped = cap == null ? value : Math.min(value, cap);
      if (capped < value) note = join(note, `触发封顶 ${fl(cap!)}`);
      const poolOut = capped * p.team_pool_rate;
      pre.push({
        e,
        personal: capped - poolOut,
        poolOut,
        row: {
          base: attrG,
          gate,
          calc,
          coefs: `毛利达成${pct(grossAch)}→${fl(c1)}；滚动回款率${pct(paybackRateR)}→${fl(c2)}；绩效${perf.grade}→${fl(perf.coef)}`,
          deduct,
          cap,
          poolOut,
          note,
          trace: [
            `归属毛利=${fix(attrG)}；归属目标毛利=${fix(st.opsGrossTarget)}；销售额(考核)=${fix(st.salesActual)}；销售目标=${fix(st.salesTarget)}`,
            `负责范围=${scope.join(',') || '无'}；范围销售额=${fix(sSales)}；范围毛利=${fix(sGross)}`,
            `滚动窗口=${wm.join(',')}；滚动回款率=${pct(paybackRateR, 2)}`,
            `累进计提=${fix(calc)}；系数后=${fix(afterCoef)}；上期负数结转=${fix(carried)}`,
            `扣减明细=${dedDetail.join(' | ') || '无'}`,
          ],
        },
      });
    }
    // 团队池：按任职组织单元二次分配（按绩效加权，夹在本人交入额的 [下限, 上限] 倍之间）
    const [lo, hi] = p.pool_clamp as [number, number];
    const units = [...new Set(pre.map((x) => x.e.unitCode))];
    for (const u of units) {
      const group = pre.filter((x) => x.e.unitCode === u);
      const pool = group.reduce((t, x) => t + x.poolOut, 0);
      const weights = new Map(group.map((x) => [x.e.id, x.poolOut * perfOf(ctx, x.e).coef]));
      const wsum = [...weights.values()].reduce((t, w) => t + w, 0);
      const dist = new Map<string, number>();
      for (const x of group) {
        const contrib = pool ? pool * (x.poolOut / pool) : 0;
        const w = wsum ? (pool * weights.get(x.e.id)!) / wsum : 0;
        dist.set(x.e.id, Math.min(Math.max(w, contrib * lo), contrib * hi));
      }
      const leftover = pool - [...dist.values()].reduce((t, v) => t + v, 0);
      group.forEach((x, i) => {
        let note = x.row.note;
        if (Math.abs(leftover) > 0.005 && i === group.length - 1) note = join(note, `${u} 团队池剩余 ${fix(r2(leftover))} 结转`);
        const poolIn = dist.get(x.e.id)!;
        const rate = Number(p.payout_current ?? 1);
        push(ctx, s, x.e, {
          ...x.row,
          note,
          poolIn,
          final: x.personal + poolIn,
          current: x.personal * rate + poolIn,
          deferred: x.personal * (1 - rate),
          releaseAt: releaseText(p.release, ctx.period, p.release_note),
          trace: [...x.row.trace, `团队池（${u}）=${fix(pool)}；分得=${fix(poolIn)}`],
        });
      });
    }
    ctx.carryOut[s.code] = { negative };
  },

  // ───────── DEMO-OPS-02 事业部利润提成 ─────────
  bu_profit(ctx, s, members) {
    const p = s.params;
    for (const u of businessUnits(ctx)) {
      const g = sumPm(ctx, asinsOf(ctx, (b) => b === u), [ctx.period], 'gross');
      ctx.shared.buContrib[u] = g - p.bu_fixed_cost_alloc;
    }
    const wm = windowMonths(ctx, Number(p.roi_window_months ?? 1));
    for (const e of members) {
      const asins = asinsOf(ctx, (b) => b === e.unitCode);
      const contrib = ctx.shared.buContrib[e.unitCode];
      if (contrib == null) {
        ctx.warnings.push(`${e.empNo} ${e.name} 所在组织 ${e.unitCode} 当期没有销售，${s.code} 不计提`);
        continue;
      }
      const invest = sumPm(ctx, asins, wm, 'invest');
      const roi = invest ? sumPm(ctx, asins, wm, 'payback') / invest : 0;
      const gateOk = roi >= p.gate_min_roi;
      const calc = gateOk ? Math.max(0, contrib) * p.rate : 0;
      const c1 = gateOk ? tierLookup(p.roi_coef, roi) : 0;
      const perf = perfOf(ctx, e);
      const val = calc * c1 * perf.coef;
      const cap = e.salary == null ? null : e.salary * p.cap_salary_multiple;
      const final = cap == null ? val : Math.min(val, cap);
      push(ctx, s, e, {
        base: contrib,
        gate: `事业部滚动 ROI ${fix(roi)}${mark(gateOk)}（${wm[0]}~${ctx.period}，≥ ${fl(p.gate_min_roi)}）`,
        calc,
        coefs: `ROI系数→${gateOk ? fl(c1) : 0}；绩效${perf.grade}→${fl(perf.coef)}`,
        deduct: 0,
        cap,
        poolOut: 0,
        poolIn: 0,
        final,
        ...payout(ctx, s, final),
        note: final === val ? '' : `触发封顶 ${fl(cap!)}`,
        trace: [
          `${e.unitCode} 毛利=${fix(contrib + p.bu_fixed_cost_alloc)}；分摊固定费用=${p.bu_fixed_cost_alloc}；贡献利润=${fix(contrib)}`,
          `滚动窗口回款=${fix(sumPm(ctx, asins, wm, 'payback'))}；商品投入=${fix(invest)}`,
        ],
      });
    }
  },

  // ───────── DEMO-OPS-03 运营部利润提成 ─────────
  dept_profit(ctx, s, members) {
    const p = s.params;
    if (!Object.keys(ctx.shared.buContrib).length) throw new Error(`${s.code} 依赖事业部利润提成方案（bu_profit）先算出各事业部贡献利润`);
    const wm = windowMonths(ctx, Number(p.roi_window_months ?? 1));
    let total = 0;
    for (const e of members) {
      const bus = Object.keys(ctx.shared.buContrib).filter((u) => ctx.underUnit(u, e.unitCode));
      const contrib = bus.reduce((t, u) => t + ctx.shared.buContrib[u], 0) - p.dept_fixed_cost_alloc;
      total += contrib;
      const asins = asinsOf(ctx, (b) => bus.includes(b));
      const invest = sumPm(ctx, asins, wm, 'invest');
      const roi = invest ? sumPm(ctx, asins, wm, 'payback') / invest : 0;
      const gateOk = roi >= p.gate_min_roi;
      const calc = gateOk ? Math.max(0, contrib) * p.rate : 0;
      const c1 = gateOk ? tierLookup(p.roi_coef, roi) : 0;
      const perf = perfOf(ctx, e);
      const val = calc * c1 * perf.coef;
      const cap = e.salary == null ? null : e.salary * p.cap_salary_multiple;
      const final = cap == null ? val : Math.min(val, cap);
      push(ctx, s, e, {
        base: contrib,
        gate: `运营部滚动 ROI ${fix(roi)}${mark(gateOk)}（${wm[0]}~${ctx.period}，≥ ${fl(p.gate_min_roi)}）`,
        calc,
        coefs: `ROI系数→${gateOk ? fl(c1) : 0}；绩效${perf.grade}→${fl(perf.coef)}`,
        deduct: 0,
        cap,
        poolOut: 0,
        poolIn: 0,
        final,
        ...payout(ctx, s, final),
        note: final === val ? '' : `触发封顶 ${fl(cap!)}`,
        trace: [`事业部贡献利润=${bus.map((u) => `${u}:${fix(ctx.shared.buContrib[u])}`).join('，')}；部门固定费用=${p.dept_fixed_cost_alloc}；部门贡献利润=${fix(contrib)}`],
      });
    }
    ctx.shared.deptContrib = (ctx.shared.deptContrib ?? 0) + total;
  },

  // ───────── DEMO-ADS-01 广告效率提成 ─────────
  ads_efficiency(ctx, s, members) {
    const p = s.params;
    const inputs = p.inputs ?? {};
    const role = p.role ?? '广告投放';
    for (const e of members) {
      const base = person(ctx, e, ctx.period).attrGross[role] ?? 0;
      // 所属事业部：当期以该角色归属毛利最多的事业部
      const byBu = new Map<string, number>();
      for (const r of ctx.rows) {
        const sh = ctx.sharesOn(r.parentAsin, r.dateFrom).get(e.id)?.get(role);
        const bu = ctx.parents.find((x) => x.asin === r.parentAsin)?.buUnit;
        if (sh && bu) byBu.set(bu, (byBu.get(bu) ?? 0) + Math.abs(r.gross * sh));
      }
      const bu = [...byBu.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      const m = metricFor(ctx, inputs.type ?? '广告门槛指标', e);
      const acos = m?.[inputs.acos ?? '长尾词ACOS'];
      const preMargin = m?.[inputs.pre_margin ?? '广告前毛利率'];
      const viol = m?.[inputs.violations ?? '熔断后强行执行次数'] ?? 0;
      const okAcos = acos != null && preMargin != null && acos <= preMargin;
      const gateOk = okAcos && viol === 0;
      const gate = m ? `长尾词ACOS ${pct(acos ?? 0, 0)} ≤ 广告前毛利率 ${pct(preMargin ?? 0, 0)}${mark(okAcos)}；违规 ${viol} 次` : '缺少广告门槛指标✗';
      let ct = 1;
      let tacosTxt = '无所属事业部';
      if (bu) {
        const asins = asinsOf(ctx, (b) => b === bu);
        const sales = sumPm(ctx, asins, [ctx.period], 'sales');
        const tacos = sales ? Math.abs(sumPm(ctx, asins, [ctx.period], 'ad')) / sales : 0;
        const band = p.tacos_target?.[bu] as [number, number] | undefined;
        if (!band) ctx.warnings.push(`${s.code} 未配置 ${bu} 的 TACOS 目标区间，系数按 ${p.tacos_coef_within}`);
        const hi = band?.[1] ?? Infinity;
        ct = tacos <= hi ? p.tacos_coef_within : tacos - hi <= (p.over_band_pp ?? 0.02) ? p.tacos_coef_over_le_2pp : p.tacos_coef_over_gt_2pp;
        tacosTxt = band ? `TACOS ${pct(tacos)}（目标 ${pct(band[0], 0)}–${pct(band[1], 0)}）` : `TACOS ${pct(tacos)}`;
      }
      const perf = perfOf(ctx, e);
      const calc = gateOk ? Math.max(0, base) * p.rate : 0;
      const val = calc * ct * perf.coef;
      const final = Math.min(val, p.cap);
      push(ctx, s, e, {
        base,
        gate,
        calc,
        coefs: `${tacosTxt}→${fl(ct)}；绩效${perf.grade}→${fl(perf.coef)}`,
        deduct: 0,
        cap: p.cap,
        poolOut: 0,
        poolIn: 0,
        final,
        ...payout(ctx, s, final),
        note: final < val ? `触发封顶 ${p.cap}` : '',
        trace: [`${role}归属毛利=${fix(base)}；所属事业部=${bu ?? '无'}`],
      });
    }
  },

  // ───────── DEMO-DEV-01 新品分成 ─────────
  dev_share(ctx, s, members) {
    const p = s.params;
    const inputs = p.inputs ?? {};
    const role = p.role ?? '开发人';
    for (const e of members) {
      let comp1 = 0;
      let comp1Base = 0;
      const gateParts: string[] = [];
      const trace: string[] = [];
      const applyRoles: string[] | null = Array.isArray(p.apply_roles) && p.apply_roles.length ? p.apply_roles : null;
      for (const par of ctx.parents) {
        if (applyRoles && !applyRoles.includes(par.role ?? '')) {
          if (ctx.rows.some((r) => r.parentAsin === par.asin && ctx.sharesOn(r.parentAsin, r.dateFrom).get(e.id)?.get(role) != null))
            trace.push(`${par.asin} ${par.name}：组合角色「${par.role ?? '未设定'}」不在适用范围（${applyRoles.join('、')}），不计新品分成`);
          continue;
        }
        // 与 11 号归属明细一致：逐行舍入到分后求和
        let g = 0;
        let hit = false;
        for (const r of ctx.rows) {
          if (r.parentAsin !== par.asin) continue;
          const sh = ctx.sharesOn(r.parentAsin, r.dateFrom).get(e.id)?.get(role);
          if (sh == null) continue;
          hit = true;
          g += r2(r.gross * sh);
        }
        if (!hit) continue;
        const a = ctx.pm.get(`${par.asin}|${ctx.period}`);
        const m = a && a.sales ? a.gross / a.sales : 0;
        const ok = m >= p.gate_min_margin;
        gateParts.push(`${par.asin} 毛利率${pct(m)}${mark(ok)}`);
        comp1Base += g;
        if (ok && g > 0) comp1 += g * p.rate;
        trace.push(`${par.asin} ${par.name}：开发人归属毛利=${fix(g)}`);
      }
      const evType = inputs.event_type ?? '开发事件';
      let evAmt = 0;
      const evParts: string[] = [];
      for (const ev of ctx.events.filter((x) => x.type === evType && ctx.byRef.get(x.empRef)?.id === e.id)) {
        const unit = p.events?.[ev.key];
        if (unit == null) {
          ctx.warnings.push(`${s.code} 未配置事件「${ev.key}」的奖励金额，已忽略`);
          continue;
        }
        evAmt += unit * (ev.value ?? 1);
        evParts.push(`${ev.key}×${ev.value ?? 1}`);
      }
      const perf = perfOf(ctx, e);
      const comp1Final = comp1 * perf.coef;
      const total = Math.min(comp1Final + evAmt, p.cap);
      const cur = comp1Final * p.payout_current_share_component + evAmt;
      push(ctx, s, e, {
        base: comp1Base,
        gate: gateParts.join('；'),
        calc: comp1,
        coefs: `绩效${perf.grade}→${fl(perf.coef)}；事件奖励 ${evAmt}`,
        deduct: 0,
        cap: p.cap,
        poolOut: 0,
        poolIn: 0,
        final: total,
        current: Math.min(cur, total),
        deferred: Math.max(0, total - cur),
        releaseAt: releaseText(p.release, ctx.period, p.release_note),
        note: comp1Final + evAmt > p.cap ? `触发封顶 ${p.cap}` : '',
        trace: [...trace, `事件=${evParts.join('，') || '无'}`],
      });
    }
  },

  // ───────── DEMO-SCM-01 计划绩效奖 ─────────
  plan_matrix(ctx, s, members) {
    const p = s.params;
    const inputs = p.inputs ?? {};
    for (const e of members) {
      const m = metricFor(ctx, inputs.type ?? '计划指标', e);
      const perf = perfOf(ctx, e);
      if (!m) {
        push(ctx, s, e, { base: p.base, gate: '缺少计划指标✗', calc: 0, coefs: '', deduct: 0, cap: null, poolOut: 0, poolIn: 0, final: 0, ...payout(ctx, s, 0), note: '缺少计划指标输入', trace: [] });
        continue;
      }
      const turnover = m[inputs.turnover ?? '年化库存周转次数'] ?? 0;
      const stockout = m[inputs.stockout ?? '断货率'] ?? 0;
      const acc = m[inputs.accuracy ?? '预测准确率'] ?? 0;
      const rows = p.turnover_rows as [number, number | null][];
      const cols = p.stockout_cols as [number | null, number | null][];
      const ri = rows.findIndex(([lo, hi]) => turnover >= lo && (hi == null || turnover < hi));
      const ci = cols.findIndex(([lo, hi]) => (lo == null || stockout > lo) && (hi == null || stockout <= hi));
      const mval = ri < 0 || ci < 0 ? 0 : p.matrix[ri][ci];
      const ca = tierLookup(p.acc_coef, acc);
      const final = p.base * mval * ca * perf.coef;
      push(ctx, s, e, {
        base: p.base,
        gate: `周转 ${turnover} 次 × 断货率 ${pct(stockout)} → 矩阵 ${mval}`,
        calc: p.base * mval,
        coefs: `预测准确率 ${pct(acc, 0)}→${fl(ca)}；绩效${perf.grade}→${fl(perf.coef)}`,
        deduct: 0,
        cap: null,
        poolOut: 0,
        poolIn: 0,
        final,
        ...payout(ctx, s, final),
        note: '',
        trace: [`矩阵行=${ri}；列=${ci}`],
      });
    }
  },

  // ───────── DEMO-PUR-01 采购降本奖 ─────────
  saving_bonus(ctx, s, members) {
    const p = s.params;
    const inputs = p.inputs ?? {};
    for (const e of members) {
      const m = metricFor(ctx, inputs.type ?? '采购指标', e);
      const saving = m?.[inputs.saving ?? '降本额'] ?? 0;
      const onTime = m?.[inputs.on_time ?? '准时交付率'] ?? 0;
      const passR = m?.[inputs.pass_rate ?? '质检合格率'] ?? 0;
      const okT = onTime >= p.gate_on_time;
      const okP = passR >= p.gate_pass_rate;
      const calc = okT && okP ? saving * p.rate : 0;
      const perf = perfOf(ctx, e);
      const final = Math.min(calc * perf.coef, p.cap);
      push(ctx, s, e, {
        base: saving,
        gate: m ? `准时交付率 ${pct(onTime, 0)}${mark(okT)}；质检合格率 ${pct(passR)}${mark(okP)}` : '缺少采购指标✗',
        calc,
        coefs: `绩效${perf.grade}→${fl(perf.coef)}`,
        deduct: 0,
        cap: p.cap,
        poolOut: 0,
        poolIn: 0,
        final,
        ...payout(ctx, s, final),
        note: calc * perf.coef > p.cap ? `触发封顶 ${p.cap}` : '',
        trace: [],
      });
    }
  },

  // ───────── DEMO-BONUS-01 支持岗奖金池 ─────────
  support_pool(ctx, s, members) {
    const p = s.params;
    if (ctx.shared.deptContrib == null) throw new Error(`${s.code} 依赖部门利润提成方案（dept_profit）先算出部门贡献利润`);
    const companyContrib = ctx.shared.deptContrib - p.company_other_fixed_cost;
    const carried = Number(ctx.carryIn[s.code]?.pool ?? 0);
    const pool = Math.max(0, companyContrib) * p.pool_rate + carried;
    const weights = new Map<string, number>();
    for (const e of members) {
      const b = p.grade_base?.[e.grade];
      if (b == null) ctx.warnings.push(`${s.code} 未配置职级 ${e.grade} 的基数，${e.empNo} ${e.name} 权重为 0`);
      weights.set(e.id, (b ?? 0) * perfOf(ctx, e).coef);
    }
    const wsum = [...weights.values()].reduce((t, w) => t + w, 0);
    let paid = 0;
    for (const e of members) {
      const baseAmt = p.grade_base?.[e.grade] ?? 0;
      const raw = wsum ? (pool * weights.get(e.id)!) / wsum : 0;
      const cap = baseAmt * p.cap_multiple_of_base;
      const amt = Math.min(raw, cap);
      paid += amt;
      const perf = perfOf(ctx, e);
      push(ctx, s, e, {
        base: baseAmt,
        gate: `公司贡献利润 ${fix(r2(companyContrib))}`,
        calc: raw,
        coefs: `职级基数 ${baseAmt} × 绩效${perf.grade}→${fl(perf.coef)}；奖金池 ${fix(r2(pool))}`,
        deduct: 0,
        cap,
        poolOut: 0,
        poolIn: 0,
        final: amt,
        ...payout(ctx, s, amt),
        note: raw > cap ? `触发封顶 ${cap}` : '',
        trace: [`部门贡献利润=${fix(ctx.shared.deptContrib)}；公司其他固定费用=${p.company_other_fixed_cost}；上期结转=${fix(carried)}`],
      });
    }
    ctx.carryOut[s.code] = { pool: pool - paid };
  },
};
