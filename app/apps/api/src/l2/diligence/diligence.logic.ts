/**
 * D1 市场尽调记分卡（纯函数，可测）。迁移自 市场尽调记分卡台 S1–S6：
 * 五问（需求 · 结构 · 经济 · 差异化 · 时机）各打 0–100 分，加权合成，带否决线出判决（进入 / 有条件进入 / 推迟 / 放弃）。
 * 所有分档阈值、权重与否决线来自配置 diligence_scorecard（经验参数，登记在假设参数表 HYP-DD-*），原工具的数值为内置缺省。
 * 金额按尽调币种（站点币种，缺省 USD）录入；生成发射项目时再按结算对账参数的汇率折成人民币。
 */
export const DILIGENCE_SCORECARD = 'diligence_scorecard';

/** 分档：[阈值, 分数]，按顺序取第一个满足的档；都不满足取 floor。 */
export type Bands = [number, number][];

export interface ScorecardParams {
  weights: { demand: number; struct: number; econ: number; diff: number; timing: number };
  verdict: {
    /** 总分 ≥ go 且无否决 → 进入 */
    go: number;
    /** 总分 < floor → 放弃；任一维度 < floor 需其余维度均值 ≥ compensate 补偿 */
    floor: number;
    compensate: number;
  };
  demand: {
    /** 360 天搜索量同比 ≥ 阈值 */
    growth_bands: Bands;
    growth_floor: number;
    /** 90 天与 360 天增速差超过 momentum_gap 时加减 momentum_pts */
    momentum_gap: number;
    momentum_pts: number;
    /** 规模比 = 利基月销 ÷ 目标月销 ≥ 阈值 */
    scale_bands: Bands;
    /** 规模比低于此值硬否决 */
    scale_veto: number;
    scale_veto_score: number;
    /** 360 天同比低于此值硬否决（深度收缩市场） */
    shrink_veto: number;
    /** 需求分 = 增长分 × growth_weight + 规模分 × (1 − growth_weight) */
    growth_weight: number;
  };
  struct: {
    /** ABA 前三点击份额均值 ≤ 阈值 */
    cs_bands: Bands;
    cs_floor: number;
    /** 首页评论中位数 < 阈值 */
    rev_bands: Bands;
    rev_floor: number;
    /** 首页广告位均值 > crowded_ads、品牌数均值 < few_brands 各扣 crowd_pts */
    crowded_ads: number;
    few_brands: number;
    crowd_pts: number;
    /** 新品销量份额 ≥ 阈值 */
    new_bands: Bands;
    new_floor: number;
    /** 前三点击份额 > veto_cs 且评论中位数 > veto_rev → 硬否决（流量与信任双重锁死） */
    veto_cs: number;
    veto_rev: number;
  };
  econ: {
    /** CAC ÷ 贡献毛利 ≤ 阈值 */
    cac_bands: Bands;
    cac_floor: number;
    /** 红线：超过且无结构性 CVR 优势 → 硬否决 */
    red_line: number;
    /** 死线：即便有结构性优势也硬否决 */
    death_line: number;
  };
  timing: {
    /** 冗余周数 = 可用周 − 需要周 ≥ 阈值 */
    slack_bands: Bands;
    slack_floor: number;
    /** 冗余低于此值 → 推迟（改档下一季） */
    defer_slack: number;
    gating_weeks: number;
    storage_penalty: { mid: number; high: number };
  };
}

