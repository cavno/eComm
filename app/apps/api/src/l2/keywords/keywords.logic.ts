/**
 * D3 流量与关键词：关键词规则包（PRD v2.0 §8.5“关键词结构分析台、搜索词分组台 → 规则包化；玩具万级关键词批处理引擎 → 服务端作业”）。
 *
 * 三个工具合并为一套可配置的类目规则包：
 *   - 互斥意图路由（批处理引擎 8 意图 + 结构分析台 classifyTerm）：决定词进哪个舱（C1–C6）与动作；
 *   - 多标签打标（搜索词分组台 L1/L2/L3）：一个词可同时命中多个标签，用于透视；
 *   - 前置否定库（批处理引擎第一层）、N-Gram 词根（第二层）、单词绩效止损（第三层）。
 * 统计纪律：按意图类目做 DerSimonian-Laird 收缩 CVR + Wilson 区间（平台统计服务），出价调幅沿用广告策略包的阻尼与 ±护栏，
 * 零单否定先过“3/n < 先验”检验（样本不够就先降价而不是否定），伪星词不晋升。
 */
import { Pack, bidMultiplier } from '../ads/strategy.config';
import { Prior, shrink, wilson } from '../../platform/stats/shrinkage';

export const KEYWORD_RULE_PACK = 'keyword_rule_pack';

export const SEASON_CODES = ['off', 'ramp', 'peak', 'shrink'] as const;
export type SeasonCode = (typeof SEASON_CODES)[number];

export const INTENTS = {
  asin: '关联 ASIN',
  preneg: '前置否定',
  brand: '自有品牌',
  competitor: '竞品品牌',
  gift: '节日礼物',
  edge: '边缘适龄',
  golden: '黄金适龄',
  attribute: '高相关属性',
  core: '核心泛词',
  root: '词根',
} as const;
export type Intent = keyof typeof INTENTS;

export const ACTIONS = {
  NEG_PHRASE: '前置词组否定',
  NEG_EXACT: '绩效精准否定',
  NEG_PRODUCT: '否定商品定位',
  ROOT_NEG: '词根词组否定',
  HARVEST: '收割建组',
  BID: '调整出价',
  HOLD: '不动',
} as const;
export type Action = keyof typeof ACTIONS;
export const MATCHES = ['EXACT', 'PHRASE', 'BROAD', 'ASIN'] as const;
export type Match = (typeof MATCHES)[number];

export interface SeasonMode {
  name: string;
  /** 目标 ACOS 系数 */
  acos: number;
  /** 出价系数 */
  bid: number;
  allow_broad: boolean;
  allow_gift: boolean;
  /** 否定门槛系数（< 1 收紧） */
  neg: number;
}

export interface RulePack {
  name: string;
  /** 适用范围：父 ASIN 优先于品类；都为空的规则包不会被选中 */
  scope: { categories: string[]; parents: string[] };
  /** 词形归一（拼写纠错、西语等）：单词 → 单词 */
  normalize: Record<string, string>;
  stopwords: string[];
  brand_words: string[];
  competitor_words: string[];
  /** 类目核心词根：受保护，不做词根连坐否定 */
  category_roots: string[];
  gift_words: string[];
  /** 边缘适龄（刻意排在黄金适龄之前，防止混入大词池） */
  edge_age: string[];
  golden_age: string[];
  attribute_words: string[];
  pre_negatives: Record<string, { label: string; words: string[] }>;
  /** 多标签打标：正则（不区分大小写，作用于归一后的搜索词） */
  taxonomy: { l1: string; l2: string; l3: string; pattern: string }[];
  thresholds: {
    /** 固定目标 ACOS；null 表示取广告策略包按组合角色给出的目标 */
    target_acos: number | null;
    exact_min_orders: number;
    product_min_orders: number;
    /** 零单止损花费（人民币） */
    zero_order_spend: number;
    root_neg_spend: number;
    root_min_clicks: number;
    /** 成熟样本：点击达到此数才调价 / 判实锤低效 */
    min_clicks_mature: number;
    cpc_floor: number;
    prior_min_clicks: number;
    prior_min_terms: number;
    /** 跨期恶化判定的最小花费 */
    degrade_spend: number;
  };
  season_modes: Record<SeasonCode, SeasonMode>;
  /** 月份 1–12 → 季节模式 */
  season_calendar: Record<string, SeasonCode>;
  /** Bulk 导出：站点币种与汇率（人民币 / 单位外币） */
  bulk: { currency: string; cny_per_unit: number };
}

