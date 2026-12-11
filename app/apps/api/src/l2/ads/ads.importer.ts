import { emptyIssues, Importer, ParsedRow } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, locateHeader, parseDateCell, parseNumber } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';

export const AD_DIMS = [
  ['日期', 'day'],
  ['国家', 'country'],
  ['店铺', 'shop'],
  ['广告类型', 'ad_type'],
  ['广告活动', 'campaign'],
  ['广告组', 'ad_group'],
  ['MSKU', 'msku'],
  ['ASIN', 'asin'],
  ['父ASIN', 'parent_asin'],
] as const;
export const AD_NUMS = [
  ['曝光量', 'impressions'],
  ['点击量', 'clicks'],
  ['花费', 'spend'],
  ['广告订单量', 'ad_orders'],
  ['广告销量', 'ad_units'],
  ['广告销售额', 'ad_sales'],
] as const;
type AdHeader = (typeof AD_DIMS)[number][0] | (typeof AD_NUMS)[number][0];
const HEADERS = [...AD_DIMS, ...AD_NUMS].map(([h]) => h) as AdHeader[];
const REQUIRED: AdHeader[] = ['日期', '店铺', '花费'];

const SPEC: HeaderSpec<AdHeader> = {
  columns: HEADERS,
  required: REQUIRED,
  aliases: [
    ['站点', '国家'],
    ['广告活动名称', '广告活动'],
    ['广告组名称', '广告组'],
    ['展示量', '曝光量'],
    ['曝光', '曝光量'],
    ['点击', '点击量'],
    ['广告花费', '花费'],
    ['订单量', '广告订单量'],
    ['广告订单', '广告订单量'],
    ['销量', '广告销量'],
    ['销售额', '广告销售额'],
    ['父asin', '父ASIN'],
  ],
  // 「花费（CNY）」「广告销售额（CNY）」一类带币种尾注的列名
  prefixes: ['花费', '广告销售额'],
};

const str = (v: Cell | undefined) => (v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim());

/**
 * 广告日报（日粒度）：广告活动 × MSKU × 日。金额为人民币（与 42 列销售明细同口径）。
 * 必须是单日行；MSKU / ASIN / 父ASIN 至少填一个，父ASIN 为空时按 Listing 主数据由 MSKU 或 ASIN 补齐。
 */
export const adDailyImporter: Importer = {
  code: 'ads_daily',
  name: '广告日报（日粒度）',
  module: 'l2_ads',
  table: 'l2_ads.ad_daily',
  description: '日粒度广告数据（领星广告报表按日导出 / Ads API）：日期 × 广告活动 × MSKU 的曝光、点击、花费、广告订单与销售额（人民币）',
  expectedHeaders: HEADERS,
  requiredHeaders: REQUIRED,
  columns: [...AD_DIMS.map(([, c]) => c), ...AD_NUMS.map(([, c]) => c)],
  columnLabels: HEADERS,
  parse(aoa) {
    const issues = emptyIssues();
    if (!aoa.length) return { fatal: '文件为空', rows: [], issues, periods: [], scopes: [''] };
    const { row: hdr, map } = locateHeader(SPEC, aoa);
    issues.unknown = map.unknown;
    issues.missing = map.missing;
    if (map.requiredMissing.length) return { fatal: `缺少关键列：${map.requiredMissing.join('、')}`, rows: [], issues, periods: [], scopes: [''] };
    if (map.index.MSKU == null && map.index.ASIN == null && map.index['父ASIN'] == null) {
      return { fatal: '缺少产品列：MSKU、ASIN、父ASIN 至少需要一列', rows: [], issues, periods: [], scopes: [''] };
    }
    const get = (arr: Cell[], c: AdHeader) => (map.index[c] == null ? null : arr[map.index[c]!]);
    const rows: ParsedRow[] = [];
    const seen = new Set<string>();
    let ranged = 0;
    let noProduct = 0;
    for (let r = hdr + 1; r < aoa.length; r++) {
      const arr = aoa[r] ?? [];
      if (arr.every((c) => c == null || String(c).trim() === '')) continue;
      const line = r + 1;
      const d = parseDateCell(get(arr, '日期'));
      if (!d || d.from !== d.to) {
        if (d) ranged++;
        issues.badDate.push({ line, raw: str(get(arr, '日期')) });
        continue;
      }
      const dims = AD_DIMS.map(([h]) => (h === '日期' ? d.from : str(get(arr, h))));
      const [, country, shop, adType, campaign, adGroup, msku, asin, parent] = dims;
      if (!msku && !asin && !parent) {
        noProduct++;
        continue;
      }
      const nums = AD_NUMS.map(([h]) => {
        const p = parseNumber(get(arr, h));
        if (p.bad) issues.badNumber.push({ line, column: h, raw: str(get(arr, h)) });
        return h === '花费' ? Math.abs(p.v) : p.v;
      });
      const fp = fnv1a64([d.from, country, shop, adType, campaign, adGroup, msku, asin, parent]);
      if (seen.has(fp)) {
        issues.fileDuplicates++;
        continue;
      }
      seen.add(fp);
      rows.push({ fp, period: d.from.slice(0, 7), scope: '', values: [...dims, ...nums] });
    }
    if (ranged) issues.warnings.push(`${ranged} 行的日期是区间，广告日报只接受单日行，已跳过`);
    if (noProduct) issues.warnings.push(`${noProduct} 行没有 MSKU / ASIN / 父ASIN，无法归到产品，已跳过`);
    if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个数值单元格无法解析，已按 0 处理`);
    const periods = [...new Set(rows.map((r) => r.period))].sort();
    return { rows, issues, periods, scopes: [''] };
  },
};