export const DEFAULT_SCORECARD: ScorecardParams = {
  weights: { demand: 0.25, struct: 0.2, econ: 0.3, diff: 0.15, timing: 0.1 },
  verdict: { go: 75, floor: 60, compensate: 75 },
  demand: {
    growth_bands: [[0.15, 90], [0.05, 76], [0, 62], [-0.1, 45]],
    growth_floor: 28,
    momentum_gap: 0.05,
    momentum_pts: 8,
    scale_bands: [[20, 95], [10, 80], [5, 65], [2, 45]],
    scale_veto: 2,
    scale_veto_score: 15,
    shrink_veto: -0.15,
    growth_weight: 0.6,
  },
  struct: {
    cs_bands: [[0.35, 90], [0.5, 75], [0.7, 55]],
    cs_floor: 30,
    rev_bands: [[150, 90], [500, 72], [1500, 52]],
    rev_floor: 30,
    crowded_ads: 8,
    few_brands: 6,
    crowd_pts: 8,
    new_bands: [[0.1, 85], [0.05, 70], [0.03, 55]],
    new_floor: 35,
    veto_cs: 0.75,
    veto_rev: 1500,
  },
  econ: { cac_bands: [[0.4, 95], [0.55, 82], [0.7, 62], [0.85, 40]], cac_floor: 20, red_line: 0.7, death_line: 0.9 },
  timing: { slack_bands: [[6, 90], [2, 72], [0, 55], [-4, 30]], slack_floor: 15, defer_slack: -4, gating_weeks: 3, storage_penalty: { mid: 6, high: 15 } },
};

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function checkBands(e: string[], name: string, b: unknown, dir: 'desc' | 'asc') {
  if (!Array.isArray(b) || !b.length || b.some((x) => !Array.isArray(x) || x.length !== 2 || !isNum(x[0]) || !isNum(x[1]) || x[1] < 0 || x[1] > 100)) {
    e.push(`${name} 应为 [[阈值, 分数], …]，分数 0–100`);
    return;
  }
  for (let i = 1; i < b.length; i++) {
    const ok = dir === 'desc' ? b[i][0] < b[i - 1][0] : b[i][0] > b[i - 1][0];
    if (!ok) e.push(`${name} 的阈值应${dir === 'desc' ? '从高到低' : '从低到高'}排列`);
  }
}

export function validateScorecard(raw: unknown): string[] {
  const p = (raw ?? {}) as Partial<ScorecardParams>;
  const e: string[] = [];
  const w = p.weights;
  if (!w || !(['demand', 'struct', 'econ', 'diff', 'timing'] as const).every((k) => isNum(w[k]) && w[k] >= 0)) e.push('weights 需要 demand / struct / econ / diff / timing 五个非负权重');
  else if (Math.abs(w.demand + w.struct + w.econ + w.diff + w.timing - 1) > 0.001) e.push('五维权重之和应为 1');
  const v = p.verdict;
  if (!v || !isNum(v.go) || !isNum(v.floor) || !isNum(v.compensate) || !(v.floor < v.go && v.go <= 100 && v.floor > 0)) e.push('verdict 需要 0 < floor < go ≤ 100，以及 compensate');
  const d = p.demand;
  if (!d) e.push('缺少 demand');
  else {
    checkBands(e, 'demand.growth_bands', d.growth_bands, 'desc');
    checkBands(e, 'demand.scale_bands', d.scale_bands, 'desc');
    for (const k of ['growth_floor', 'momentum_gap', 'momentum_pts', 'scale_veto', 'scale_veto_score'] as const) if (!isNum(d[k]) || d[k] < 0) e.push(`demand.${k} 应为非负数`);
    if (!isNum(d.shrink_veto) || d.shrink_veto >= 0) e.push('demand.shrink_veto 应为负数（如 −0.15）');
    if (!isNum(d.growth_weight) || d.growth_weight < 0 || d.growth_weight > 1) e.push('demand.growth_weight 应在 [0, 1]');
  }
  const s = p.struct;
  if (!s) e.push('缺少 struct');
  else {
    checkBands(e, 'struct.cs_bands', s.cs_bands, 'asc');
    checkBands(e, 'struct.rev_bands', s.rev_bands, 'asc');
    checkBands(e, 'struct.new_bands', s.new_bands, 'desc');
    for (const k of ['cs_floor', 'rev_floor', 'crowded_ads', 'few_brands', 'crowd_pts', 'new_floor', 'veto_rev'] as const) if (!isNum(s[k]) || s[k] < 0) e.push(`struct.${k} 应为非负数`);
    if (!isNum(s.veto_cs) || s.veto_cs <= 0 || s.veto_cs > 1) e.push('struct.veto_cs 应在 (0, 1]');
  }
  const c = p.econ;
  if (!c) e.push('缺少 econ');
  else {
    checkBands(e, 'econ.cac_bands', c.cac_bands, 'asc');
    if (!isNum(c.cac_floor) || c.cac_floor < 0) e.push('econ.cac_floor 应为非负数');
    if (!isNum(c.red_line) || !isNum(c.death_line) || !(c.red_line > 0 && c.red_line < c.death_line)) e.push('econ 需要 0 < red_line < death_line');
  }
  const t = p.timing;
  if (!t) e.push('缺少 timing');
  else {
    checkBands(e, 'timing.slack_bands', t.slack_bands, 'desc');
    if (!isNum(t.slack_floor) || t.slack_floor < 0) e.push('timing.slack_floor 应为非负数');
    if (!isNum(t.defer_slack)) e.push('timing.defer_slack 应为数字（冗余周数低于此值推迟）');
    if (!isNum(t.gating_weeks) || t.gating_weeks < 0) e.push('timing.gating_weeks 应为非负数');
    if (!t.storage_penalty || !isNum(t.storage_penalty.mid) || !isNum(t.storage_penalty.high)) e.push('timing.storage_penalty 需要 mid / high');
  }
  return e;
}