export const DEFAULT_SEASON_MODES: Record<SeasonCode, SeasonMode> = {
  off: { name: '淡季', acos: 1, bid: 0.95, allow_broad: false, allow_gift: false, neg: 1 },
  ramp: { name: '爬坡', acos: 1.12, bid: 1.15, allow_broad: false, allow_gift: true, neg: 1 },
  peak: { name: '高峰', acos: 1.25, bid: 1.25, allow_broad: true, allow_gift: true, neg: 1 },
  shrink: { name: '节后退潮', acos: 0.85, bid: 0.72, allow_broad: false, allow_gift: false, neg: 0.7 },
};
export const DEFAULT_SEASON_CALENDAR: Record<string, SeasonCode> = {
  1: 'shrink', 2: 'off', 3: 'off', 4: 'off', 5: 'off', 6: 'off', 7: 'off', 8: 'off', 9: 'ramp', 10: 'ramp', 11: 'peak', 12: 'peak',
};

/** 内置缺省：没有命中任何规则包时使用（只有通用低价值 / 配件前置否定，其余全按核心泛词处理）。 */
export const DEFAULT_RULE_PACK: RulePack = {
  name: '通用（内置）',
  scope: { categories: [], parents: [] },
  normalize: {},
  stopwords: ['for', 'with', 'and', 'the', 'of', 'in', 'to', 'on', 'a', 'an', 'by', 'at'],
  brand_words: [],
  competitor_words: [],
  category_roots: [],
  gift_words: ['gift', 'christmas', 'xmas', 'stocking stuffer', 'birthday', 'easter', 'present', 'holiday'],
  edge_age: [],
  golden_age: [],
  attribute_words: [],
  pre_negatives: {
    low_val: { label: '二手 / 免费 / 批发清仓', words: ['free', 'used', 'refurbished', 'renewed', 'wholesale', 'bulk lot', 'clearance'] },
    parts_acc: { label: '配件 / 维修 / 说明书', words: ['replacement part', 'repair', 'manual only', 'box only'] },
  },
  taxonomy: [],
  thresholds: {
    target_acos: null,
    exact_min_orders: 5,
    product_min_orders: 2,
    zero_order_spend: 100,
    root_neg_spend: 180,
    root_min_clicks: 30,
    min_clicks_mature: 30,
    cpc_floor: 2,
    prior_min_clicks: 5,
    prior_min_terms: 4,
    degrade_spend: 70,
  },
  season_modes: DEFAULT_SEASON_MODES,
  season_calendar: DEFAULT_SEASON_CALENDAR,
  bulk: { currency: 'USD', cny_per_unit: 7.1 },
};

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const DICTS = ['stopwords', 'brand_words', 'competitor_words', 'category_roots', 'gift_words', 'edge_age', 'golden_age', 'attribute_words'] as const;

