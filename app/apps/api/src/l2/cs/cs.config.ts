export const CS_SETTINGS = 'cs_settings';

/**
 * 客服参数：
 *   shop_agents       店铺 → 负责客服工号（客服考核按负责店铺取数；没有登记店铺的客服岗位人员按全部店铺取数，即团队口径）
 *   reply_hours       消息及时回复的时限（小时，亚马逊口径为 24）
 *   feedback_open_days 差评 / 中评多少天内未回复列入待办（亚马逊允许回复与申请移除的期限内）
 *   negative_max_rating 几星及以下算差评（缺省 2；3 星为中评）
 *   return_rate_alert  父 ASIN 月退货率警戒线
 *   reason_groups      退货原因归类：按原因代码 / 文字（不区分大小写）匹配，先命中先归；未命中归“其他”
 *   review_rise_pts    负面 Review 主题上升预警：父 ASIN 提及占比最近一个月比上月升高的百分点（缺省 5）
 */
export interface CsSettings {
  shop_agents: Record<string, string[]>;
  reply_hours: number;
  feedback_open_days: number;
  negative_max_rating: number;
  return_rate_alert: number;
  reason_groups: { group: string; patterns: string[]; quality?: boolean }[];
  review_rise_pts?: number;
}

export const DEFAULT_CS_SETTINGS: CsSettings = {
  shop_agents: {},
  reply_hours: 24,
  feedback_open_days: 60,
  negative_max_rating: 2,
  return_rate_alert: 0.08,
  review_rise_pts: 5,
  reason_groups: [
    { group: '质量问题', quality: true, patterns: ['DEFECTIVE', 'QUALITY', 'MISSING_PARTS', 'MISSING PARTS', 'DAMAGED_BY_MANUFACTURER', 'DOES NOT WORK', "DOESN'T WORK"] },
    { group: '与描述不符', patterns: ['NOT_AS_DESCRIBED', 'NOT AS DESCRIBED', 'SWITCHEROO', 'NOT_COMPATIBLE', 'PART_NOT_COMPATIBLE', 'WRONG ITEM WAS SENT', 'INACCURATE'] },
    { group: '物流与仓储', patterns: ['DAMAGED_BY_CARRIER', 'DAMAGED_BY_FC', 'MISSED_ESTIMATED_DELIVERY', 'NEVER_ARRIVED', 'UNDELIVERABLE', 'EXTRA_ITEM', 'DAMAGED'] },
    { group: '买家原因', patterns: ['UNWANTED', 'ORDERED_WRONG', 'FOUND_BETTER_PRICE', 'NO_REASON', 'UNAUTHORIZED', 'APPAREL_', 'NO LONGER NEEDED', 'BOUGHT BY MISTAKE'] },
  ],
};

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

export function validateCsSettings(raw: unknown): string[] {
  const p = (raw ?? {}) as Partial<CsSettings>;
  const e: string[] = [];
  if (!p.shop_agents || typeof p.shop_agents !== 'object' || Array.isArray(p.shop_agents)) e.push('shop_agents 应为 { 店铺编码: [工号, …] }');
  else for (const [shop, list] of Object.entries(p.shop_agents)) if (!Array.isArray(list) || list.some((x) => typeof x !== 'string' || !x.trim())) e.push(`shop_agents.${shop} 应为工号数组`);
  if (!isNum(p.reply_hours) || p.reply_hours <= 0 || p.reply_hours > 168) e.push('reply_hours 应在 (0, 168]');
  if (!Number.isInteger(p.feedback_open_days) || p.feedback_open_days! < 1 || p.feedback_open_days! > 365) e.push('feedback_open_days 应为 1–365 的整数');
  if (!Number.isInteger(p.negative_max_rating) || p.negative_max_rating! < 1 || p.negative_max_rating! > 3) e.push('negative_max_rating 应为 1–3 的整数');
  if (!isNum(p.return_rate_alert) || p.return_rate_alert <= 0 || p.return_rate_alert >= 1) e.push('return_rate_alert 应在 (0, 1)');
  if (p.review_rise_pts != null && (!isNum(p.review_rise_pts) || p.review_rise_pts <= 0 || p.review_rise_pts > 100)) e.push('review_rise_pts 应在 (0, 100] 个百分点');
  if (!Array.isArray(p.reason_groups) || p.reason_groups.some((g) => !g || typeof g.group !== 'string' || !g.group.trim() || !Array.isArray(g.patterns) || !g.patterns.length || g.patterns.some((x) => typeof x !== 'string' || !x)))
    e.push('reason_groups 应为 { group, patterns: [文字…], quality? } 列表');
  return e;
}

/** 退货原因 → 归类（先命中先归，未命中为“其他”）。 */
export function reasonGroup(reason: string, groups: CsSettings['reason_groups']): { group: string; quality: boolean } {
  const r = reason.toUpperCase();
  if (!r.trim()) return { group: '未填原因', quality: false };
  for (const g of groups) if (g.patterns.some((p) => r.includes(p.toUpperCase()))) return { group: g.group, quality: !!g.quality };
  return { group: '其他', quality: false };
}
