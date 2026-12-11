/**
 * D6 月销预测的计算核心（纯函数，可测）。迁移自 月销预测台 F1–F6：
 * 三腿互证——腿 A 时序（季节分解 × 对数趋势）、腿 B 漏斗（有机会话外推 + 计划花费 ÷ CPC）× 收缩 CVR、
 * 腿 C 自下而上（市场购买量 × 份额 × 校准系数 k）；滚动一步回测按 WAPE 倒数加权合成，
 * 回测残差的经验分位数给出 P10 / P90，σ 驱动报童模型备货。
 */
export const FORECAST_SETTINGS = 'forecast_settings';

export interface ForecastSettings {
  /** 预测期数（月） */
  horizon: number;
  /** 至少多少个完整月才运行（回测需要） */
  min_months: number;
  /** 回测起点数（最近 N 个月，一步向前） */
  backtest_origins: number;
  /** 补货提前期（月）：缺省与按品类覆盖 */
  lead_months: { default: number; by_category: Record<string, number> };
  /** 超储成本：落地成本 × 月持有费率 × 提前期 */
  holding_rate_month: number;
  /** 缺货隐性成本（排名资产折损）= 售价 × 比例；旺季月份乘以系数 */
  rank_damage_ratio: number;
  peak_months: number[];
  peak_multiplier: number;
  /** 合成预测 WAPE 超过此值时在结果上告警 */
  wape_alert: number;
}

export const DEFAULT_FORECAST_SETTINGS: ForecastSettings = {
  horizon: 3,
  min_months: 8,
  backtest_origins: 8,
  lead_months: { default: 2.5, by_category: { 玩具: 3, 灯具: 2.5 } },
  holding_rate_month: 0.025,
  rank_damage_ratio: 0.08,
  peak_months: [10, 11, 12],
  peak_multiplier: 1.5,
  wape_alert: 0.3,
};

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function validateForecastSettings(raw: unknown): string[] {
  const p = (raw ?? {}) as Partial<ForecastSettings>;
  const e: string[] = [];
  if (!Number.isInteger(p.horizon) || p.horizon! < 1 || p.horizon! > 6) e.push('horizon 应为 1–6 的整数（超过半年的月度预测没有决策价值）');
  if (!Number.isInteger(p.min_months) || p.min_months! < 8) e.push('min_months 不应少于 8（回测至少需要 8 个完整月）');
  if (!Number.isInteger(p.backtest_origins) || p.backtest_origins! < 3 || p.backtest_origins! > 12) e.push('backtest_origins 应为 3–12 的整数');
  const l = p.lead_months;
  if (!l || !isNum(l.default) || l.default < 0.2 || l.default > 6) e.push('lead_months.default 应在 0.2–6 个月');
  else for (const [c, v] of Object.entries(l.by_category ?? {})) if (!isNum(v) || v < 0.2 || v > 6) e.push(`lead_months.by_category.${c} 应在 0.2–6 个月`);
  if (!isNum(p.holding_rate_month) || p.holding_rate_month <= 0 || p.holding_rate_month > 0.2) e.push('holding_rate_month 应在 (0, 0.2]');
  if (!isNum(p.rank_damage_ratio) || p.rank_damage_ratio < 0 || p.rank_damage_ratio > 0.5) e.push('rank_damage_ratio 应在 [0, 0.5]');
  if (!Array.isArray(p.peak_months) || p.peak_months.some((m) => !Number.isInteger(m) || m < 1 || m > 12)) e.push('peak_months 应为 1–12 的月份');
  if (!isNum(p.peak_multiplier) || p.peak_multiplier < 1 || p.peak_multiplier > 4) e.push('peak_multiplier 应在 [1, 4]');
  if (!isNum(p.wape_alert) || p.wape_alert <= 0 || p.wape_alert > 1) e.push('wape_alert 应在 (0, 1]');
  return e;
}

// ───────── 通用 ─────────
export const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const wmean = (vals: number[], ws: number[]) => {
  let n = 0;
  let d = 0;
  for (let i = 0; i < vals.length; i++) {
    n += vals[i] * ws[i];
    d += ws[i];
  }
  return d ? n / d : 0;
};
export const ymAdd = (ym: string, k: number) => {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + k;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};
const ymIdx = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return y * 12 + m - 1;
};
const monthNum = (ym: string) => Number(ym.split('-')[1]);
export const daysInMonth = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/** Acklam 逆正态 CDF */
export function probit(p: number) {
  if (p <= 0) return -8;
  if (p >= 1) return 8;
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - pl) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

