/**
 * D5 运营生命周期的判定逻辑（纯函数，可测）。迁移自 老品资产管理台 A1 / A4 与 新品发射控制台 L0–L6，
 * 阈值全部来自配置 lifecycle_rules（经验参数，登记在假设参数表）。
 */
export const LIFECYCLE_RULES = 'lifecycle_rules';
export const GEARS = ['退役收割', '防御战', '再加速', '现金牛'] as const;
export type Gear = (typeof GEARS)[number];

export interface LifecycleRules {
  gear: {
    /** 大盘深度收缩：增速 < exit_market 且份额斜率 ≤ exit_share_slope（pp/月）→ 退役收割 */
    exit_market: number;
    exit_share_slope: number;
    /** 份额连续下滑月数 ≥ defense_streak 或斜率 < defense_slope → 防御战 */
    defense_streak: number;
    defense_slope: number;
    /** 大盘增速 > up_market 且（份额斜率 > up_share_slope 或非品牌增速跑赢大盘）→ 再加速 */
    up_market: number;
    up_share_slope: number;
  };
  alarms: { share_streak_yellow: number; share_slope_yellow: number; illusion_brand_slope: number };
  /** 档位 → 建议组合角色 */
  gear_role: Record<Gear, string>;
  launch: {
    /** G1：会话 CVR ≥ 尽调假设 × g1_floor */
    g1_floor: number;
    /** G2：生死线 = 平衡 CVR × g2_discount；累计点击 < g2_min_clicks 顺延 */
    g2_discount: number;
    g2_min_clicks: number;
    /** G3：放量期（第 9 周起）≥ g3_min_weeks 周，TACOS 斜率 < g3_tacos_slope 或自然占比斜率 > g3_organic_slope → 毕业 */
    g3_min_weeks: number;
    g3_tacos_slope: number;
    g3_organic_slope: number;
    /** 毕业后的建议角色 */
    graduate_role: string;
  };
}

export const DEFAULT_LIFECYCLE_RULES: LifecycleRules = {
  gear: { exit_market: -0.1, exit_share_slope: 0.02, defense_streak: 3, defense_slope: -0.05, up_market: 0.08, up_share_slope: 0.03 },
  alarms: { share_streak_yellow: 2, share_slope_yellow: -0.02, illusion_brand_slope: 0.5 },
  gear_role: { 退役收割: '收割', 防御战: '防御', 再加速: '增长', 现金牛: '现金牛' },
  launch: { g1_floor: 0.7, g2_discount: 0.85, g2_min_clicks: 300, g3_min_weeks: 4, g3_tacos_slope: -0.1, g3_organic_slope: 0.15, graduate_role: '现金牛' },
};

const ROLES = ['探索', '发射', '增长', '现金牛', '防御', '收割', '退出'];
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function validateLifecycleRules(raw: unknown): string[] {
  const p = (raw ?? {}) as Partial<LifecycleRules>;
  const e: string[] = [];
  const g = p.gear;
  if (!g || ![g.exit_market, g.exit_share_slope, g.defense_slope, g.up_market, g.up_share_slope].every(isNum) || !Number.isInteger(g.defense_streak)) e.push('gear 需要 exit_market / exit_share_slope / defense_streak（整数）/ defense_slope / up_market / up_share_slope');
  else {
    if (!(g.exit_market < 0 && g.up_market > 0)) e.push('gear：exit_market 应 < 0，up_market 应 > 0');
    if (g.defense_streak < 2) e.push('gear.defense_streak 不应少于 2 个月');
    if (g.defense_slope >= 0) e.push('gear.defense_slope 应为负数（pp/月）');
  }
  const a = p.alarms;
  if (!a || !Number.isInteger(a.share_streak_yellow) || !isNum(a.share_slope_yellow) || !isNum(a.illusion_brand_slope)) e.push('alarms 需要 share_streak_yellow（整数）/ share_slope_yellow / illusion_brand_slope');
  for (const gear of GEARS) if (!p.gear_role || !ROLES.includes(p.gear_role[gear])) e.push(`gear_role.${gear} 应为组合角色之一`);
  const l = p.launch;
  if (!l) e.push('缺少 launch');
  else {
    if (!isNum(l.g1_floor) || l.g1_floor <= 0 || l.g1_floor > 1) e.push('launch.g1_floor 应在 (0, 1]');
    if (!isNum(l.g2_discount) || l.g2_discount <= 0 || l.g2_discount > 1) e.push('launch.g2_discount 应在 (0, 1]');
    if (!Number.isInteger(l.g2_min_clicks) || l.g2_min_clicks < 100) e.push('launch.g2_min_clicks 不应少于 100（统计上不足以判决）');
    if (!Number.isInteger(l.g3_min_weeks) || l.g3_min_weeks < 3) e.push('launch.g3_min_weeks 不应少于 3 周');
    if (!isNum(l.g3_tacos_slope) || !isNum(l.g3_organic_slope)) e.push('launch.g3_tacos_slope / g3_organic_slope 应为数值');
    if (!ROLES.includes(l.graduate_role) || l.graduate_role === '发射') e.push('launch.graduate_role 应为发射以外的组合角色');
  }
  return e;
}

