import type { PoolClient } from 'pg';
import { emptyIssues, Importer, ParsedRow, ParseResult } from '../../platform/ingest/importer';
import { fnv1a64 } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';
import { adsRecords } from '../ads/ads.api.importer';
import { convertBatchCurrency } from '../finance/fx';

const s = (v: unknown) => (v == null ? '' : String(v).trim());
const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : Number(s(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const day = (v: unknown) => /^(\d{4}-\d{2}-\d{2})/.exec(s(v))?.[1] ?? null;
const fail = (fatal: string): ParseResult => ({ fatal, rows: [], issues: emptyIssues(), periods: [], scopes: [''] });

/**
 * 匹配类型：关键词投放保留 EXACT / PHRASE / BROAD；表达式投放（TARGETING_EXPRESSION*）里含 asin 的记“ASIN”（商品投放），
 * 其余（close-match、loose-match、substitutes、complements、类目）记“自动”，与领星导出的写法一致，关键词作业按同一规则识别。
 */
export function matchTypeOf(matchType: string, targeting: string) {
  const m = matchType.toUpperCase();
  if (['EXACT', 'PHRASE', 'BROAD'].includes(m)) return m;
  return /asin/i.test(targeting) ? 'ASIN' : '自动';
}

/**
 * Amazon Ads API 商品推广搜索词报告（Reporting API v3 spSearchTerm，DAILY 或 SUMMARY，.json）。
 * 投放取 keyword（关键词投放）或 targeting（商品 / 自动投放），归因取 7 天（sales7d、purchases7d）。
 * 报告不带 SKU：MSKU 在导入后按同店铺、同广告活动 + 广告组在广告日报里花费最多的推广商品补上（先导入推广商品报告）。
 * 金额按结算对账参数的汇率从广告账户币种折成人民币。区间不能跨月。批次标签 = 店铺编码。
 */
export const adsSearchTermImporter: Importer = {
  code: 'ads_api_search_terms',
  name: '搜索词报告（Ads API）',
  module: 'l2_keywords',
  table: 'l2_keywords.search_terms',
  description:
    'Amazon Ads API v3 商品推广搜索词报告（spSearchTerm，.json，按日或按区间汇总）：广告活动 × 广告组 × 投放 × 客户搜索词的曝光、点击、花费、7 天销售额与订单。批次标签填店铺编码；MSKU 按广告日报里同一广告组的推广商品补上，金额折人民币',
  expectedHeaders: ['path', 'value'],
  requiredHeaders: ['path', 'value'],
  columns: [
    'report_from', 'report_to', 'shop', 'campaign', 'ad_group', 'targeting', 'match_type', 'search_term', 'msku', 'parent_asin', 'impressions', 'clicks', 'spend',
    'sales', 'orders', 'source', 'currency', 'keyword_type',
  ],
  columnLabels: ['开始日期', '结束日期', '店铺', '广告活动', '广告组', '投放', '匹配类型', '客户搜索词', 'MSKU', '父ASIN', '曝光量', '点击量', '花费', '销售额', '订单量', '来源', '币种', '投放类型'],
  labelMeaning: '店铺编码（广告账户对应的店铺，如 玩具店-US）',
  parse(aoa: Cell[][], ctx) {
    const shop = (ctx.label ?? '').trim();
    if (!shop) return fail('请在批次标签填写店铺编码（如 玩具店-US）');
    const list = adsRecords(aoa);
    if (!list) return fail('请上传 Ads API 搜索词报告的 .json 原文件（GZIP 解压后）');
    const issues = emptyIssues();
    const rows: ParsedRow[] = [];
    const seen = new Set<string>();
    let cross = 0;
    for (const [i, r] of list.entries()) {
      const from = day(r.date) ?? day(r.startDate);
      const to = day(r.date) ?? day(r.endDate);
      if (!from || !to) {
        issues.badDate.push({ line: i + 1, raw: s(r.date ?? r.startDate) });
        continue;
      }
      if (from.slice(0, 7) !== to.slice(0, 7) || from > to) {
        cross++;
        issues.badDate.push({ line: i + 1, raw: `${from} ~ ${to}` });
        continue;
      }
      const term = s(r.searchTerm);
      if (!term) continue;
      const campaign = s(r.campaignName);
      const adGroup = s(r.adGroupName);
      const targeting = s(r.keyword) || s(r.targeting);
      const match = matchTypeOf(s(r.matchType), targeting);
      const fp = fnv1a64(['stapi', from, to, shop, s(r.campaignId) || campaign, s(r.adGroupId) || adGroup, s(r.keywordId) || targeting, match, term]);
      if (seen.has(fp)) {
        issues.fileDuplicates++;
        continue;
      }
      seen.add(fp);
      rows.push({
        fp,
        period: to.slice(0, 7),
        scope: '',
        values: [
          from, to, shop, campaign, adGroup, targeting, match, term, '', '', num(r.impressions), num(r.clicks), Math.abs(num(r.cost)), num(r.sales7d),
          num(r.purchases7d), 'api', s(r.campaignBudgetCurrencyCode).toUpperCase(), s(r.keywordType).toUpperCase(),
        ],
      });
    }
    if (cross) issues.warnings.push(`${cross} 行报告区间跨月，已跳过（请按自然月请求或用 DAILY）`);
    if (!rows.length && !issues.badDate.length) return fail('文件里没有搜索词行，请确认是 spSearchTerm 报告');
    return { rows, issues, periods: [...new Set(rows.map((r) => r.period))].sort(), scopes: [''] };
  },
  async afterCommit(c: PoolClient, batchId: number) {
    await convertBatchCurrency(c, 'l2_keywords.search_terms', 'report_to', batchId, ['spend', 'sales']);
    // MSKU：同店铺 + 广告活动 + 广告组的推广商品，同月花费最多的优先，其次任意月份
    await c.query(
      `UPDATE l2_keywords.search_terms t SET msku = m.msku
         FROM (SELECT DISTINCT ON (t.id) t.id, a.msku
                 FROM l2_keywords.search_terms t
                 JOIN l2_ads.ad_daily a ON a.active AND a.shop = t.shop AND a.campaign = t.campaign AND a.ad_group = t.ad_group AND a.msku <> '' AND a.ad_type = 'SP'
                WHERE t.batch_id = $1
                GROUP BY t.id, a.msku, (a.period = t.period)
                ORDER BY t.id, (a.period = t.period) DESC, sum(a.spend) DESC) m
        WHERE t.id = m.id`,
      [batchId],
    );
    const { rows } = await c.query<{ n: number; spend: number }>(
      `SELECT count(*)::int AS n, coalesce(sum(spend), 0)::float8 AS spend FROM l2_keywords.search_terms WHERE batch_id = $1 AND msku = '' AND parent_asin = ''`,
      [batchId],
    );
    return rows[0].n ? [`${rows[0].n} 行找不到推广商品（广告日报里没有同一广告组），MSKU 为空，关键词作业不会用到；涉及花费 ${rows[0].spend.toFixed(2)} 元。先导入推广商品报告再重导搜索词即可`] : [];
  },
};