// ───────── 输入 ─────────
export interface AbaRow {
  term: string;
  sfr: number;
  /** 前三点击份额合计、前三转化份额合计（小数） */
  cs: number;
  vs: number;
  /** 来源：aba 导入数据 / manual 手工 */
  source?: 'aba' | 'manual';
  reportDate?: string | null;
  /** 前三名点击 ASIN（导入数据才有），其中我方 Listing */
  asins?: string[];
  ours?: string[];
}
export interface CensusRow {
  kw: string;
  ads: number;
  brands: number;
  revMed: number;
  revP25: number;
  pLo?: number | null;
  pHi?: number | null;
  /** 视频 / A+ 覆盖率（小数） */
  vid?: number;
  aplus?: number;
}
export interface DiligenceInputs {
  demand: {
    /** 利基 360 天销量（件） */
    sales360: number;
    /** 搜索量同比 360 天 / 90 天（小数） */
    g360: number;
    g90: number;
    priceAvg?: number | null;
    products?: number | null;
    /** 新品销量份额（小数，可空） */
    newShare?: number | null;
    /** 售出徽章对账：前 20 ASIN 月销下限合计 */
    badgeSum?: number | null;
    /** 我的目标月销（件） */
    targetMonthly: number;
  };
  /** 核心词（ABA 按词取数） */
  seedTerms: string[];
  /** 手工粘贴的 ABA 行（导入中心没有数据时） */
  abaManual: AbaRow[];
  census: CensusRow[];
  econ: {
    price: number;
    cogs: number;
    freight: number;
    /** 平台佣金率（小数） */
    commPct: number;
    fba: number;
    other: number;
    cpcLo: number;
    cpcHi: number;
    /** 预期 CVR（小数） */
    cvr: number;
    structAdv: boolean;
  };
  diff: { claim: string; rating: number; arch: boolean; modGap: boolean; visual: boolean };
  timing: { peakMonth: number; launchMonth: number; rampWeeks: number; certWeeks: number; gated: boolean; storageRisk: 'low' | 'mid' | 'high' };
}

export const EMPTY_INPUTS: DiligenceInputs = {
  demand: { sales360: 0, g360: 0, g90: 0, priceAvg: null, products: null, newShare: null, badgeSum: null, targetMonthly: 0 },
  seedTerms: [],
  abaManual: [],
  census: [],
  econ: { price: 0, cogs: 0, freight: 0, commPct: 0.15, fba: 0, other: 0, cpcLo: 0, cpcHi: 0, cvr: 0.1, structAdv: false },
  diff: { claim: '', rating: 3, arch: false, modGap: false, visual: false },
  timing: { peakMonth: 12, launchMonth: 1, rampWeeks: 10, certWeeks: 0, gated: false, storageRisk: 'low' },
};

