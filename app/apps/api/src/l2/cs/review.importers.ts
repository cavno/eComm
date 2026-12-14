import { emptyIssues, Importer, ParsedRow, ParseResult } from '../../platform/ingest/importer';
import { fnv1a64 } from '../../platform/ingest/normalize';
import { Cell, unflattenJson } from '../../platform/ingest/parse';

/**
 * Review 主题（SP-API Customer Feedback API v2024-06-01）。接口返回 JSON，导入中心把 .json 展开为“路径, 值”，这里还原成对象再解析。
 * 一个文件可以是单个响应、响应数组，或带 payload 外壳；按 子 ASIN × 站点 × 快照日（dateRange 截止日）落库。
 * 只有美、英、法、意、德、西、日站，每周刷新、只有英文。批次标签可留空，或填快照日 YYYY-MM-DD 覆盖响应里的日期。
 */

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const s = (v: unknown) => (v == null ? '' : String(v).trim());
const num = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
};
const int = (v: unknown) => {
  const n = num(v);
  return n == null ? null : Math.round(n);
};
const isoDay = (v: unknown) => {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s(v));
  return m ? m[1] : null;
};
const fail = (fatal: string): ParseResult => ({ fatal, rows: [], issues: emptyIssues(), periods: [], scopes: [] });
const labelDay = (label: string) => (/^\d{4}-\d{2}-\d{2}$/.test((label ?? '').trim()) ? label.trim() : null);

/** 文件 → 响应对象列表（单个 / 数组 / payload 外壳）。 */
function responses(aoa: Cell[][], key: string): Obj[] | string {
  const hasPath = aoa.some((r) => typeof r?.[0] === 'string' && (r[0] as string).startsWith('$'));
  if (!hasPath) return '请上传接口返回的 .json 原文件';
  const root = unflattenJson(aoa);
  const list = (Array.isArray(root) ? root : [root]).map((x) => (obj(x)[key] == null && obj(obj(x).payload)[key] != null ? obj(obj(x).payload) : obj(x)));
  const ok = list.filter((x) => s(x.asin) && x[key] != null);
  return ok.length ? ok : `文件里没有 ${key}，请确认是 Customer Feedback API 的响应`;
}

function finish(rows: ParsedRow[], warnings: string[]): ParseResult {
  const issues = emptyIssues();
  const seen = new Set<string>();
  const out = rows.filter((r) => {
    if (seen.has(r.fp)) {
      issues.fileDuplicates++;
      return false;
    }
    seen.add(r.fp);
    return true;
  });
  issues.warnings.push(...warnings);
  return { rows: out, issues, periods: [...new Set(out.map((r) => r.period))].sort(), scopes: [...new Set(out.map((r) => r.scope))] };
}

export const reviewTopicsImporter: Importer = {
  code: 'sp_review_topics',
  name: 'Review 主题（亚马逊）',
  module: 'l2_cs',
  table: 'l2_cs.review_topics',
  description:
    'Customer Feedback API getItemReviewTopics 的 JSON 响应（按子 ASIN × 站点）：正 / 负面各前 10 个主题的提及数、提及占比、对星级的影响，父 ASIN 与类目节点对照，子主题与评论摘录。连接器每周自动拉取；手动导入上传 .json 原文件，可多个响应放在一个数组里',
  expectedHeaders: ['path', 'value'],
  requiredHeaders: ['path', 'value'],
  columns: [
    'snap_date', 'range_start', 'asin', 'marketplace', 'item_name', 'polarity', 'rank', 'topic', 'mentions', 'occurrence', 'star_impact',
    'parent_mentions', 'parent_occurrence', 'parent_star_impact', 'node_occurrence', 'node_star_impact', 'most_child_asin', 'most_child_mentions', 'snippets', 'subtopics',
  ],
  columnLabels: ['快照日', '统计起始', 'ASIN', '站点', '商品名', '正 / 负面', '排名', '主题', '提及数', '提及占比%', '星级影响', '父体提及数', '父体占比%', '父体星级影响', '类目占比%', '类目星级影响', '提及最多的子体', '其提及数', '评论摘录', '子主题'],
  labelMeaning: '快照日（可留空，默认取响应里统计区间的截止日）',
  parse(aoa, ctx) {
    const list = responses(aoa, 'topics');
    if (typeof list === 'string') return fail(list);
    const rows: ParsedRow[] = [];
    const warnings: string[] = [];
    for (const r of list) {
      const range = obj(r.dateRange);
      const snap = labelDay(ctx.label) ?? isoDay(range.endDate);
      if (!snap) {
        warnings.push(`${s(r.asin)} 没有统计区间截止日，已跳过（可在批次标签填快照日）`);
        continue;
      }
      const asin = s(r.asin);
      const mk = s(r.countryCode) || s(r.marketplaceId);
      for (const polarity of ['positive', 'negative'] as const) {
        arr(obj(r.topics)[`${polarity}Topics`]).forEach((t0, i) => {
          const t = obj(t0);
          const topic = s(t.topic);
          if (!topic) return;
          const a = obj(t.asinMetrics);
          const p = obj(t.parentAsinMetrics);
          const b = obj(t.browseNodeMetrics);
          const most = obj(obj(t.childAsinMetrics).mostMentions);
          const subs = arr(t.subtopics).map((x) => {
            const o = obj(x);
            const m = obj(o.metrics);
            return { subtopic: s(o.subtopic), mentions: int(m.numberOfMentions), occurrence: num(m.occurrencePercentage), snippets: arr(o.reviewSnippets).map(s).filter(Boolean) };
          });
          rows.push({
            fp: fnv1a64(['review_topic', asin, mk, snap, polarity, topic]),
            period: snap.slice(0, 7),
            scope: `${asin}@${mk}`,
            values: [
              snap, isoDay(range.startDate), asin, mk, s(r.itemName), polarity, i + 1, topic,
              int(a.numberOfMentions), num(a.occurrencePercentage), num(a.starRatingImpact),
              int(p.numberOfMentions), num(p.occurrencePercentage), num(p.starRatingImpact),
              num(obj(b.occurrencePercentage).allProducts), num(obj(b.starRatingImpact).allProducts),
              s(most.asin), int(most.numberOfMentions), arr(t.reviewSnippets).map(s).filter(Boolean).join('\n'), JSON.stringify(subs),
            ],
          });
        });
      }
    }
    if (!rows.length) return { ...finish([], warnings), fatal: warnings[0] ?? '响应里没有主题（Review 数量不足时亚马逊不返回主题）' };
    return finish(rows, warnings);
  },
};