export function validateRulePack(raw: unknown): string[] {
  const p = (raw ?? {}) as Partial<RulePack>;
  const e: string[] = [];
  if (!p.name || typeof p.name !== 'string') e.push('name 必填');
  if (!p.scope || !isStrArr(p.scope.categories) || !isStrArr(p.scope.parents)) e.push('scope 需要 categories 与 parents 两个字符串数组');
  else if (!p.scope.categories.length && !p.scope.parents.length) e.push('scope：至少指定一个品类或父 ASIN');
  if (!p.normalize || typeof p.normalize !== 'object' || Object.values(p.normalize).some((v) => typeof v !== 'string')) e.push('normalize 应为 { 原词: 归一词 }');
  for (const k of DICTS) if (!isStrArr(p[k])) e.push(`${k} 应为字符串数组`);
  if (!p.pre_negatives || typeof p.pre_negatives !== 'object') e.push('pre_negatives 应为 { 分组: { label, words[] } }');
  else for (const [g, v] of Object.entries(p.pre_negatives)) if (!v || !v.label || !isStrArr(v.words)) e.push(`pre_negatives.${g} 需要 label 与 words[]`);
  if (!Array.isArray(p.taxonomy)) e.push('taxonomy 应为数组');
  else
    p.taxonomy.forEach((t, i) => {
      if (!t || !t.l1 || !t.l2 || !t.l3 || typeof t.pattern !== 'string') e.push(`taxonomy[${i}] 需要 l1 / l2 / l3 / pattern`);
      else
        try {
          new RegExp(t.pattern, 'i');
        } catch {
          e.push(`taxonomy[${i}].pattern 不是合法正则：${t.pattern}`);
        }
    });
  const t = p.thresholds;
  if (!t) e.push('缺少 thresholds');
  else {
    if (t.target_acos !== null && (!isNum(t.target_acos) || t.target_acos <= 0 || t.target_acos >= 1)) e.push('thresholds.target_acos 应为 null 或 (0, 1)');
    if (!Number.isInteger(t.exact_min_orders) || t.exact_min_orders < 3) e.push('thresholds.exact_min_orders 不应低于 3（晋升精准需要成交样本）');
    if (!Number.isInteger(t.product_min_orders) || t.product_min_orders < 1) e.push('thresholds.product_min_orders 应 ≥ 1');
    if (!Number.isInteger(t.min_clicks_mature) || t.min_clicks_mature < 20) e.push('thresholds.min_clicks_mature 不应低于 20（大数定律前置，不能关闭）');
    for (const k of ['zero_order_spend', 'root_neg_spend', 'cpc_floor', 'degrade_spend'] as const) if (!isNum(t[k]) || t[k] <= 0) e.push(`thresholds.${k} 应为正数`);
    for (const k of ['root_min_clicks', 'prior_min_clicks', 'prior_min_terms'] as const) if (!Number.isInteger(t[k]) || t[k] < 1) e.push(`thresholds.${k} 应为正整数`);
  }
  for (const c of SEASON_CODES) {
    const m = p.season_modes?.[c];
    if (!m || !m.name || !isNum(m.acos) || !isNum(m.bid) || !isNum(m.neg) || typeof m.allow_broad !== 'boolean' || typeof m.allow_gift !== 'boolean') e.push(`season_modes.${c} 需要 name / acos / bid / neg / allow_broad / allow_gift`);
    else {
      if (m.acos <= 0 || m.acos > 1.5) e.push(`season_modes.${c}.acos 应在 (0, 1.5]`);
      if (m.bid <= 0 || m.bid > 1.5) e.push(`season_modes.${c}.bid 应在 (0, 1.5]`);
      if (m.neg <= 0 || m.neg > 1) e.push(`season_modes.${c}.neg 应在 (0, 1]（季节只能收紧否定门槛）`);
    }
  }
  for (let m = 1; m <= 12; m++) if (!SEASON_CODES.includes(p.season_calendar?.[m] as SeasonCode)) e.push(`season_calendar.${m} 应为 ${SEASON_CODES.join(' / ')}`);
  if (!p.bulk || typeof p.bulk.currency !== 'string' || !isNum(p.bulk.cny_per_unit) || p.bulk.cny_per_unit <= 0) e.push('bulk 需要 currency 与 cny_per_unit（> 0）');
  return e;
}

// ───────── 文本 ─────────

const stem = (w: string) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);

/** 归一：小写、去标点（保留 & - + ' 与数字中的小数点）、按规则包纠错，再做简单词干（去复数 s）。 */
export function normalizeTerm(raw: string, pack: Pick<RulePack, 'normalize'>): string {
  const toks = raw
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}&\-+'. ]+/gu, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean)
    .map((w) => pack.normalize[w] ?? w);
  return toks.join(' ');
}
const stemmed = (text: string) => text.split(' ').filter(Boolean).map(stem).join(' ');

/** 短语按整词匹配（两侧都按词干比较，"3 year" 能命中 "3 years old"）。 */
export function hasPhrase(stemText: string, phrase: string): boolean {
  const p = stemmed(phrase.toLowerCase().trim());
  return !!p && ` ${stemText} `.includes(` ${p} `);
}

export const isAsinTerm = (t: string) => /^b0[a-z0-9]{8}$/i.test(t.trim());

export interface Classified {
  intent: Exclude<Intent, 'root'>;
  preNeg: { group: string; label: string; word: string } | null;
}

/** 互斥意图路由：关联 ASIN → 前置否定 → 自有品牌 → 竞品 → 节日礼物 → 边缘适龄 → 黄金适龄 → 高相关属性 → 核心泛词。 */
export function classify(term: string, pack: RulePack): Classified {
  if (isAsinTerm(term)) return { intent: 'asin', preNeg: null };
  const s = stemmed(term);
  const hit = (ws: string[]) => ws.find((w) => hasPhrase(s, w));
  for (const [group, g] of Object.entries(pack.pre_negatives)) {
    const w = hit(g.words);
    if (w) return { intent: 'preneg', preNeg: { group, label: g.label, word: w } };
  }
  if (hit(pack.brand_words)) return { intent: 'brand', preNeg: null };
  if (hit(pack.competitor_words)) return { intent: 'competitor', preNeg: null };
  if (hit(pack.gift_words)) return { intent: 'gift', preNeg: null };
  if (hit(pack.edge_age)) return { intent: 'edge', preNeg: null };
  if (hit(pack.golden_age)) return { intent: 'golden', preNeg: null };
  if (hit(pack.attribute_words)) return { intent: 'attribute', preNeg: null };
  return { intent: 'core', preNeg: null };
}