// ───────── 通用 ─────────
export const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
export function slope(ys: number[]) {
  const n = ys.length;
  if (n < 2) return 0;
  const xm = (n - 1) / 2;
  const ym = avg(ys);
  let nu = 0;
  let de = 0;
  for (let i = 0; i < n; i++) {
    nu += (i - xm) * (ys[i] - ym);
    de += (i - xm) ** 2;
  }
  return de ? nu / de : 0;
}
export const ymAdd = (ym: string, n: number) => {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};

// ───────── 老品档位（A1）与警报（A4）─────────
/** 同比（近 3 个月中至少 2 个有去年同月）；否则近 3 月 ÷ 前 3 月 − 1（动量口径）。不足 6 个月返回 null。 */
export function yoyOrMom(series: { ym: string; v: number }[]): { g: number | null; mode: 'yoy' | 'momentum' | 'insufficient' } {
  if (series.length < 6) return { g: null, mode: 'insufficient' };
  const map = new Map(series.map((s) => [s.ym, s.v]));
  const last = series[series.length - 1].ym;
  const gs: number[] = [];
  for (let j = 0; j < 3; j++) {
    const m = ymAdd(last, -j);
    const p = ymAdd(m, -12);
    if (map.has(m) && map.has(p) && map.get(p)! > 0) gs.push(map.get(m)! / map.get(p)! - 1);
  }
  if (gs.length >= 2) return { g: avg(gs), mode: 'yoy' };
  const l3 = series.slice(-3).map((s) => s.v);
  const p3 = series.slice(-6, -3).map((s) => s.v);
  return { g: avg(p3) > 0 ? avg(l3) / avg(p3) - 1 : null, mode: 'momentum' };
}

/** 份额连续下滑月数（容忍 0.02pp 噪音）。shares 为小数。 */
export function downStreak(shares: number[]) {
  let n = 0;
  for (let i = shares.length - 1; i > 0; i--) {
    if (shares[i] < shares[i - 1] - 0.0002) n++;
    else break;
  }
  return n;
}

export interface GearEvidence {
  exitFlag: boolean;
  mktG: number | null;
  mktMode: string;
  nbG: number | null;
  nbMode: string;
  /** 份额 12 月斜率（pp/月） */
  shareSlope: number;
  streak: number;
}

const gtxt = (g: number | null, mode: string) => (g == null ? '数据不足' : `${g >= 0 ? '+' : ''}${(g * 100).toFixed(1)}%${mode === 'momentum' ? '（动量口径）' : ''}`);

/** 档位判定树（优先级：退役收割 → 防御战 → 再加速 → 现金牛）。 */
export function gearOf(ev: GearEvidence, r: LifecycleRules['gear']): { gear: Gear; why: string[] } {
  const why = [
    `市场购买量增速 ${gtxt(ev.mktG, ev.mktMode)} · 非品牌广告销售增速 ${gtxt(ev.nbG, ev.nbMode)}`,
    `份额 12 月斜率 ${ev.shareSlope >= 0 ? '+' : ''}${ev.shareSlope.toFixed(3)} pp/月 · 连续下滑 ${ev.streak} 个月`,
  ];
  if (ev.exitFlag) return { gear: '退役收割', why: ['计划退市标记：判定树短路', ...why] };
  if (ev.mktG != null && ev.mktG < r.exit_market && ev.shareSlope <= r.exit_share_slope)
    return { gear: '退役收割', why: [`品类深度收缩（${(ev.mktG * 100).toFixed(1)}% < ${(r.exit_market * 100).toFixed(0)}%）且无份额进攻证据`, ...why] };
  if (ev.streak >= r.defense_streak || ev.shareSlope < r.defense_slope)
    return { gear: '防御战', why: [`份额被侵蚀：${ev.streak >= r.defense_streak ? `连续 ${ev.streak} 个月下滑` : `斜率 ${ev.shareSlope.toFixed(3)} pp/月`}`, ...why] };
  if (ev.mktG != null && ev.mktG > r.up_market && (ev.shareSlope > r.up_share_slope || (ev.nbG != null && ev.nbG > ev.mktG)))
    return { gear: '再加速', why: ['市场增长且份额有抬升证据（斜率或非品牌增速跑赢市场）', ...why] };
  return { gear: '现金牛', why: ['市场平稳、份额未受侵蚀：进入效率运营态', ...why] };
}