function olsLogTrend(vals: number[]) {
  const y = vals.map((v) => Math.log(Math.max(1e-9, v)));
  const n = y.length;
  const xm = (n - 1) / 2;
  const y0 = avg(y);
  let nu = 0;
  let de = 0;
  for (let i = 0; i < n; i++) {
    nu += (i - xm) * (y[i] - y0);
    de += (i - xm) ** 2;
  }
  const b = Math.max(-0.15, Math.min(0.15, de ? nu / de : 0));
  return { a: y0 - b * xm, b };
}

export function seasonalIndices(x: number[], mons: number[]) {
  const n = x.length;
  const ma: (number | null)[] = [];
  for (let t = 0; t < n; t++) {
    if (t < 6 || t > n - 7) {
      ma.push(null);
      continue;
    }
    let s = 0.5 * x[t - 6] + 0.5 * x[t + 6];
    for (let j = -5; j <= 5; j++) s += x[t + j];
    ma.push(s / 12);
  }
  const acc = Array.from({ length: 12 }, () => [] as number[]);
  for (let t = 0; t < n; t++) if (ma[t] && ma[t]! > 0 && x[t] > 0) acc[mons[t] - 1].push(x[t] / ma[t]!);
  const idx = acc.map((a) => (a.length ? avg(a) : 1));
  const mean = avg(idx);
  return idx.map((v) => v / (mean || 1));
}

const contiguous = (pts: { ym: string }[]) => pts.every((p, i) => i === 0 || ymIdx(p.ym) - ymIdx(pts[i - 1].ym) === 1);

/** 近 k 月同比均值（夹在 0.5–2.2）；没有任何可比月份时返回 null，调用方退回其他口径。 */
function yoyGrowth(map: Map<string, number>, lastYm: string, k: number): number | null {
  const gs: number[] = [];
  for (let j = 0; j < k; j++) {
    const m = ymAdd(lastYm, -j);
    const p = ymAdd(m, -12);
    if (map.has(m) && map.has(p) && map.get(p)! > 0) gs.push(map.get(m)! / map.get(p)!);
  }
  return gs.length ? Math.max(0.5, Math.min(2.2, avg(gs))) : null;
}

export interface SeasonalOut {
  val: number;
  method: string;
  warn?: boolean;
}

/** 共用季节外推：≥ 24 个连续月乘法分解 × 对数趋势；13–23 月季节朴素 × 近 3 月同比；更少只走趋势（可乘外部季节指数）。 */
export function genericSeasonal(pts: { ym: string; v: number }[], hYm: string, extIdx?: number[] | null): SeasonalOut | null {
  const n = pts.length;
  if (n < 3) return null;
  const last = pts[n - 1].ym;
  const H = ymIdx(hYm) - ymIdx(last);
  if (H < 1) return null;
  const map = new Map(pts.map((p) => [p.ym, p.v]));
  if (n >= 24 && contiguous(pts)) {
    const x = pts.map((p) => p.v);
    const mons = pts.map((p) => monthNum(p.ym));
    const idx = seasonalIndices(x, mons);
    const des = x.map((v, i) => v / (idx[mons[i] - 1] || 1));
    const k = Math.min(9, n);
    const tr = olsLogTrend(des.slice(n - k));
    return { val: Math.exp(tr.a + tr.b * (k - 1 + H)) * (idx[monthNum(hYm) - 1] || 1), method: '乘法季节分解 × 对数趋势' };
  }
  if (n >= 13) {
    const base = map.get(ymAdd(hYm, -12));
    const g = yoyGrowth(map, last, 3);
    if (base != null && base > 0 && g != null) return { val: base * g, method: `季节朴素 × 近 3 月同比（${((g - 1) * 100).toFixed(1)}%）` };
  }
  const k = Math.min(6, n);
  const tr = olsLogTrend(pts.slice(n - k).map((p) => p.v));
  let f = Math.exp(tr.a + tr.b * (k - 1 + H));
  if (extIdx && extIdx.length === 12) {
    f *= (extIdx[monthNum(hYm) - 1] || 1) / (extIdx[monthNum(last) - 1] || 1);
    return { val: f, method: '对数趋势 × 外部季节指数' };
  }
  return { val: f, method: '对数趋势（历史 < 13 个月，无季节）', warn: true };
}

export function wape(pairs: { pred: number; act: number }[]) {
  let e = 0;
  let a = 0;
  for (const p of pairs) {
    e += Math.abs(p.pred - p.act);
    a += p.act;
  }
  return a > 0 ? e / a : null;
}
export function quantile(arr: number[], q: number) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  return s[lo] + (s[Math.min(s.length - 1, lo + 1)] - s[lo]) * (i - lo);
}