/** 补齐缺省并夹住范围（前端可能只传部分字段）。 */
export function normalizeInputs(raw: unknown): DiligenceInputs {
  const r = (raw ?? {}) as Partial<DiligenceInputs>;
  const n = (v: unknown, d = 0) => (isNum(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
  const nn = (v: unknown) => (v == null || v === '' ? null : isNum(v) ? v : Number.isFinite(Number(v)) ? Number(v) : null);
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const D = { ...EMPTY_INPUTS.demand, ...(r.demand ?? {}) };
  const E = { ...EMPTY_INPUTS.econ, ...(r.econ ?? {}) };
  const F = { ...EMPTY_INPUTS.diff, ...(r.diff ?? {}) };
  const T = { ...EMPTY_INPUTS.timing, ...(r.timing ?? {}) };
  return {
    demand: {
      sales360: n(D.sales360), g360: n(D.g360), g90: n(D.g90), priceAvg: nn(D.priceAvg), products: nn(D.products),
      newShare: nn(D.newShare), badgeSum: nn(D.badgeSum), targetMonthly: n(D.targetMonthly),
    },
    seedTerms: [...new Set((Array.isArray(r.seedTerms) ? r.seedTerms : []).map((t) => String(t ?? '').trim().toLowerCase()).filter(Boolean))].slice(0, 30),
    abaManual: (Array.isArray(r.abaManual) ? r.abaManual : [])
      .filter((x) => x && String(x.term ?? '').trim())
      .map((x) => ({ term: String(x.term).trim().toLowerCase(), sfr: n(x.sfr), cs: clamp(n(x.cs), 0, 1), vs: clamp(n(x.vs), 0, 1), source: 'manual' as const })),
    census: (Array.isArray(r.census) ? r.census : [])
      .filter((x) => x && String(x.kw ?? '').trim())
      .map((x) => ({ kw: String(x.kw).trim(), ads: n(x.ads), brands: n(x.brands), revMed: n(x.revMed), revP25: n(x.revP25), pLo: nn(x.pLo), pHi: nn(x.pHi), vid: clamp(n(x.vid), 0, 1), aplus: clamp(n(x.aplus), 0, 1) })),
    econ: {
      price: n(E.price), cogs: n(E.cogs), freight: n(E.freight), commPct: clamp(n(E.commPct), 0, 1), fba: n(E.fba), other: n(E.other),
      cpcLo: n(E.cpcLo), cpcHi: n(E.cpcHi), cvr: clamp(n(E.cvr), 0, 1), structAdv: !!E.structAdv,
    },
    diff: { claim: String(F.claim ?? '').trim(), rating: clamp(n(F.rating, 3) || 3, 1, 5), arch: !!F.arch, modGap: !!F.modGap, visual: !!F.visual },
    timing: {
      peakMonth: clamp(Math.round(n(T.peakMonth, 12)) || 12, 1, 12), launchMonth: clamp(Math.round(n(T.launchMonth, 1)) || 1, 1, 12),
      rampWeeks: n(T.rampWeeks, 10) || 10, certWeeks: Math.max(0, n(T.certWeeks)), gated: !!T.gated,
      storageRisk: T.storageRisk === 'high' || T.storageRisk === 'mid' ? T.storageRisk : 'low',
    },
  };
}

// ───────── 评分 ─────────
const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const median = (a: number[]) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const ppf = (v: number) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
/** 越大越好：value ≥ 阈值 */
const bandHi = (v: number, b: Bands, floor: number) => b.find(([t]) => v >= t)?.[1] ?? floor;
/** 越小越好：value ≤ 阈值（评论中位数用 <） */
const bandLo = (v: number, b: Bands, floor: number, strict = false) => b.find(([t]) => (strict ? v < t : v <= t))?.[1] ?? floor;

export interface DimResult {
  score: number;
  veto: boolean;
  notes: string[];
}

export function scoreDemand(d: DiligenceInputs['demand'], P: ScorecardParams['demand']) {
  const notes: string[] = [];
  let veto = false;
  let growth = bandHi(d.g360, P.growth_bands, P.growth_floor);
  const mom = d.g90 - d.g360;
  if (mom > P.momentum_gap) {
    growth = clamp(growth + P.momentum_pts, 0, 100);
    notes.push(`90 天增速高出 360 天 ${ppf(mom)}：需求在加速`);
  } else if (mom < -P.momentum_gap) {
    growth = clamp(growth - P.momentum_pts, 0, 100);
    notes.push(`90 天增速低于 360 天 ${ppf(mom)}：需求在减速，警惕见顶`);
  }
  const nicheMonthly = d.sales360 / 12;
  let cap = 50;
  let ratio: number | null = null;
  if (d.targetMonthly > 0 && nicheMonthly > 0) {
    ratio = nicheMonthly / d.targetMonthly;
    if (ratio < P.scale_veto) {
      cap = P.scale_veto_score;
      veto = true;
      notes.push(`利基月销仅为目标月销的 ${ratio.toFixed(1)} 倍：市场装不下目标（硬否决）`);
    } else {
      cap = bandHi(ratio, P.scale_bands, P.scale_veto_score);
      notes.push(`规模比 = 利基月销 ÷ 目标月销 = ${ratio.toFixed(1)}×，即目标份额 ${((1 / ratio) * 100).toFixed(1)}%`);
    }
  } else notes.push('未填目标月销，规模足够性按中性 50 计');
  if (d.g360 < P.shrink_veto) {
    veto = true;
    notes.push(`搜索量 360 天同比 ${ppf(d.g360)}：深度收缩市场（硬否决）`);
  } else if (d.g360 < 0) notes.push('负增长市场：进入逻辑必须是从竞品抢份额而非吃增量，预算强度按抢份额定价');
  if (d.badgeSum && d.badgeSum > 0 && nicheMonthly > 0) {
    const r2 = d.badgeSum / nicheMonthly;
    if (r2 < 0.3 || r2 > 1.5) notes.push(`口径对账异常：前 20 ASIN 售出徽章合计 = 利基月销的 ${(r2 * 100).toFixed(0)}%，量级不符——先怀疑利基边界划错，再引用任何数字`);
    else notes.push(`口径对账通过：徽章下限合计 ≈ 利基月销的 ${(r2 * 100).toFixed(0)}%`);
  }
  return { score: Math.round(growth * P.growth_weight + cap * (1 - P.growth_weight)), veto, notes, ratio, nicheMonthly };
}

export function scoreStructure(aba: AbaRow[], census: CensusRow[], newShare: number | null | undefined, P: ScorecardParams['struct']) {
  const notes: string[] = [];
  let veto = false;
  let sAba = 55;
  let csAvg: number | null = null;
  const quiet: string[] = [];
  if (aba.length) {
    csAvg = avg(aba.map((r) => r.cs));
    sAba = bandLo(csAvg, P.cs_bands, P.cs_floor);
    const lo = P.cs_bands[0]?.[0] ?? 0.35;
    const hi = P.cs_bands[P.cs_bands.length - 1]?.[0] ?? 0.7;
    notes.push(`核心词前三点击份额均值 ${(csAvg * 100).toFixed(0)}%${csAvg > hi ? '：词级流量寡头锁死' : csAvg <= lo ? '：流量分散，新入者有露出空间' : ''}`);
    quiet.push(...aba.filter((r) => r.vs > r.cs * 1.25 && r.vs > 0.3).map((r) => r.term));
    if (quiet.length) notes.push(`转化份额显著高于点击份额的词：${quiet.slice(0, 3).join('、')}——存在闷声吃肉型对手，逐个研究其详情页`);
    const ours = [...new Set(aba.flatMap((r) => r.ours ?? []))];
    if (ours.length) notes.push(`我方 Listing 已在核心词前三点击中：${ours.join('、')}——同类新品会与自家产品抢流量，立项要说明协同或替代关系`);
  } else notes.push('没有 ABA 数据：流量集中度按中性 55 计（在导入中心导入「ABA 热门搜索词」或手工粘贴）');
  let sRev = 55;
  let revMed: number | null = null;
  let revP25: number | null = null;
  if (census.length) {
    revMed = median(census.map((r) => r.revMed));
    revP25 = median(census.map((r) => r.revP25));
    sRev = bandLo(revMed!, P.rev_bands, P.rev_floor, true);
    notes.push(`首页评论中位数 ${Math.round(revMed!)}（资本壁垒标价），入场评论目标（25 分位）≈ ${Math.round(revP25!)}`);
    const ads = avg(census.map((r) => r.ads));
    if (ads > P.crowded_ads) {
      sRev -= P.crowd_pts;
      notes.push(`首页广告位均值 ${ads.toFixed(1)}：拍卖已拥挤，CPC 报价里含排队费`);
    }
    const brands = avg(census.map((r) => r.brands));
    if (brands < P.few_brands) {
      sRev -= P.crowd_pts;
      notes.push(`首页品牌数均值 ${brands.toFixed(1)}：货架被少数品牌占据`);
    }
    const arms = avg(census.map((r) => ((r.vid ?? 0) + (r.aplus ?? 0)) / 2));
    if (arms > 0.8) notes.push(`视频 / A+ 覆盖 ${(arms * 100).toFixed(0)}%：内容军备竞赛已完成，入场内容成本按满配预算`);
  } else notes.push('没有首页普查：评论壁垒按中性 55 计');
  let sNew = 55;
  if (newShare != null && Number.isFinite(newShare)) {
    sNew = bandHi(newShare, P.new_bands, P.new_floor);
    if (sNew === P.new_floor) notes.push(`新品销量份额 ${(newShare * 100).toFixed(1)}%：近一年新进入者几乎没活下来——"别人试过了"的最诚实数据`);
  }
  if (csAvg != null && csAvg > P.veto_cs && revMed != null && revMed > P.veto_rev) {
    veto = true;
    notes.push(`前三点击份额 > ${(P.veto_cs * 100).toFixed(0)}% 且评论中位数 > ${P.veto_rev}：流量与信任双重锁死（硬否决）`);
  }
  return { score: Math.round(clamp(sAba, 0, 100) * 0.4 + clamp(sRev, 0, 100) * 0.4 + clamp(sNew, 0, 100) * 0.2), veto, notes, revP25, revMed, csAvg, quiet };
}

export function scoreEconomics(e: DiligenceInputs['econ'], P: ScorecardParams['econ']) {
  const notes: string[] = [];
  let veto = false;
  const cm = e.price - e.cogs - e.freight - e.price * e.commPct - e.fba - (e.other || 0);
  const cmPct = e.price > 0 ? cm / e.price : 0;
  const cpc = (e.cpcLo + e.cpcHi) / 2;
  const cac = e.cvr > 0 ? cpc / e.cvr : null;
  const ratio = cm > 0 && cac != null ? cac / cm : null;
  const beCVR = cm > 0 ? cpc / cm : null;
  const beCPC = cm * e.cvr;
  let score: number;
  if (cm <= 0) {
    score = 5;
    veto = true;
    notes.push(`贡献毛利为负（${cm.toFixed(2)}）：价格结构性亏损，广告为零也亏（硬否决）`);
  } else if (ratio == null) {
    score = P.cac_floor;
    veto = true;
    notes.push('预期 CVR 为 0：CAC 无法回收（硬否决）');
  } else {
    score = bandLo(ratio, P.cac_bands, P.cac_floor);
    if (ratio > P.red_line) {
      if (e.structAdv) {
        notes.push(`CAC ÷ 贡献毛利 = ${(ratio * 100).toFixed(0)}%，越过 ${(P.red_line * 100).toFixed(0)}% 红线，靠"结构性 CVR 优势"声明续命——该优势必须在上架 8 周内被 SQP R2 证实，否则按退出预案执行`);
        if (ratio > P.death_line) {
          veto = true;
          notes.push(`即便有结构性优势，${(ratio * 100).toFixed(0)}% 也已越过 ${(P.death_line * 100).toFixed(0)}% 死线（硬否决）`);
        }
      } else {
        veto = true;
        notes.push(`CAC ${cac!.toFixed(2)} 吃掉贡献毛利 ${cm.toFixed(2)} 的 ${(ratio * 100).toFixed(0)}%，且无结构性优势对冲：给平台打工的跑步机（硬否决）`);
      }
    }
    notes.push(`无复购约束下 CAC 必须首单回收：平衡 CVR = ${(beCVR! * 100).toFixed(1)}%（低于此值广告必亏），平衡 CPC = ${beCPC.toFixed(2)}`);
  }
  return { score, veto, notes, cm, cmPct, cac, ratio, beCVR, beCPC, cpc };
}

/** CAC 敏感度：CPC（低 / 中 / 高）× CVR（−25% / 原值 / +25%）→ CAC 与其占贡献毛利比。 */
export function sensitivity(e: DiligenceInputs['econ'], cm: number) {
  if (!(e.cpcLo > 0 && e.cvr > 0 && cm > 0)) return null;
  const cpcs = [e.cpcLo, (e.cpcLo + e.cpcHi) / 2, e.cpcHi];
  const cvrs = [e.cvr * 0.75, e.cvr, e.cvr * 1.25];
  return { cpcs, cvrs, cells: cpcs.map((cpc) => cvrs.map((cvr) => ({ cac: cpc / cvr, ratio: cpc / cvr / cm }))) };
}

export function scoreDiff(d: DiligenceInputs['diff'], structAdv: boolean) {
  const notes: string[] = [];
  if (!d.claim) return { score: 10, veto: true, notes: ['一句话差异化主张为空：调研只发现了改进点，没有进入理由（硬否决）'] };
  let s = d.rating * 14;
  if (d.arch) s += 8;
  if (structAdv) s += 12;
  if (d.modGap) s += 10;
  if (d.visual) s += 10;
  notes.push('主张成立性检验：上架后写进标题首屏，8 周内用 SQP 的 R1（点击份额 ÷ 曝光份额）验证市场是否买账');
  if (!d.visual) notes.push('差异无法被主图传达：意味着要靠点进详情页才能讲清楚——CTR 层会先输一程');
  return { score: clamp(Math.round(s), 0, 100), veto: false, notes };
}

export function scoreTiming(t: DiligenceInputs['timing'], P: ScorecardParams['timing']) {
  const notes: string[] = [];
  let defer = false;
  const gapMonths = (((t.peakMonth - t.launchMonth) % 12) + 12) % 12;
  const availWeeks = gapMonths * 4.345;
  const needWeeks = t.rampWeeks + t.certWeeks + (t.gated ? P.gating_weeks : 0);
  const slack = availWeeks - needWeeks;
  let s = bandHi(slack, P.slack_bands, P.slack_floor);
  if (slack < P.defer_slack) {
    defer = true;
    s = P.slack_floor;
    notes.push(`本季窗口已错过约 ${Math.abs(slack).toFixed(0)} 周：改档下一季，期间完成认证、内容制作与供应链锁价`);
  } else if (slack < 0) notes.push('窗口已紧：旺季前评论爬坡不完整，冷启动将撞上旺季 CPC');
  if (t.storageRisk === 'high') {
    s -= P.storage_penalty.high;
    notes.push('旺季仓储限额风险高：备货上限可能不由报童模型决定，而由平台配额决定');
  } else if (t.storageRisk === 'mid') s -= P.storage_penalty.mid;
  notes.unshift(`可用 ${availWeeks.toFixed(0)} 周 vs 需要 ${needWeeks.toFixed(0)} 周（爬坡 ${t.rampWeeks} + 认证 ${t.certWeeks}${t.gated ? ` + gating ${P.gating_weeks}` : ''}），冗余 ${slack.toFixed(0)} 周`);
  return { score: clamp(Math.round(s), 0, 100), veto: false, defer, notes, availWeeks, needWeeks, slack };
}

export type VerdictCode = 'go' | 'cond' | 'off' | 'hold';
export const VERDICT_NAMES: Record<VerdictCode, string> = { go: '进入', cond: '有条件进入', off: '放弃', hold: '推迟' };
export const DIM_NAMES = { demand: '需求', struct: '结构', econ: '经济', diff: '差异化', timing: '时机' } as const;
export type Dim = keyof typeof DIM_NAMES;
const PRESCRIPTIONS: Record<Dim, string> = {
  demand: '换更细的利基边界重测，或下调目标月销',
  struct: '避开寡头词、从分散长尾词切入，入场评论目标见结构维',
  econ: '改产品定义降 FBA 分层，或证明结构性 CVR',
  diff: '回评论考古，主张写不出就不进',
  timing: '改档期，用等待期做认证与内容',
};

export function score(inputs: DiligenceInputs, aba: AbaRow[], P: ScorecardParams) {
  const demand = scoreDemand(inputs.demand, P.demand);
  const struct = scoreStructure(aba, inputs.census, inputs.demand.newShare, P.struct);
  const econ = scoreEconomics(inputs.econ, P.econ);
  const diff = scoreDiff(inputs.diff, inputs.econ.structAdv);
  const timing = scoreTiming(inputs.timing, P.timing);
  const sc: Record<Dim, number> = { demand: demand.score, struct: struct.score, econ: econ.score, diff: diff.score, timing: timing.score };
  const W = P.weights;
  const total = Math.round(sc.demand * W.demand + sc.struct * W.struct + sc.econ * W.econ + sc.diff * W.diff + sc.timing * W.timing);
  const vetoes = (['demand', 'struct', 'econ', 'diff'] as Dim[]).filter((k) => ({ demand, struct, econ, diff })[k as 'demand'].veto);
  const reasons: string[] = [];
  let code: VerdictCode;
  const V = P.verdict;
  if (vetoes.length >= 2) {
    code = 'off';
    reasons.push(`两项及以上硬否决（${vetoes.map((k) => DIM_NAMES[k]).join('、')}）：不进入复议`);
  } else if (vetoes.length === 1) {
    code = 'off';
    reasons.push(`单项硬否决（${DIM_NAMES[vetoes[0]]}）：除非否决赖以成立的数字被推翻，判决不变`);
  } else if (timing.defer) {
    code = 'hold';
    reasons.push('五问逻辑成立、档期不成立：改下一季窗口再执行，本判决其余部分继续有效');
  } else {
    const weak = (Object.keys(sc) as Dim[]).filter((k) => sc[k] < V.floor);
    if (weak.length) {
      const rest = (Object.keys(sc) as Dim[]).filter((k) => sc[k] >= V.floor).map((k) => sc[k]);
      const restAvg = rest.length ? avg(rest) : 0;
      if (restAvg >= V.compensate) {
        code = 'cond';
        reasons.push(`短板：${weak.map((k) => `${DIM_NAMES[k]}(${sc[k]})`).join('、')}，由其余维度均值 ${restAvg.toFixed(0)} 补偿；进入条件 = 修复短板的具体动作写进上架计划`);
      } else {
        code = 'off';
        reasons.push(`短板 ${weak.map((k) => DIM_NAMES[k]).join('、')} 缺乏补偿（其余维度均值 ${restAvg.toFixed(0)} < ${V.compensate}）`);
      }
    } else if (total >= V.go) {
      code = 'go';
      reasons.push(`五维全部过线且加权总分 ${total} ≥ ${V.go}`);
    } else {
      code = 'cond';
      reasons.push(`加权总分 ${total} 落在 ${V.floor}–${V.go} 观察带：小步进入，预设退出线`);
    }
    if (total < V.floor && code !== 'off') {
      code = 'off';
      reasons.push(`加权总分 ${total} < ${V.floor}`);
    }
  }
  const weak = (Object.keys(sc) as Dim[]).filter((k) => sc[k] < V.floor);
  return {
    total,
    verdict: code,
    verdictName: VERDICT_NAMES[code],
    vetoes,
    defer: timing.defer,
    reasons,
    scores: sc,
    prescriptions: weak.length ? weak.map((k) => `${DIM_NAMES[k]}（${sc[k]}）：${PRESCRIPTIONS[k]}`) : ['五维全部过线——风险不在维度短板，在执行方差。'],
    dims: {
      demand: { score: demand.score, veto: demand.veto, notes: demand.notes, ratio: demand.ratio, nicheMonthly: demand.nicheMonthly },
      struct: { score: struct.score, veto: struct.veto, notes: struct.notes, revP25: struct.revP25, revMed: struct.revMed, csAvg: struct.csAvg },
      econ: { score: econ.score, veto: econ.veto, notes: econ.notes, cm: econ.cm, cmPct: econ.cmPct, cac: econ.cac, ratio: econ.ratio, beCVR: econ.beCVR, beCPC: econ.beCPC, cpc: econ.cpc },
      diff: { score: diff.score, veto: diff.veto, notes: diff.notes },
      timing: { score: timing.score, veto: false, defer: timing.defer, notes: timing.notes, slack: timing.slack, availWeeks: timing.availWeeks, needWeeks: timing.needWeeks },
    },
    sensitivity: sensitivity(inputs.econ, econ.cm),
  };
}
export type ScoreResult = ReturnType<typeof score>;

/** 系统判决 → 评审建议结论 */
export const SUGGESTED_DECISION: Record<VerdictCode, 'approve' | 'reject' | 'defer'> = { go: 'approve', cond: 'approve', off: 'reject', hold: 'defer' };

/** 战略意图里的品类姿态：含这些字样视为不鼓励进入，立项需总监审批 */
export const RESTRICTIVE_POSTURE = /收缩|退出|暂停|不进|冻结|停止/;