export type Lamp = 'r' | 'y' | 'g';
export function alarmShare(ev: GearEvidence, gear: LifecycleRules['gear'], a: LifecycleRules['alarms']): { lv: Lamp; ev: string } {
  const t = `连续下滑 ${ev.streak} 月 · 斜率 ${ev.shareSlope >= 0 ? '+' : ''}${ev.shareSlope.toFixed(3)} pp/月`;
  if (ev.streak >= gear.defense_streak || ev.shareSlope < gear.defense_slope) return { lv: 'r', ev: t };
  if (ev.streak >= a.share_streak_yellow || ev.shareSlope < a.share_slope_yellow) return { lv: 'y', ev: t };
  return { lv: 'g', ev: t };
}

/** 利润幻觉：品牌销售占比快速上行而非品牌销售下滑 = 报表变好是因为获客在枯竭。split 至少 7 个月。 */
export function alarmIllusion(split: { ym: string; brandSh: number; nS: number }[], a: LifecycleRules['alarms']): { lv: Lamp; ev: string } {
  if (split.length < 7) return { lv: 'y', ev: '品牌拆分序列不足 7 个月，利润幻觉检测未启用' };
  const shSlope = slope(split.slice(-6).map((r) => r.brandSh * 100));
  const nb = yoyOrMom(split.map((r) => ({ ym: r.ym, v: r.nS })));
  if (shSlope > a.illusion_brand_slope && nb.g != null && nb.g < 0)
    return { lv: 'r', ev: `品牌销售占比 +${shSlope.toFixed(2)} pp/月 且非品牌销售 ${(nb.g * 100).toFixed(1)}%：报表变好是因为获客在枯竭` };
  if (shSlope > a.illusion_brand_slope) return { lv: 'y', ev: `品牌销售占比 +${shSlope.toFixed(2)} pp/月：占比上行，盯非品牌盘` };
  return { lv: 'g', ev: `品牌占比斜率 ${shSlope >= 0 ? '+' : ''}${shSlope.toFixed(2)} pp/月` };
}

// ───────── 新品阶段门（L0–L6）─────────
export interface LaunchParams {
  /** 售价与单件广告前贡献（元） */
  price: number;
  cm: number;
  cpc_lo: number;
  cpc_hi: number;
  /** 尽调假设 CVR 与收缩强度 ν */
  prior_cvr: number;
  nu: number;
  /** 评论目标（P25）、Vine 件数、自然留评率、评论目标周 */
  p25: number;
  vine: number;
  review_rate: number;
  target_week: number;
  /** 信息账：词数 × 每词点击 × CPC 中值 */
  kws: number;
  clicks_kw: number;
  /** 评论账：单件补贴 × 补贴周数 */
  subsidy: number;
  sub_weeks: number;
  /** 排名账上限 */
  rank_cap: number;
  /** 判决书是否声明结构性 CVR 优势；详情页手术是否已做过一轮 */
  struct_adv: boolean;
  surgery: boolean;
  claim?: string;
}

export interface WeekRow {
  wk: number;
  adSpend: number;
  adClicks: number;
  adOrders: number;
  adSales: number;
  totalSales: number;
  units: number;
  sessions: number;
  reviews: number;
  impSh: number | null;
  clkSh: number | null;
  purSh: number | null;
}