// ───────── F1 月度装配 ─────────
export interface MonthInput {
  ym: string;
  units: number;
  sessions: number;
  oosDays: number;
  promoInc: number;
  spend: number | null;
  adClicks: number | null;
  mktP: number | null;
  myP: number | null;
}
export interface ModelMonth extends MonthInput {
  refill: number;
  unitsModel: number;
  cpc: number | null;
  share: number | null;
  k: number | null;
}

/** 基线需求 = 实际件数 + 断货回填 − 促销增量；回填按非断货日的日均件数 × 断货天数（月度输入的近似）。 */
export function assemble(rows: MonthInput[]): ModelMonth[] {
  return [...rows]
    .sort((a, b) => (a.ym < b.ym ? -1 : 1))
    .map((r) => {
      const days = daysInMonth(r.ym);
      const oos = Math.min(Math.max(0, r.oosDays), days - 1);
      const refill = oos > 0 ? (r.units / (days - oos)) * oos : 0;
      const unitsModel = Math.max(0, r.units + refill - r.promoInc);
      return {
        ...r,
        refill,
        unitsModel,
        cpc: r.spend != null && r.adClicks && r.adClicks > 0 ? r.spend / r.adClicks : null,
        share: r.mktP && r.myP != null ? r.myP / r.mktP : null,
        k: r.myP && r.myP > 0 ? unitsModel / r.myP : null,
      };
    });
}

// ───────── 三条腿（只吃截点前数据）─────────
export function legA(M: ModelMonth[], hYm: string, extIdx?: number[] | null) {
  const pts = M.filter((m) => m.unitsModel > 0).map((m) => ({ ym: m.ym, v: m.unitsModel }));
  return pts.length < 6 ? null : genericSeasonal(pts, hYm, extIdx);
}
export function benchmark(M: ModelMonth[], hYm: string) {
  const pts = M.filter((m) => m.unitsModel > 0).map((m) => ({ ym: m.ym, v: m.unitsModel }));
  if (pts.length < 13) return null;
  const map = new Map(pts.map((p) => [p.ym, p.v]));
  const base = map.get(ymAdd(hYm, -12));
  const g = yoyGrowth(map, pts[pts.length - 1].ym, 3);
  return base == null || base <= 0 || g == null ? null : { val: base * g, method: '季节朴素基准' };
}
export function legB(M: ModelMonth[], hYm: string, spendPlan: number | null, extIdx?: number[] | null) {
  const W = M.filter((m) => m.sessions > 0 && m.unitsModel > 0);
  if (W.length < 4) return null;
  const c3 = W.slice(-3).map((m) => m.unitsModel / m.sessions);
  let cvr = wmean(c3, [0.2, 0.3, 0.5].slice(-c3.length));
  const cmap = new Map(W.map((m) => [m.ym, m.unitsModel / m.sessions]));
  const cPrev = cmap.get(ymAdd(hYm, -12));
  if (W.length >= 13 && cPrev) {
    const cAvg = avg([...cmap.values()].slice(-12));
    if (cAvg > 0) cvr *= Math.max(0.7, Math.min(1.4, cPrev / cAvg));
  }
  const clickMs = W.filter((m) => m.adClicks != null && m.adClicks > 0 && m.spend != null);
  if (clickMs.length >= 4 && spendPlan != null) {
    const org = clickMs.map((m) => ({ ym: m.ym, v: Math.max(m.sessions * 0.2, m.sessions - m.adClicks!) }));
    const of = genericSeasonal(org, hYm, extIdx);
    if (!of) return null;
    const cpc = Math.max(0.05, avg(clickMs.slice(-3).map((m) => m.spend! / m.adClicks!)));
    return { val: (of.val + spendPlan / cpc) * cvr, cvr, cpc, organic: of.val, lever: true };
  }
  const sf = genericSeasonal(W.map((m) => ({ ym: m.ym, v: m.sessions })), hYm, extIdx);
  return sf ? { val: sf.val * cvr, cvr, cpc: null, organic: null, lever: false } : null;
}
export function legC(M: ModelMonth[], hYm: string, ppAdj = 0) {
  const Q = M.filter((m) => (m.mktP ?? 0) > 0 && (m.myP ?? 0) > 0 && (m.k ?? 0) > 0);
  if (Q.length < 4) return null;
  const mmap = new Map(Q.map((m) => [m.ym, m.mktP!]));
  const last = Q[Q.length - 1].ym;
  let mkt: number;
  const base = mmap.get(ymAdd(hYm, -12));
  const g = yoyGrowth(mmap, last, 3);
  if (base != null && base > 0 && g != null) mkt = base * g;
  else {
    const l3 = Q.slice(-3).map((m) => m.mktP!);
    const p3 = Q.slice(-6, -3).map((m) => m.mktP!);
    const mom = p3.length ? Math.max(-0.3, Math.min(0.3, avg(l3) / Math.max(1e-9, avg(p3)) - 1)) : 0;
    mkt = avg(l3) * (1 + mom);
  }
  const s3 = Q.slice(-3).map((m) => m.share!);
  const share = Math.max(0.0005, Math.min(0.9, wmean(s3, [0.2, 0.3, 0.5].slice(-s3.length)) + ppAdj / 100));
  const k = Math.max(0.8, Math.min(4, avg(Q.slice(-3).map((m) => m.k!))));
  return { val: mkt * share * k, mkt, share, k };
}