export const reviewTrendsImporter: Importer = {
  code: 'sp_review_trends',
  name: 'Review 主题趋势（亚马逊）',
  module: 'l2_cs',
  table: 'l2_cs.review_trends',
  description:
    'Customer Feedback API getItemReviewTrends 的 JSON 响应（按子 ASIN × 站点）：正 / 负面主题近 6 个月每月的提及占比，含父 ASIN 与类目节点对照。连接器每周自动拉取；手动导入上传 .json 原文件',
  expectedHeaders: ['path', 'value'],
  requiredHeaders: ['path', 'value'],
  columns: ['snap_date', 'asin', 'marketplace', 'polarity', 'topic', 'month', 'occurrence', 'parent_occurrence', 'node_occurrence'],
  columnLabels: ['快照日', 'ASIN', '站点', '正 / 负面', '主题', '月份', '提及占比%', '父体占比%', '类目占比%'],
  labelMeaning: '快照日（可留空，默认取响应里统计区间的截止日）',
  parse(aoa, ctx) {
    const list = responses(aoa, 'reviewTrends');
    if (typeof list === 'string') return fail(list);
    const rows: ParsedRow[] = [];
    const warnings: string[] = [];
    for (const r of list) {
      const asin = s(r.asin);
      const mk = s(r.countryCode) || s(r.marketplaceId);
      const trends = obj(r.reviewTrends);
      const months = (['positive', 'negative'] as const).flatMap((pol) => arr(trends[`${pol}Topics`]).flatMap((t) => arr(obj(t).trendMetrics).map((m) => isoDay(obj(obj(m).dateRange).startDate))));
      const lastMonthEnd = (months.filter(Boolean) as string[]).sort().pop();
      const snap = labelDay(ctx.label) ?? isoDay(obj(r.dateRange).endDate) ?? lastMonthEnd ?? null;
      if (!snap) {
        warnings.push(`${asin} 没有日期，已跳过（可在批次标签填快照日）`);
        continue;
      }
      for (const polarity of ['positive', 'negative'] as const) {
        for (const t0 of arr(trends[`${polarity}Topics`])) {
          const t = obj(t0);
          const topic = s(t.topic);
          if (!topic) continue;
          for (const m0 of arr(t.trendMetrics)) {
            const m = obj(m0);
            const start = isoDay(obj(m.dateRange).startDate);
            if (!start) continue;
            const month = start.slice(0, 7);
            rows.push({
              fp: fnv1a64(['review_trend', asin, mk, snap, polarity, topic, month]),
              period: snap.slice(0, 7),
              scope: `${asin}@${mk}`,
              values: [snap, asin, mk, polarity, topic, month, num(obj(m.asinMetrics).occurrencePercentage), num(obj(m.parentAsinMetrics).occurrencePercentage), num(obj(obj(m.browseNodeMetrics).occurrencePercentage).allProducts)],
            });
          }
        }
      }
    }
    if (!rows.length) return { ...finish([], warnings), fatal: warnings[0] ?? '响应里没有趋势数据' };
    return finish(rows, warnings);
  },
};