export interface Tag {
  l1: string;
  l2: string;
  l3: string;
}
/** 多标签打标（搜索词分组台）：命中的全部标签；都不命中 → 未归类。 */
export function tagsOf(term: string, pack: RulePack, compiled?: RegExp[]): Tag[] {
  const res = compiled ?? pack.taxonomy.map((t) => new RegExp(t.pattern, 'i'));
  const out: Tag[] = [];
  const seen = new Set<string>();
  pack.taxonomy.forEach((t, i) => {
    const k = `${t.l1}/${t.l2}/${t.l3}`;
    if (!seen.has(k) && res[i].test(term)) {
      seen.add(k);
      out.push({ l1: t.l1, l2: t.l2, l3: t.l3 });
    }
  });
  return out.length ? out : [{ l1: '未归类', l2: '其他', l3: '其他' }];
}

/** 1-Gram 与相邻 2-Gram 词根（去停用词、去复数）。 */
export function grams(term: string, stop: Set<string>): string[] {
  const toks = term.split(' ').filter((w) => w && !stop.has(w)).map(stem);
  const out = new Set<string>(toks);
  for (let i = 0; i + 1 < toks.length; i++) out.add(`${toks[i]} ${toks[i + 1]}`);
  return [...out];
}

// ───────── 聚合与决策 ─────────

export interface SourceRow {
  campaign: string;
  adGroup: string;
  targeting: string;
  matchType: string;
  searchTerm: string;
  impressions: number;
  clicks: number;
  spend: number;
  sales: number;
  orders: number;
}
export interface TermAgg {
  term: string;
  display: string;
  impressions: number;
  clicks: number;
  spend: number;
  sales: number;
  orders: number;
  sources: { campaign: string; adGroup: string; targeting: string; matchType: string }[];
}

/** 广告活动名称中的舱位（C1–C6）。 */
const cabinIn = (campaign: string) => /(?:^|[^A-Za-z0-9])(C[1-6])(?![0-9])/.exec(campaign)?.[1] ?? null;
const MATCH_ALIASES: Record<string, Match | 'AUTO'> = { exact: 'EXACT', 精准: 'EXACT', phrase: 'PHRASE', 词组: 'PHRASE', broad: 'BROAD', 广泛: 'BROAD' };
export function matchOf(m: string): Match | 'AUTO' {
  const k = m.trim().toLowerCase();
  return MATCH_ALIASES[k] ?? (/asin|product|商品/.test(k) ? 'ASIN' : 'AUTO');
}

export function aggregate(rows: SourceRow[], pack: RulePack): TermAgg[] {
  const m = new Map<string, TermAgg & { names: Map<string, number> }>();
  for (const r of rows) {
    const term = normalizeTerm(r.searchTerm, pack);
    if (!term || term === '*') continue;
    let a = m.get(term);
    if (!a) m.set(term, (a = { term, display: r.searchTerm.trim(), impressions: 0, clicks: 0, spend: 0, sales: 0, orders: 0, sources: [], names: new Map() }));
    a.impressions += r.impressions;
    a.clicks += r.clicks;
    a.spend += r.spend;
    a.sales += r.sales;
    a.orders += r.orders;
    a.names.set(r.searchTerm.trim(), (a.names.get(r.searchTerm.trim()) ?? 0) + r.clicks + 1);
    if (!a.sources.some((s) => s.campaign === r.campaign && s.adGroup === r.adGroup && s.targeting === r.targeting && s.matchType === r.matchType))
      a.sources.push({ campaign: r.campaign, adGroup: r.adGroup, targeting: r.targeting, matchType: r.matchType });
  }
  return [...m.values()].map(({ names, ...a }) => ({ ...a, display: [...names.entries()].sort((x, y) => y[1] - x[1])[0][0] }));
}

export interface DecideContext {
  pack: RulePack;
  prior: Pick<Prior, 'mu' | 'nu'>;
  /** 已乘季节系数的目标 ACOS */
  target: number;
  mode: SeasonMode;
  adPack: Pack;
  /** 父 ASIN 平均客单（无成交词用它估算收缩 ACOS） */
  aov: number;
}
export interface Decision {
  intent: Classified['intent'];
  preNeg: Classified['preNeg'];
  cvr: number | null;
  scvr: number;
  wlo: number;
  whi: number;
  acos: number | null;
  acosS: number | null;
  cpc: number | null;
  action: Action;
  cabin: string | null;
  match: Match | null;
  bid: number | null;
  multiplier: number | null;
  reasons: string[];
  flags: string[];
  /** 收割后需要在原来源投放里精准否定、避免自我抢流的广告组 */
  isolate: { campaign: string; adGroup: string }[];
}