export function validateLaunchParams(p: Partial<LaunchParams>): string[] {
  const e: string[] = [];
  const pos = ['price', 'cm', 'cpc_lo', 'cpc_hi', 'nu', 'p25', 'target_week', 'kws', 'clicks_kw', 'sub_weeks'] as const;
  for (const k of pos) if (!isNum(p[k]) || (p[k] as number) <= 0) e.push(`${k} 应为正数`);
  for (const k of ['vine', 'subsidy', 'rank_cap'] as const) if (!isNum(p[k]) || (p[k] as number) < 0) e.push(`${k} 应为非负数`);
  if (!isNum(p.prior_cvr) || p.prior_cvr <= 0 || p.prior_cvr >= 1) e.push('prior_cvr 应在 (0, 1)');
  if (!isNum(p.review_rate) || p.review_rate <= 0 || p.review_rate >= 1) e.push('review_rate 应在 (0, 1)');
  if (isNum(p.cpc_lo) && isNum(p.cpc_hi) && p.cpc_lo > p.cpc_hi) e.push('cpc_lo 不应大于 cpc_hi');
  if (isNum(p.cm) && isNum(p.price) && p.cm >= p.price) e.push('单件贡献 cm 应小于售价');
  return e;
}

/** 判决书参数 → 作战阈值。 */
export function deriveParams(P: LaunchParams, r: LifecycleRules['launch']) {
  const cpcMid = (P.cpc_lo + P.cpc_hi) / 2;
  const beCVR = P.cm > 0 ? cpcMid / P.cm : null;
  const beACOS = P.price > 0 && P.cm > 0 ? P.cm / P.price : null;
  const g2CVR = beCVR != null ? beCVR * r.g2_discount : null;
  const infoCap = P.kws * P.clicks_kw * cpcMid;
  const organicNeed = Math.max(0, P.p25 - P.vine);
  const ordersNeed = P.review_rate > 0 ? Math.ceil(organicNeed / P.review_rate) : 0;
  const reviewCap = ordersNeed * P.subsidy;
  return { cpcMid, beCVR, beACOS, g2CVR, infoCap, organicNeed, ordersNeed, reviewCap, rankCap: P.rank_cap };
}
export type Derived = ReturnType<typeof deriveParams>;

/** 新品三本账燃烧：信息账（W ≤ 8 广告花费）、评论账（补贴期内 件数 × 补贴）、排名账（W ≥ 9 超出盈亏平衡 ACOS 的广告花费）。 */
export function computeBurns(rows: WeekRow[], D: Derived, P: LaunchParams) {
  let info = 0;
  let review = 0;
  let rank = 0;
  const series = rows.map((r) => {
    if (r.wk <= 8) info += r.adSpend;
    if (r.wk <= P.sub_weeks) review += r.units * P.subsidy;
    if (r.wk >= 9 && D.beACOS != null) rank += Math.max(0, r.adSpend - r.adSales * D.beACOS);
    return { wk: r.wk, info, review, rank };
  });
  return { series, info, review, rank };
}

export function shrunkCVRUpto(rows: WeekRow[], upto: number, mu: number, nu: number) {
  let X = 0;
  let N = 0;
  for (const r of rows)
    if (r.wk <= upto) {
      X += r.adOrders;
      N += r.adClicks;
    }
  if (N <= 0) return { raw: null as number | null, shrunk: null as number | null, clicks: 0 };
  return { raw: X / N, shrunk: (X + mu * nu) / (N + nu), clicks: N };
}

/** R2 = 购买份额 ÷ 点击份额，取截至某周有份额数据的最近 ≤ 3 周均值。 */
export function r2Upto(rows: WeekRow[], upto: number) {
  const w = rows.filter((r) => r.wk <= upto && r.clkSh != null && r.clkSh > 0 && r.purSh != null).slice(-3);
  return w.length ? avg(w.map((r) => r.purSh! / r.clkSh!)) : null;
}

export interface GateVerdict {
  gate: 'G1' | 'G2' | 'G3';
  status: string;
  verdict: string;
  /** 建议的组合角色变更（G2 退出、G3 毕业） */
  suggestRole: string | null;
  notes: string[];
}

