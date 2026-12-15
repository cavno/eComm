import type { PoolClient } from 'pg';
import { emptyIssues, Importer, ParsedRow, ParseResult } from '../../platform/ingest/importer';
import { fnv1a64 } from '../../platform/ingest/normalize';
import { Cell, unflattenJson } from '../../platform/ingest/parse';
import { convertBatchCurrency, countryOfShop } from '../finance/fx';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const s = (v: unknown) => (v == null ? '' : String(v).trim());
const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : Number(s(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const day = (v: unknown) => /^(\d{4}-\d{2}-\d{2})/.exec(s(v))?.[1] ?? null;
const fail = (fatal: string): ParseResult => ({ fatal, rows: [], issues: emptyIssues(), periods: [], scopes: [''] });

/** Ads API v3 报告（GZIP_JSON 解压后是 JSON 数组）→ 记录列表；也接受 { rows: [...] } 外壳与单条。 */
export function adsRecords(aoa: Cell[][]): Obj[] | null {
  if (!aoa.some((r) => typeof r?.[0] === 'string' && (r[0] as string).startsWith('$'))) return null;
  const root = unflattenJson(aoa);
  const list = Array.isArray(root) ? root : Array.isArray(obj(root).rows) ? (obj(root).rows as unknown[]) : [root];
  return list.map(obj);
}

/** 第一个有值的字段（SP 用 7 天归因列，SD 用不带天数的列） */
const pick = (r: Obj, keys: string[]) => keys.map((k) => r[k]).find((v) => v != null && v !== '');

/**
 * Amazon Ads API 推广商品报告（Reporting API v3，timeUnit = DAILY）：
 *   商品推广 spAdvertisedProduct（advertisedSku / advertisedAsin，归因取 7 天：sales7d、purchases7d、unitsSoldClicks7d）
 *   展示型推广 sdAdvertisedProduct（promotedSku / promotedAsin，sales、purchases、unitsSold）
 * 写入广告日报表（日 × 广告活动 × 广告组 × MSKU），广告类型记 SP / SD。金额按结算对账参数的汇率从广告账户币种（campaignBudgetCurrencyCode）折成人民币。
 * 品牌推广（SB）的花费不到 SKU，不进广告日报；销售明细重建里 SB 花费按 Data Kiosk 经济数据分到 MSKU。
 * 批次标签 = 店铺编码。连接器每天重拉近 14 天（归因会回补），按“覆盖”模式导入。
 */
export const adsProductImporter: Importer = {
  code: 'ads_api_product',
  name: '推广商品报告（Ads API）',
  module: 'l2_ads',
  table: 'l2_ads.ad_daily',
  description:
    'Amazon Ads API v3 推广商品报告（商品推广 spAdvertisedProduct / 展示型推广 sdAdvertisedProduct，按日，.json）：日期 × 广告活动 × 广告组 × MSKU 的曝光、点击、花费、广告订单、销量、销售额。批次标签填店铺编码；金额按结算对账参数的汇率折人民币，写入广告日报',
  expectedHeaders: ['path', 'value'],
  requiredHeaders: ['path', 'value'],
  columns: [
    'day', 'country', 'shop', 'ad_type', 'campaign', 'ad_group', 'msku', 'asin', 'parent_asin', 'impressions', 'clicks', 'spend', 'ad_orders', 'ad_units', 'ad_sales',
    'source', 'currency', 'campaign_id', 'ad_group_id',
  ],
  columnLabels: ['日期', '国家', '店铺', '广告类型', '广告活动', '广告组', 'MSKU', 'ASIN', '父ASIN', '曝光量', '点击量', '花费', '广告订单量', '广告销量', '广告销售额', '来源', '币种', '广告活动 ID', '广告组 ID'],
  labelMeaning: '店铺编码（广告账户对应的店铺，如 玩具店-US）',
  parse(aoa, ctx) {
    const shop = (ctx.label ?? '').trim();
    if (!shop) return fail('请在批次标签填写店铺编码（如 玩具店-US）');
    const list = adsRecords(aoa);
    if (!list) return fail('请上传 Ads API 推广商品报告的 .json 原文件（GZIP 解压后）');
    const issues = emptyIssues();
    const rows: ParsedRow[] = [];
    const seen = new Set<string>();
    let summary = 0;
    let noProduct = 0;
    for (const [i, r] of list.entries()) {
      const d = day(r.date);
      if (!d) {
        if (r.startDate != null) summary++;
        else issues.badDate.push({ line: i + 1, raw: s(r.date) });
        continue;
      }
      const sd = r.promotedSku != null || r.promotedAsin != null;
      const msku = s(sd ? r.promotedSku : r.advertisedSku);
      const asin = s(sd ? r.promotedAsin : r.advertisedAsin).toUpperCase();
      if (!msku && !asin) {
        noProduct++;
        continue;
      }
      const adType = sd ? 'SD' : 'SP';
      const campaign = s(r.campaignName);
      const adGroup = s(r.adGroupName);
      const fp = fnv1a64(['adsapi', d, shop, adType, s(r.campaignId) || campaign, s(r.adGroupId) || adGroup, msku, asin]);
      if (seen.has(fp)) {
        issues.fileDuplicates++;
        continue;
      }
      seen.add(fp);
      rows.push({
        fp,
        period: d.slice(0, 7),
        scope: '',
        values: [
          d, countryOfShop(shop), shop, adType, campaign, adGroup, msku, asin, '', num(r.impressions), num(r.clicks), Math.abs(num(pick(r, ['cost', 'spend']))),
          num(pick(r, ['purchases7d', 'purchases'])), num(pick(r, ['unitsSoldClicks7d', 'unitsSold'])), num(pick(r, ['sales7d', 'sales'])),
          'api', s(r.campaignBudgetCurrencyCode).toUpperCase(), s(r.campaignId), s(r.adGroupId),
        ],
      });
    }
    if (summary) issues.warnings.push(`${summary} 条是汇总行（timeUnit = SUMMARY），广告日报只接受按日（DAILY）报告，已跳过`);
    if (noProduct) issues.warnings.push(`${noProduct} 条没有 SKU / ASIN，已跳过`);
    if (!rows.length && !summary && !noProduct && !issues.badDate.length) return fail('文件里没有报告行，请确认是 spAdvertisedProduct / sdAdvertisedProduct 报告');
    return { rows, issues, periods: [...new Set(rows.map((r) => r.period))].sort(), scopes: [''] };
  },
  async afterCommit(c: PoolClient, batchId: number) {
    await convertBatchCurrency(c, 'l2_ads.ad_daily', 'day', batchId, ['spend', 'ad_sales']);
    // 同一店铺同一天另有非 Ads API 来源（领星 / 手工）的行：两边都算会重复
    const { rows } = await c.query<{ shop: string; n: number }>(
      `SELECT b.shop, count(DISTINCT b.day)::int AS n FROM l2_ads.ad_daily b
        WHERE b.batch_id = $1 AND EXISTS (SELECT 1 FROM l2_ads.ad_daily o WHERE o.active AND o.source <> 'api' AND o.shop = b.shop AND o.day = b.day) GROUP BY 1`,
      [batchId],
    );
    return rows.map((r) => `${r.shop} 有 ${r.n} 天同时存在领星 / 手工导入的广告日报，看板会重复计算；请回滚其中一个来源的批次`);
  },
};