const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`;
const yuan = (x: number) => `¥${x.toFixed(0)}`;
const CABIN_OF: Partial<Record<Classified['intent'], string>> = { brand: 'C1', competitor: 'C4', edge: 'C4', gift: 'C5', asin: 'C6' };

/**
 * 单词决策（批处理引擎 Pass 3 + 结构分析台 M4 的统计护栏）。规则按顺序取第一条命中：
 *   1 前置否定 → 词组否定；2 关联 ASIN → 达标收割到 C6 / 零单否定商品 / 不动；
 *   3 零单花费 ≥ 门槛：3/n < 先验 μ 才精准否定，否则先降价；4 点击成熟且 Wilson 上限 < 0.6μ → 实锤低效，精准否定；
 *   5 自有品牌 → C1 精准；6 竞品 → C4 独立控价（修正原工具竞品落入泛词分支的缺陷）；7 边缘适龄 → C4 词组；
 *   8 节日礼物 → C5（季节允许才扩）；9 黄金适龄 / 高相关属性 → 达标 C2 精准，单量过半门槛进 C3 词组；10 核心泛词 → 达标 C2 精准，高峰期单量过半门槛进 C4 宽泛。
 * 晋升精准还需点击 ≥ 成熟样本的一半；伪星词（原始 CVR ≥ 1.5μ 但点击未成熟、收缩后 < 1.2μ）不收割。
 * 已在目标舱位按同一匹配方式投放的词改为出价调整；出价调整只对本身是精准投放词的搜索词，其余观察（竞品 / 边缘适龄收进 C4 单独出价）。
 */
export function decide(t: TermAgg, c: DecideContext): Decision {
  const { pack, prior, target: T, mode, adPack } = c;
  const th = pack.thresholds;
  const C = th.min_clicks_mature;
  const cls = classify(t.term, pack);
  const cvr = t.clicks > 0 ? t.orders / t.clicks : null;
  const scvr = shrink(t.orders, t.clicks, prior);
  const [wlo, whi] = wilson(t.orders, t.clicks);
  const cpc = t.clicks > 0 ? t.spend / t.clicks : null;
  const aov = t.orders > 0 ? t.sales / t.orders : c.aov;
  const acos = t.sales > 0 ? t.spend / t.sales : null;
  const acosS = cpc != null && scvr > 0 && aov > 0 ? cpc / (scvr * aov) : null;
  const zs = th.zero_order_spend * mode.neg;
  const reasons: string[] = [];
  const flags: string[] = [];
  const mu = prior.mu;
  const pseudo = cvr != null && cvr >= 1.5 * mu && t.clicks < C && scvr < 1.2 * mu;
  if (pseudo) flags.push('伪星词');
  if (t.clicks >= C && whi < 0.6 * mu) flags.push('实锤低效');
  const d: Decision = { intent: cls.intent, preNeg: cls.preNeg, cvr, scvr, wlo, whi, acos, acosS, cpc, action: 'HOLD', cabin: null, match: null, bid: null, multiplier: null, reasons, flags, isolate: [] };
  const sCvrTxt = `收缩 CVR ${pct(scvr)}（先验 ${pct(mu)}，ν ${prior.nu.toFixed(0)}）`;

  const bidFor = (base: number | null) => {
    const b = base ?? th.cpc_floor;
    const m = acosS != null ? bidMultiplier(T, acosS, t.clicks, adPack, mode.bid) : { multiplier: Math.max(1 - adPack.step, 0.65), conf: 0, raw: 0.65, clamped: false };
    return { bid: Math.max(th.cpc_floor, b * m.multiplier), multiplier: m.multiplier };
  };
  const already = (cabin: string, match: Match) =>
    t.sources.find((s) => cabinIn(s.campaign) === cabin && matchOf(s.matchType) === match && (match === 'ASIN' ? s.targeting.toLowerCase().includes(t.term) : normalizeTerm(s.targeting, pack) === t.term));
  const harvest = (cabin: string, match: Match, why: string): void => {
    if (pseudo) {
      reasons.push(`伪星词：原始 CVR ${pct(cvr!)} 但点击 ${t.clicks} < ${C}，${sCvrTxt}，暂不收割`);
      return;
    }
    if (already(cabin, match)) return bid(`已在 ${cabin} ${match} 投放`);
    d.action = 'HARVEST';
    d.cabin = cabin;
    d.match = match;
    const b = bidFor(cpc);
    d.bid = b.bid;
    d.multiplier = b.multiplier;
    reasons.push(why);
    d.isolate = t.sources.filter((s) => !(cabinIn(s.campaign) === cabin && matchOf(s.matchType) === match)).map((s) => ({ campaign: s.campaign, adGroup: s.adGroup }));
    if (d.isolate.length && match !== 'BROAD') reasons.push(`在原来源 ${d.isolate.length} 个广告组精准否定，避免自我抢流`);
  };
  /** 调价只对“本身就是精准投放词”的搜索词；未单独投放的竞品 / 边缘适龄词收进 C4 独立控价，其余观察。 */
  function bid(prefix: string): void {
    const pre = prefix ? prefix + '；' : '';
    if (t.clicks < C) {
      reasons.push(`${pre}数据积累中：点击 ${t.clicks} < ${C}`);
      return;
    }
    const src = t.sources.find((s) => matchOf(s.matchType) === 'EXACT' && normalizeTerm(s.targeting, pack) === t.term);
    if (!src) {
      if (cls.intent === 'competitor' || cls.intent === 'edge') {
        const m = t.sources.find((s) => cabinIn(s.campaign) === 'C4');
        if (!m) return harvest('C4', cls.intent === 'edge' ? 'PHRASE' : 'EXACT', `${pre}从原来源隔离，进 C4 单独出价（收缩 ACOS ${acosS != null ? pct(acosS) : '—'} vs 目标 ${pct(T)}）`);
      }
      reasons.push(`${pre}未单独投放，无法单独调价：观察（收缩 ACOS ${acosS != null ? pct(acosS) : '—'} vs 目标 ${pct(T)}）`);
      return;
    }
    const b = bidFor(cpc);
    if (Math.abs(b.multiplier - 1) < 0.05) {
      reasons.push(`${prefix ? prefix + '；' : ''}出价合适：收缩 ACOS ${acosS != null ? pct(acosS) : '—'} 接近目标 ${pct(T)}`);
      return;
    }
    d.action = 'BID';
    d.bid = b.bid;
    d.multiplier = b.multiplier;
    d.cabin = cabinIn(src.campaign);
    d.match = 'EXACT';
    reasons.push(`${prefix ? prefix + '；' : ''}收缩 ACOS ${acosS != null ? pct(acosS) : '—'} vs 目标 ${pct(T)} → 出价 × ${b.multiplier.toFixed(2)}（护栏 ±${pct(adPack.step, 0)}）`);
  }

  // 1 前置否定
  if (cls.intent === 'preneg') {
    d.action = 'NEG_PHRASE';
    d.match = 'PHRASE';
    reasons.push(`命中前置否定库「${cls.preNeg!.label}」：${cls.preNeg!.word}`);
    return d;
  }
  // 2 关联 ASIN
  if (cls.intent === 'asin') {
    if (t.orders >= th.product_min_orders && acosS != null && acosS <= 1.25 * T) harvest('C6', 'ASIN', `关联 ASIN 有 ${t.orders} 单、收缩 ACOS ${pct(acosS)} ≤ 1.25 × 目标 → C6 商品定位`);
    else if (t.orders === 0 && t.spend >= zs) {
      d.action = 'NEG_PRODUCT';
      d.match = 'ASIN';
      reasons.push(`关联 ASIN 零单花费 ${yuan(t.spend)} ≥ ${yuan(zs)} → 否定商品定位`);
    } else reasons.push('关联 ASIN 未达标：观察');
    return d;
  }
  // 3 零单止损（品牌词除外）
  if (cls.intent !== 'brand' && t.orders === 0 && t.spend >= zs) {
    const upper = t.clicks > 0 ? 3 / t.clicks : 1;
    if (upper < mu) {
      d.action = 'NEG_EXACT';
      d.match = 'EXACT';
      reasons.push(`零单花费 ${yuan(t.spend)} ≥ 门槛 ${yuan(zs)}，且 ${t.clicks} 次点击零单的 CVR 上限 3/n = ${pct(upper)} < 先验 ${pct(mu)}`);
      return d;
    }
    flags.push('观察名单');
    const why = `零单花费 ${yuan(t.spend)} ≥ ${yuan(zs)}，但点击只有 ${t.clicks}（3/n = ${pct(upper)} ≥ 先验 ${pct(mu)}），样本不足以否定`;
    const src = t.sources.find((s) => matchOf(s.matchType) === 'EXACT' && normalizeTerm(s.targeting, pack) === t.term);
    if (src) {
      const b = Math.max(th.cpc_floor, (cpc ?? th.cpc_floor) * Math.max(1 - adPack.step, 0.65));
      d.action = 'BID';
      d.bid = b;
      d.multiplier = b / (cpc ?? b);
      d.cabin = cabinIn(src.campaign);
      d.match = 'EXACT';
      reasons.push(`${why}，先降价`);
    } else reasons.push(`${why}；进观察名单，下期仍零单即否定`);
    return d;
  }
  // 4 实锤低效
  if (cls.intent !== 'brand' && flags.includes('实锤低效')) {
    d.action = 'NEG_EXACT';
    d.match = 'EXACT';
    reasons.push(`实锤低效：点击 ${t.clicks} ≥ ${C}，Wilson 上限 ${pct(whi)} < 0.6 × 先验 ${pct(mu)}`);
    return d;
  }
  const ok = (k: number) => acosS != null && acosS <= k * T;
  // 词组 / 宽泛收割的最低单量：精准晋升门槛的一半（向上取整），避免一单长尾就建词
  const phraseMin = Math.ceil(th.exact_min_orders / 2);
  // 晋升精准还要点击过半成熟样本（大数定律前置）
  const exactClicks = Math.ceil(C / 2);
  switch (cls.intent) {
    case 'brand':
      harvest('C1', 'EXACT', '自有品牌词 → C1 品牌防御精准');
      if (d.action === 'HOLD' && !reasons.length) reasons.push('品牌词观察');
      break;
    case 'competitor':
      if (t.orders >= th.exact_min_orders && t.clicks >= exactClicks && ok(1)) harvest('C4', 'EXACT', `竞品词有 ${t.orders} 单且收缩 ACOS ${pct(acosS!)} ≤ 目标 → C4 独立控价精准`);
      else bid('竞品词独立控价（C4）');
      break;
    case 'edge':
      if (t.orders >= phraseMin && ok(1.05) && scvr >= mu) harvest('C4', 'PHRASE', `边缘适龄词收缩 ACOS ${pct(acosS!)} ≤ 1.05 × 目标且 ${sCvrTxt} → C4 词组独立控价`);
      else bid('边缘适龄词不进主词组');
      break;
    case 'gift':
      if (!mode.allow_gift) bid(`${mode.name}不扩礼物词`);
      else if (t.orders >= phraseMin && ok(1.25)) harvest('C5', mode.allow_broad ? 'BROAD' : 'PHRASE', `${mode.name}礼物场景词有单、收缩 ACOS ${pct(acosS!)} ≤ 1.25 × 目标 → C5 脉冲`);
      else bid('礼物词未达标');
      break;
    case 'golden':
    case 'attribute':
      if (t.orders >= th.exact_min_orders && t.clicks >= exactClicks && ok(1.25)) harvest('C2', 'EXACT', `${INTENTS[cls.intent]}词 ${t.orders} 单 ≥ ${th.exact_min_orders}、收缩 ACOS ${pct(acosS!)} ≤ 1.25 × 目标 → C2 精准`);
      else if (t.orders >= phraseMin && ok(1.25)) harvest('C3', 'PHRASE', `${INTENTS[cls.intent]}词 ${t.orders} 单 ≥ ${phraseMin}、收缩 ACOS ${pct(acosS!)} ≤ 1.25 × 目标 → C3 受控词组`);
      else bid('');
      break;
    default:
      if (t.orders >= th.exact_min_orders && t.clicks >= exactClicks && ok(1)) harvest('C2', 'EXACT', `核心泛词 ${t.orders} 单 ≥ ${th.exact_min_orders}、收缩 ACOS ${pct(acosS!)} ≤ 目标 → C2 精准`);
      else if (t.orders >= phraseMin && mode.allow_broad && ok(1.25)) harvest('C4', 'BROAD', `${mode.name}核心泛词 ${t.orders} 单 → C4 宽泛脉冲`);
      else bid('');
  }
  if (d.action === 'HOLD' && !d.cabin) d.cabin = CABIN_OF[cls.intent] ?? null;
  return d;
}

export interface RootStat {
  root: string;
  n: 1 | 2;
  terms: number;
  clicks: number;
  spend: number;
  sales: number;
  orders: number;
  verdict: 'neg' | 'tighten' | 'expand' | null;
  protected: boolean;
  reason: string | null;
}

/** N-Gram 词根（批处理引擎第二层）：零单烧钱连坐否定（受保护词根除外，且须 3/n < μ）、高亏收口、黄金扩量（受保护的品牌 / 类目词根不判）。 */
export function roots(terms: TermAgg[], pack: RulePack, target: number, mode: SeasonMode, mu: number): RootStat[] {
  const stop = new Set(pack.stopwords);
  const prot = new Set<string>();
  for (const w of [...pack.brand_words, ...pack.category_roots]) for (const g of grams(normalizeTerm(w, pack), stop)) prot.add(g);
  const m = new Map<string, RootStat>();
  for (const t of terms) {
    if (isAsinTerm(t.term)) continue;
    for (const g of grams(t.term, stop)) {
      let r = m.get(g);
      if (!r) m.set(g, (r = { root: g, n: g.includes(' ') ? 2 : 1, terms: 0, clicks: 0, spend: 0, sales: 0, orders: 0, verdict: null, protected: prot.has(g), reason: null }));
      r.terms++;
      r.clicks += t.clicks;
      r.spend += t.spend;
      r.sales += t.sales;
      r.orders += t.orders;
    }
  }
  const th = pack.thresholds;
  const out = [...m.values()].filter((r) => r.terms >= 2);
  for (const r of out) {
    const acos = r.sales > 0 ? r.spend / r.sales : null;
    if (r.orders === 0 && r.spend >= th.root_neg_spend * mode.neg && r.clicks >= th.root_min_clicks) {
      if (r.protected) r.reason = '零单烧钱，但属于品牌 / 类目核心词根，受保护不连坐';
      else if (3 / r.clicks >= mu) r.reason = `零单烧钱，但 3/n = ${pct(3 / r.clicks)} ≥ 先验 ${pct(mu)}，样本不足`;
      else {
        r.verdict = 'neg';
        r.reason = `${r.terms} 个词零单共花费 ${yuan(r.spend)} ≥ ${yuan(th.root_neg_spend * mode.neg)} → 词根词组否定`;
      }
    } else if (r.protected) {
      continue;
    } else if (r.orders > 0 && acos != null && acos > 2 * target && r.clicks >= 25) {
      r.verdict = 'tighten';
      r.reason = `ACOS ${pct(acos)} > 2 × 目标：收口`;
    } else if (r.orders >= th.exact_min_orders && acos != null && acos <= 1.15 * target) {
      r.verdict = 'expand';
      r.reason = `ACOS ${pct(acos)} ≤ 1.15 × 目标：黄金扩量词根`;
    }
  }
  // 2-Gram 与其组成的 1-Gram 覆盖同一批词时，只否定更具体的 2-Gram（词组否定越短，误伤越大）
  for (const r of out.filter((x) => x.verdict === 'neg' && x.n === 1)) {
    const wider = out.find((x) => x.verdict === 'neg' && x.n === 2 && x.root.split(' ').includes(r.root) && x.terms === r.terms && Math.abs(x.spend - r.spend) < 0.01);
    if (wider) {
      r.verdict = null;
      r.reason = `与 2-Gram「${wider.root}」覆盖同一批词，只否定更具体的 2-Gram`;
    }
  }
  return out.sort((a, b) => b.spend - a.spend);
}

export interface DiffRow {
  term: string;
  kind: 'new' | 'surging' | 'degraded';
  prev: { clicks: number; spend: number; orders: number } | null;
  cur: { clicks: number; spend: number; orders: number };
}
/** 跨期 Diff：新涌入（上期点击 < 3、本期 ≥ 10）、放量黑马（单量 ≥ 1.5 倍且多 3 单以上、CPA 不劣于 1.1 倍）、恶化（上期 ≥ 3 单，本期零单或 CPA 劣化 25% 以上，花费达门槛）。 */
export function diff(cur: TermAgg[], prev: TermAgg[], degradeSpend: number): DiffRow[] {
  const pm = new Map(prev.map((p) => [p.term, p]));
  const out: DiffRow[] = [];
  const v = (a: TermAgg) => ({ clicks: a.clicks, spend: Math.round(a.spend * 100) / 100, orders: a.orders });
  for (const b of cur) {
    const a = pm.get(b.term);
    if ((!a || a.clicks < 3) && b.clicks >= 10) out.push({ term: b.term, kind: 'new', prev: a ? v(a) : null, cur: v(b) });
    if (!a) continue;
    const cpaA = a.orders > 0 ? a.spend / a.orders : null;
    const cpaB = b.orders > 0 ? b.spend / b.orders : null;
    if (a.orders > 0 && b.orders >= a.orders * 1.5 && b.orders - a.orders >= 3 && cpaB != null && cpaA != null && cpaB <= cpaA * 1.1) out.push({ term: b.term, kind: 'surging', prev: v(a), cur: v(b) });
    else if (a.orders >= 3 && b.spend >= degradeSpend && (b.orders === 0 || (cpaA != null && cpaB != null && cpaB > cpaA * 1.25))) out.push({ term: b.term, kind: 'degraded', prev: v(a), cur: v(b) });
  }
  return out;
}

/** 规则包选择：父 ASIN 命中优先，其次品类；都不命中用内置缺省。 */
export function pickPack<T extends { params: RulePack }>(packs: T[], parent: string, category: string | null): T | null {
  return packs.find((p) => p.params.scope.parents.includes(parent)) ?? (category ? packs.find((p) => p.params.scope.categories.includes(category)) : undefined) ?? null;
}