/** G1（第 2 周末）：转化底线 + 探索纪律（两项纪律自证在 G0 / G1 签字时勾选）。 */
export function g1Verdict(rows: WeekRow[], P: LaunchParams, D: Derived, r: LifecycleRules['launch'], discipline: { a: boolean; b: boolean }): GateVerdict {
  const w12 = rows.filter((x) => x.wk <= 2);
  if (!w12.length || Math.max(...rows.map((x) => x.wk)) < 2) return { gate: 'G1', status: 'pending', verdict: '待审', suggestRole: null, notes: ['第 1–2 周数据未齐，G1 待审'] };
  const sess = w12.reduce((s, x) => s + x.sessions, 0);
  const units = w12.reduce((s, x) => s + x.units, 0);
  const cvr = sess > 0 ? units / sess : null;
  const floor = P.prior_cvr * r.g1_floor;
  const burn = w12.reduce((s, x) => s + x.adSpend, 0);
  const notes: string[] = [];
  let pass = true;
  if (cvr != null) {
    if (cvr >= floor) notes.push(`会话 CVR ${(cvr * 100).toFixed(1)}% ≥ 尽调假设 × ${r.g1_floor}（${(floor * 100).toFixed(1)}%）：转化底线成立`);
    else {
      pass = false;
      notes.push(`会话 CVR ${(cvr * 100).toFixed(1)}% < 底线 ${(floor * 100).toFixed(1)}%：停止加流量，先做详情页手术——转化问题排在流量问题前面`);
    }
  } else notes.push('会话数据缺失，转化底线未审');
  notes.push(`前两周信息账燃烧 ${burn.toFixed(0)}（上限 ${D.infoCap.toFixed(0)}，占 ${D.infoCap > 0 ? ((burn / D.infoCap) * 100).toFixed(0) : '—'}%）`);
  if (!discipline.a) {
    pass = false;
    notes.push('纪律自证一未确认：前 14 天词级 CVR 是噪音，不按它决策');
  }
  if (!discipline.b) {
    pass = false;
    notes.push('纪律自证二未确认：预写否定词表第 1 天就该挂上');
  }
  return { gate: 'G1', status: pass ? 'pass' : 'fix', verdict: pass ? 'G1 通过' : 'G1 需整改', suggestRole: null, notes };
}

/** G2（第 8 周）：收缩 CVR 对生死线 × R2 对 1.0 的四象限判决。 */
export function g2Verdict(rows: WeekRow[], P: LaunchParams, D: Derived, r: LifecycleRules['launch']): GateVerdict {
  const maxWk = rows.length ? rows[rows.length - 1].wk : 0;
  const line = D.g2CVR != null ? `${(D.g2CVR * 100).toFixed(1)}%` : '—';
  if (maxWk < 7) return { gate: 'G2', status: 'pending', verdict: '待审', suggestRole: null, notes: [`未到第 7–8 周，G2 待审（标准已预注册：收缩 CVR ≥ ${line} 或 R2 ≥ 1）`] };
  const sc = shrunkCVRUpto(rows, 8, P.prior_cvr, P.nu);
  if (sc.clicks < r.g2_min_clicks)
    return { gate: 'G2', status: 'insufficient', verdict: 'G2 顺延', suggestRole: null, notes: [`累计广告点击 ${sc.clicks} < ${r.g2_min_clicks}：统计上不足以判决，顺延两周并检查预算投放是否过缓`] };
  const r2 = r2Upto(rows, 8);
  const cvrPass = D.g2CVR != null && sc.shrunk! >= D.g2CVR;
  const r2Pass = r2 != null && r2 >= 1;
  const notes = [
    `收缩 CVR ${(sc.shrunk! * 100).toFixed(2)}%（裸 ${(sc.raw! * 100).toFixed(2)}%，${sc.clicks} 点击）对生死线 ${line} → ${cvrPass ? '达标' : '未达'}`,
    r2 == null ? 'SQP 份额未录入：R2 无法审理，以 CVR 单腿判决' : `R2 = 购买份额 ÷ 点击份额 = ${r2.toFixed(2)} 对 1.0 → ${r2Pass ? '市场证实结构性转化优势' : '相对市场偏弱'}`,
  ];
  let status: string;
  let verdict: string;
  let suggestRole: string | null = null;
  if (cvrPass && r2Pass) {
    status = 'full';
    verdict = 'G2 通过 · 满配放量';
    notes.push('两腿全过：品类大词入场，预算从信息定价切换为弹性定价');
  } else if (cvrPass) {
    status = 'downgrade';
    verdict = 'G2 通过 · 降档放量';
    notes.push('绝对经济性成立但相对市场偏弱：放量继续，份额假设下调，素材按 R1 / R2 诊断补课');
  } else if (r2Pass) {
    status = 'review';
    verdict = 'G2 附条件 · 两周复审';
    notes.push('市场认可差异化（R2 ≥ 1）但绝对经济性未达：查 CPC 是否买贵、做提价测试、等评论爬坡后复审');
  } else if (P.surgery) {
    status = 'exit';
    verdict = 'G2 未通过 · 执行退出预案';
    suggestRole = '退出';
    notes.push('双不达标且详情页手术已做过一轮：按发射前成文的止损价与清货渠道执行。早死比慢死便宜');
  } else {
    status = 'surgery';
    verdict = 'G2 暂缓 · 先手术后复审';
    notes.push('双不达标但详情页手术未做：主图 / 首屏 / 比价按差评与 SQP 诊断改一轮，两周后复审；复审仍双不达标即退出');
  }
  if (P.struct_adv) notes.push(`判决书含结构性 CVR 声明：${r2Pass ? '已被 R2 证实' : '尚未被 R2 证实——要回头质疑当初的进入判决'}`);
  return { gate: 'G2', status, verdict, suggestRole, notes };
}