// ───────── F5 回测与合成 ─────────
export type Leg = 'A' | 'B' | 'C';
export interface Backtest {
  origins: { ym: string; act: number; preds: Partial<Record<Leg | 'BM', number>>; comp: number | null }[];
  wapes: Record<Leg | 'BM', number | null>;
  counts: Record<Leg | 'BM', number>;
  weights: Partial<Record<Leg, number>> | null;
  sigma: number | null;
  quants: { lo: number; hi: number } | null;
  bias: number | null;
  /** 三条腿最优 WAPE 没有打败季节朴素基准：FVA 纪律下改用基准报数，σ 与分位数也取基准的回测残差 */
  fva: boolean;
  /** 报数模型：composite 三腿合成 · benchmark 季节朴素基准 */
  model: 'composite' | 'benchmark';
}

/**
 * 回测残差：偏差 = 预测 ÷ 实际 − 1（正 = 偏乐观）；误差带用 实际 ÷ 预测 − 1 的经验分位数（≥ 6 点）或正态近似，
 * 这样 P10 / P90 = 预测 × (1 + 分位数) 方向正确（原控制台用预测 ÷ 实际的分位数，偏乐观时区间会落到预测之上）。
 */
function errStats(pairs: { pred: number; act: number }[]) {
  const ok = pairs.filter((p) => p.act > 0 && p.pred > 0);
  if (ok.length < 3) return { sigma: null, quants: null, bias: null };
  const bias = avg(ok.map((p) => p.pred / p.act - 1));
  const r = ok.map((p) => p.act / p.pred - 1);
  const m = avg(r);
  const sigma = Math.sqrt(r.map((e) => (e - m) ** 2).reduce((a, b) => a + b, 0) / (r.length - 1));
  const quants = r.length >= 6 ? { lo: quantile(r, 0.1), hi: quantile(r, 0.9) } : { lo: m - 1.2816 * sigma, hi: m + 1.2816 * sigma };
  return { sigma, quants, bias };
}

export function backtest(M: ModelMonth[], nOrigins: number, extIdx?: number[] | null): Backtest | null {
  if (M.length < 8) return null;
  const cand: number[] = [];
  for (let i = 6; i < M.length; i++) if (M[i].unitsModel > 0) cand.push(i);
  const res: Record<Leg | 'BM', { pred: number; act: number }[]> = { A: [], B: [], C: [], BM: [] };
  const origins: Backtest['origins'] = [];
  for (const i of cand.slice(-nOrigins)) {
    const hist = M.slice(0, i);
    const t = M[i];
    const row: Backtest['origins'][number] = { ym: t.ym, act: t.unitsModel, preds: {}, comp: null };
    const a = legA(hist, t.ym, extIdx);
    if (a) res.A.push({ act: t.unitsModel, pred: (row.preds.A = a.val) });
    const bm = benchmark(hist, t.ym);
    if (bm) res.BM.push({ act: t.unitsModel, pred: (row.preds.BM = bm.val) });
    const b = legB(hist, t.ym, t.spend, extIdx);
    if (b) res.B.push({ act: t.unitsModel, pred: (row.preds.B = b.val) });
    const c = legC(hist, t.ym, 0);
    if (c) res.C.push({ act: t.unitsModel, pred: (row.preds.C = c.val) });
    origins.push(row);
  }
  const w = (k: Leg | 'BM') => (res[k].length >= 3 ? wape(res[k]) : null);
  const wapes = { A: w('A'), B: w('B'), C: w('C'), BM: w('BM') };
  // 回测完美（WAPE = 0）的腿不能剔除，按 0.1% 下限取倒数权重
  const active = (['A', 'B', 'C'] as Leg[]).filter((k) => wapes[k] != null);
  const inv = (k: Leg) => 1 / Math.max(wapes[k]!, 0.001);
  const wsum = active.reduce((s, k) => s + inv(k), 0);
  const weights: Partial<Record<Leg, number>> = {};
  for (const k of active) weights[k] = inv(k) / wsum;
  const errs: { pred: number; act: number }[] = [];
  const errsBM: { pred: number; act: number }[] = [];
  for (const r of origins) {
    if (r.preds.BM != null) errsBM.push({ pred: r.preds.BM, act: r.act });
    const av = active.filter((k) => r.preds[k] != null);
    if (!av.length) continue;
    const ws = av.reduce((s, k) => s + weights[k]!, 0);
    r.comp = av.reduce((s, k) => s + r.preds[k]! * weights[k]!, 0) / ws;
    errs.push({ pred: r.comp, act: r.act });
  }
  const best = Math.min(...active.map((k) => wapes[k]!));
  const fva = wapes.BM != null && active.length > 0 && best > wapes.BM && errsBM.length >= 3;
  return {
    origins,
    wapes,
    counts: { A: res.A.length, B: res.B.length, C: res.C.length, BM: res.BM.length },
    weights: active.length ? weights : null,
    ...errStats(fva ? errsBM : errs),
    fva,
    model: fva ? 'benchmark' : 'composite',
  };
}

