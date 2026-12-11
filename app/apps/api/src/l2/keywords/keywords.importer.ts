import { emptyIssues, Importer, ParsedRow } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, locateHeader, parseDateCell, parseNumber } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';

type H = '开始日期' | '结束日期' | '店铺' | '广告活动' | '广告组' | '投放' | '匹配类型' | '客户搜索词' | 'MSKU' | '父ASIN' | '曝光量' | '点击量' | '花费' | '销售额' | '订单量';
const DIMS: [H, string][] = [
  ['店铺', 'shop'],
  ['广告活动', 'campaign'],
  ['广告组', 'ad_group'],
  ['投放', 'targeting'],
  ['匹配类型', 'match_type'],
  ['客户搜索词', 'search_term'],
  ['MSKU', 'msku'],
  ['父ASIN', 'parent_asin'],
];
const NUMS: [H, string][] = [
  ['曝光量', 'impressions'],
  ['点击量', 'clicks'],
  ['花费', 'spend'],
  ['销售额', 'sales'],
  ['订单量', 'orders'],
];
const HEADERS: H[] = ['开始日期', '结束日期', ...DIMS.map(([h]) => h), ...NUMS.map(([h]) => h)];
const REQUIRED: H[] = ['结束日期', '广告活动', '客户搜索词', '点击量', '花费'];
const SPEC: HeaderSpec<H> = {
  columns: HEADERS,
  required: REQUIRED,
  aliases: [
    ['开始日', '开始日期'],
    ['结束日', '结束日期'],
    ['日期', '结束日期'],
    ['广告活动名称', '广告活动'],
    ['广告组名称', '广告组'],
    ['投放词', '投放'],
    ['关键词', '投放'],
    ['targeting', '投放'],
    ['匹配方式', '匹配类型'],
    ['match type', '匹配类型'],
    ['用户搜索词', '客户搜索词'],
    ['搜索词', '客户搜索词'],
    ['customer search term', '客户搜索词'],
    ['展示量', '曝光量'],
    ['impressions', '曝光量'],
    ['点击', '点击量'],
    ['clicks', '点击量'],
    ['广告花费', '花费'],
    ['spend', '花费'],
    ['广告销售额', '销售额'],
    ['7天总销售额', '销售额'],
    ['订单', '订单量'],
    ['7天总订单数', '订单量'],
    ['父asin', '父ASIN'],
  ],
  prefixes: ['花费', '销售额'],
};

const str = (v: Cell | undefined | null) => (v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim());

/**
 * 搜索词报告（SP）：报告区间 × 广告活动 × 广告组 × 投放 × 客户搜索词。金额为人民币（与广告日报同口径）。
 * 报告区间不能跨月（按结束日期所在月归期）；父ASIN 为空时按 Listing 主数据由 MSKU 补齐。
 */
export const searchTermImporter: Importer = {
  code: 'search_terms',
  name: '搜索词报告（SP）',
  module: 'l2_keywords',
  table: 'l2_keywords.search_terms',
  description: 'SP 搜索词报告（领星 / 亚马逊广告后台导出）：报告区间 × 广告活动 × 广告组 × 投放 × 客户搜索词的曝光、点击、花费、销售额、订单（人民币）；关键词规则包批处理的输入，区间不能跨月',
  expectedHeaders: HEADERS,
  requiredHeaders: REQUIRED,
  columns: ['report_from', 'report_to', ...DIMS.map(([, c]) => c), ...NUMS.map(([, c]) => c)],
  columnLabels: HEADERS,
  parse(aoa) {
    const issues = emptyIssues();
    if (!aoa.length) return { fatal: '文件为空', rows: [], issues, periods: [], scopes: [''] };
    const { row: hdr, map } = locateHeader(SPEC, aoa);
    issues.unknown = map.unknown;
    issues.missing = map.missing;
    if (map.requiredMissing.length) return { fatal: `缺少关键列：${map.requiredMissing.join('、')}`, rows: [], issues, periods: [], scopes: [''] };
    if (map.index.MSKU == null && map.index['父ASIN'] == null) return { fatal: '缺少产品列：MSKU、父ASIN 至少需要一列', rows: [], issues, periods: [], scopes: [''] };
    const get = (arr: Cell[], c: H) => (map.index[c] == null ? null : arr[map.index[c]!]);
    const rows: ParsedRow[] = [];
    const seen = new Set<string>();
    let cross = 0;
    let noProduct = 0;
    for (let r = hdr + 1; r < aoa.length; r++) {
      const arr = aoa[r] ?? [];
      if (arr.every((c) => c == null || String(c).trim() === '')) continue;
      const line = r + 1;
      const end = parseDateCell(get(arr, '结束日期'));
      const start = map.index['开始日期'] != null ? parseDateCell(get(arr, '开始日期')) : null;
      if (!end) {
        issues.badDate.push({ line, raw: str(get(arr, '结束日期')) });
        continue;
      }
      const to = end.to;
      const from = start?.from ?? (end.from !== end.to ? end.from : `${to.slice(0, 7)}-01`);
      if (from.slice(0, 7) !== to.slice(0, 7) || from > to) {
        cross++;
        issues.badDate.push({ line, raw: `${from} ~ ${to}` });
        continue;
      }
      const dims = DIMS.map(([h]) => (h === 'MSKU' || h === '父ASIN' ? str(get(arr, h)).toUpperCase() : str(get(arr, h))));
      if (!dims[5]) continue;
      if (!dims[6] && !dims[7]) {
        noProduct++;
        continue;
      }
      const nums = NUMS.map(([h]) => {
        const p = parseNumber(get(arr, h));
        if (p.bad) issues.badNumber.push({ line, column: h, raw: str(get(arr, h)) });
        return Math.abs(p.v);
      });
      const fp = fnv1a64(['st', from, to, ...dims]);
      if (seen.has(fp)) {
        issues.fileDuplicates++;
        continue;
      }
      seen.add(fp);
      rows.push({ fp, period: to.slice(0, 7), scope: '', values: [from, to, ...dims, ...nums] });
    }
    if (cross) issues.warnings.push(`${cross} 行报告区间跨月，已跳过（请按自然月导出）`);
    if (noProduct) issues.warnings.push(`${noProduct} 行没有 MSKU / 父ASIN，无法归到产品，已跳过`);
    if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个数值单元格无法解析，已按 0 处理`);
    const periods = [...new Set(rows.map((r) => r.period))].sort();
    return { rows, issues, periods, scopes: [''] };
  },
};
