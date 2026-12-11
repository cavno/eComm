import { DbService } from '../db/db.service';
import { Cond, validateCond } from './expr';
import { RuleSubjectRegistry } from './rules.registry';

/** 规则集配置类型：规则走配置治理（草稿 → 校验 → 提交 → 审批 → 生效；回滚 = 复制旧版本重新发布）。 */
export const RULE_SET = 'rule_set';
export const RULE_MODES = ['auto', 'review', 'suggest'] as const;
export type RuleMode = (typeof RULE_MODES)[number];
export const MODE_NAMES: Record<RuleMode, string> = { auto: '自动', review: '审核', suggest: '仅建议' };
const CODE_RE = /^[A-Z][A-Z0-9_-]{1,31}$/;
const MAX_RULES = 50;
const MAX_WINDOW = 90;
const MAX_EVAL = 90;

export interface RuleOutcome {
  /** 观察指标（命中对象在其后 eval_days 天的变化） */
  metric: string;
  /** 期望方向：down 期望下降（如 ACOS），up 期望上升（如 ROAS） */
  direction: 'down' | 'up';
  eval_days: number;
  /** 辅助观察指标（只报告双重差分，不参与结论） */
  also?: string[];
}

export interface RuleDef {
  code: string;
  name: string;
  subject: string;
  window_days: number;
  when: Cond;
  action: { type: string; label: string; params?: Record<string, number | string> };
  mode: RuleMode;
  /** 关联的假设参数（假设参数表编码） */
  hypothesis?: string | null;
  /** 对照组留出比例（0 – 0.5）：命中对象按确定性哈希留出，不给建议，只观察 */
  control_ratio: number;
  outcome?: RuleOutcome | null;
  /** 条件中 { p: 名称 } 引用的参数 */
  params: Record<string, number>;
}

export interface RuleSetParams {
  rules: RuleDef[];
}

/**
 * 校验器：对象类型已登记、指标存在、条件为安全表达式、参数为数值、关联假设存在；
 * 自动模式只允许关联“已支持”的假设（未经检验的经验参数不能自动执行）。
 */
export function ruleSetValidator(registry: RuleSubjectRegistry, db: DbService) {
  return async (raw: unknown): Promise<string[]> => {
    const errs: string[] = [];
    const p = raw as RuleSetParams;
    if (!p || typeof p !== 'object' || !Array.isArray(p.rules)) return ['参数应为 { rules: [...] }'];
    if (!p.rules.length) return ['至少一条规则'];
    if (p.rules.length > MAX_RULES) errs.push(`规则不超过 ${MAX_RULES} 条`);
    const hyps = new Map(
      (await db.query<{ code: string; status: string }>(`SELECT code, status FROM platform_rules.hypotheses`)).map((h) => [h.code, h.status]),
    );
    const seen = new Set<string>();
    p.rules.forEach((r, i) => {
      const at = `rules[${i}]${r && typeof r === 'object' && r.code ? `（${r.code}）` : ''}`;
      if (!r || typeof r !== 'object') return errs.push(`${at}：应为对象`);
      if (typeof r.code !== 'string' || !CODE_RE.test(r.code)) errs.push(`${at}：code 应为大写字母开头的 2–32 位编码`);
      else if (seen.has(r.code)) errs.push(`${at}：code 重复`);
      else seen.add(r.code);
      if (typeof r.name !== 'string' || !r.name.trim()) errs.push(`${at}：缺少名称`);
      const src = registry.get(r.subject);
      if (!src) errs.push(`${at}：未登记的对象类型 ${String(r.subject)}（可用：${registry.list().map((s) => s.code).join(' / ') || '无'}）`);
      if (!Number.isInteger(r.window_days) || r.window_days < 1 || r.window_days > MAX_WINDOW) errs.push(`${at}：window_days 应为 1–${MAX_WINDOW} 的整数`);
      const params = r.params && typeof r.params === 'object' && !Array.isArray(r.params) ? r.params : null;
      if (!params) errs.push(`${at}：params 应为对象（无参数时填 {}）`);
      else for (const [k, v] of Object.entries(params)) if (typeof v !== 'number' || !Number.isFinite(v)) errs.push(`${at}：参数 ${k} 应为数值`);
      if (src) errs.push(...validateCond(r.when, new Set(Object.keys(src.metrics)), params ?? {}, `${at}.when`));
      if (!r.action || typeof r.action !== 'object' || typeof r.action.type !== 'string' || !r.action.type || typeof r.action.label !== 'string' || !r.action.label)
        errs.push(`${at}：action 需要 type 与 label`);
      if (!RULE_MODES.includes(r.mode)) errs.push(`${at}：mode 应为 ${RULE_MODES.join(' / ')}`);
      if (typeof r.control_ratio !== 'number' || r.control_ratio < 0 || r.control_ratio > 0.5) errs.push(`${at}：control_ratio 应在 0 – 0.5`);
      if (r.hypothesis != null && r.hypothesis !== '') {
        if (!hyps.has(r.hypothesis)) errs.push(`${at}：假设 ${r.hypothesis} 不在假设参数表中`);
        else if (r.mode === 'auto' && hyps.get(r.hypothesis) !== 'supported') errs.push(`${at}：自动模式要求关联假设已被检验“支持”（当前 ${hyps.get(r.hypothesis)}）`);
      } else if (r.mode === 'auto') errs.push(`${at}：自动模式必须关联已检验“支持”的假设`);
      if (r.outcome != null) {
        const o = r.outcome;
        if (!src || !(o.metric in src.metrics)) errs.push(`${at}：outcome.metric 不是该对象的指标`);
        if (o.direction !== 'down' && o.direction !== 'up') errs.push(`${at}：outcome.direction 应为 down / up`);
        if (!Number.isInteger(o.eval_days) || o.eval_days < 1 || o.eval_days > MAX_EVAL) errs.push(`${at}：outcome.eval_days 应为 1–${MAX_EVAL} 的整数`);
        else if (o.eval_days !== r.window_days) errs.push(`${at}：观察期 eval_days 应与窗口 window_days 等长（总量指标才可比）`);
        if (o.also != null && (!Array.isArray(o.also) || o.also.some((m) => !src || !(m in src.metrics)))) errs.push(`${at}：outcome.also 含未知指标`);
      }
      if (r.control_ratio > 0 && !r.outcome) errs.push(`${at}：留出对照组时需要 outcome（否则对照组没有意义）`);
    });
    return errs;
  };
}