/** G3（第 12 周起）：TACOS 拐点。 */
export function g3Verdict(rows: WeekRow[], r: LifecycleRules['launch']): GateVerdict {
  const w9 = rows.filter((x) => x.wk >= 9 && x.totalSales > 0);
  if (w9.length < r.g3_min_weeks) return { gate: 'G3', status: 'pending', verdict: '待审', suggestRole: null, notes: [`第 9 周起的放量期数据不足 ${r.g3_min_weeks} 周，G3 待审`] };
  const sT = slope(w9.map((x) => (x.adSpend / x.totalSales) * 100));
  const sO = slope(w9.map((x) => (1 - x.adSales / x.totalSales) * 100));
  const notes = [`TACOS 斜率 ${sT.toFixed(2)} pp/周，自然占比斜率 ${sO >= 0 ? '+' : ''}${sO.toFixed(2)} pp/周（近 ${w9.length} 周）`];
  if (sT < r.g3_tacos_slope || sO > r.g3_organic_slope) {
    notes.push(`拐点已现：广告在沉淀自然位资产。毕业——移交老品台，建议组合角色改为 ${r.graduate_role}`);
    return { gate: 'G3', status: 'graduate', verdict: 'G3 毕业', suggestRole: r.graduate_role, notes };
  }
  notes.push('拐点未现：TACOS 平台期 + 自然占比不升 = 依赖型警报，重新审视差异化主张是否只是广告位幻觉');
  return { gate: 'G3', status: 'alert', verdict: 'G3 依赖型警报', suggestRole: null, notes };
}

/** 评论配速：按目标周线性折算应有评论数，近 3 周速度外推。 */
export function reviewPace(rows: WeekRow[], P: LaunchParams) {
  if (!rows.length) return null;
  const last = rows[rows.length - 1];
  const need = P.p25 * Math.min(1, last.wk / P.target_week);
  const recent = rows.slice(-3);
  const rate = recent.length >= 2 ? (recent[recent.length - 1].reviews - recent[0].reviews) / (recent[recent.length - 1].wk - recent[0].wk || 1) : last.reviews / Math.max(1, last.wk);
  const proj = last.reviews + rate * Math.max(0, P.target_week - last.wk);
  return { wk: last.wk, have: last.reviews, need, gap: last.reviews - need, rate, proj, onTrack: last.reviews >= need * 0.9 };
}

export function phaseOf(maxWk: number) {
  if (maxWk <= 0) return { key: 'prep', name: '准备期', range: '发射前' };
  if (maxWk <= 2) return { key: 'explore', name: '探索模式', range: '第 1–2 周' };
  if (maxWk <= 8) return { key: 'validate', name: '验证模式', range: '第 3–8 周' };
  if (maxWk <= 16) return { key: 'scale', name: '放量模式', range: '第 9–16 周' };
  return { key: 'steady', name: '稳态', range: '第 17 周起' };
}

export const G0_ITEMS = [
  '主图 AB 候选 ≥ 2 套（差异化主张可视觉传达）',
  'A+ 页面已就绪并预览过移动端',
  '主图视频已就绪（15–30 秒，首 3 秒讲主张）',
  '五点 + 后台搜索词按意图词表写完',
  'Vine 已顶格报名',
  '定价 = 常规价 + 大额首发券（不污染参考价锚点）',
  '否定词表已预写（尽调普查里的已知错配词）',
  '关键词沙盘按意图分类完毕（品牌 / 竞品 / 品类 / 长尾 / 送礼）',
  '首批备货 = 参考类爬坡 P70 × 12–16 周（第 6 周断货不可接受）',
  '退出预案成文：止损价、清货渠道、触发条件',
];