export interface PlanMonth {
  ym: string;
  spend: number | null;
  promo: number;
}
export interface ForecastMonth extends PlanMonth {
  parts: Partial<Record<Leg, number>>;
  base: number | null;
  p50: number | null;
  p10: number | null;
  p90: number | null;
}

/** 未来各月合成：按权重加权可用的腿（FVA 警报时改用季节朴素基准），促销增量在合成后显式加回；分位数来自回测残差。 */
export function forecastMonths(M: ModelMonth[], plan: PlanMonth[], bt: Backtest, sharePp = 0, extIdx?: number[] | null): ForecastMonth[] {
  const W = bt.weights ?? {};
  const ks = Object.keys(W) as Leg[];
  return plan.map((p) => {
    const parts: Partial<Record<Leg, number>> = {};
    const a = legA(M, p.ym, extIdx);
    if (a && W.A != null) parts.A = a.val;
    const b = legB(M, p.ym, p.spend, extIdx);
    if (b && W.B != null) parts.B = b.val;
    const c = legC(M, p.ym, sharePp);
    if (c && W.C != null) parts.C = c.val;
    const av = ks.filter((k) => parts[k] != null);
    const bm = bt.model === 'benchmark' ? benchmark(M, p.ym) : null;
    if (!av.length && !bm) return { ...p, parts, base: null, p50: null, p10: null, p90: null };
    const ws = av.reduce((s, k) => s + W[k]!, 0);
    const base = bm ? bm.val : av.reduce((s, k) => s + parts[k]! * W[k]!, 0) / ws;
    return {
      ...p,
      parts,
      base,
      p50: base + p.promo,
      p10: bt.quants ? Math.max(0, base * (1 + bt.quants.lo) + p.promo) : null,
      p90: bt.quants ? base * (1 + bt.quants.hi) + p.promo : null,
    };
  });
}

// ───────── F6 报童备货 ─────────
export interface Newsvendor {
  cu: number;
  co: number;
  serviceLevel: number;
  z: number;
  leadMonths: number;
  demandL: number;
  safetyStock: number;
  rop: number;
  available: number;
  order: number;
}

/**
 * 最优服务水平 = Cu ÷ (Cu + Co)；补货周期需求逐月累加（不足则重复末月），
 * 安全库存 = z × σ(月相对误差) × 月均 × √L；建议下单量 = 再订货点 − (可售 + 在途)。
 */
export function newsvendor(fc: { p50: number | null }[], sigma: number, L: number, cu: number, co: number, available: number): Newsvendor | null {
  const vals = fc.map((f) => f.p50).filter((v): v is number => v != null);
  if (!vals.length || cu <= 0 || co <= 0) return null;
  const nFull = Math.floor(L);
  const frac = L - nFull;
  let dL = 0;
  for (let i = 0; i < nFull; i++) dL += vals[Math.min(i, vals.length - 1)];
  if (frac > 0) dL += vals[Math.min(nFull, vals.length - 1)] * frac;
  const sl = cu / (cu + co);
  const z = probit(sl);
  const ss = Math.max(0, z * sigma * (dL / L) * Math.sqrt(L));
  const rop = dL + ss;
  return { cu, co, serviceLevel: sl, z, leadMonths: L, demandL: dL, safetyStock: ss, rop, available, order: Math.max(0, rop - available) };
}