/** Demo 规则集 ADS-RULES（参数取自假设参数表的当前值；均为审核 / 仅建议模式，假设未检验前不允许自动）。 */
export const DEMO_ADS_RULE_SET: RuleSetParams = {
  rules: [
    {
      code: 'ADS-BREAKER',
      name: '广告熔断：点击充足仍不转化',
      subject: 'ad_msku',
      window_days: 14,
      when: { all: [{ left: { m: 'clicks' }, op: '>=', right: { p: 'min_clicks' } }, { left: { m: 'cvr' }, op: '<', right: { mul: [{ m: 'parent_cvr' }, { p: 'cvr_ratio' }] } }] },
      action: { type: 'pause', label: '暂停该投放，转 Listing 诊断（主图 / 价格 / 评论）' },
      mode: 'review',
      hypothesis: 'HYP-ADS-BREAKER',
      control_ratio: 0.2,
      outcome: { metric: 'acos', direction: 'down', eval_days: 14, also: ['spend', 'sales'] },
      params: { min_clicks: 150, cvr_ratio: 0.6 },
    },
    {
      code: 'ADS-BIDDOWN',
      name: 'ACOS 超标降价',
      subject: 'ad_msku',
      window_days: 14,
      when: { all: [{ left: { m: 'acos' }, op: '>', right: { p: 'max_acos' } }, { left: { m: 'clicks' }, op: '>=', right: { p: 'min_clicks' } }] },
      action: { type: 'bid', label: '出价下调 15%', params: { bid_change: -0.15 } },
      mode: 'suggest',
      hypothesis: 'HYP-ADS-BIDDOWN',
      control_ratio: 0.2,
      outcome: { metric: 'acos', direction: 'down', eval_days: 14, also: ['spend', 'sales'] },
      params: { max_acos: 0.35, min_clicks: 30 },
    },
    {
      code: 'ADS-BIDUP',
      name: '高回报加价',
      subject: 'ad_msku',
      window_days: 14,
      when: { all: [{ left: { m: 'roas' }, op: '>=', right: { p: 'min_roas' } }, { left: { m: 'clicks' }, op: '>=', right: { p: 'min_clicks' } }] },
      action: { type: 'bid', label: '出价上调 10%', params: { bid_change: 0.1 } },
      mode: 'suggest',
      hypothesis: null,
      control_ratio: 0,
      outcome: null,
      params: { min_roas: 4.8, min_clicks: 100 },
    },
  ],
};
