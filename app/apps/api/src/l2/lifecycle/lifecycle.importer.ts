import { emptyIssues, Importer, ParsedRow, ParseIssues } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, locateHeader, parseDateCell, parseNumber, parseYearMonth } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';

const str = (v: Cell | undefined) => (v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim());

function num(issues: ParseIssues, line: number, column: string, v: Cell | undefined | null, nullable = false): number | null {
  const p = parseNumber(v);
  if (p.bad) issues.badNumber.push({ line, column, raw: str(v ?? undefined) });
  if (nullable && (p.blank || p.bad)) return null;
  return p.v;
}

// ───────── 市场与品牌拆分（月）─────────
type MktHeader = '父ASIN' | '月份' | '市场购买量' | '本品购买量' | '品牌词广告销售额' | '非品牌广告销售额';
const MKT_HEADERS: MktHeader[] = ['父ASIN', '月份', '市场购买量', '本品购买量', '品牌词广告销售额', '非品牌广告销售额'];
const MKT_REQUIRED: MktHeader[] = ['父ASIN', '月份', '市场购买量', '本品购买量'];
const MKT_SPEC: HeaderSpec<MktHeader> = {
  columns: MKT_HEADERS,
  required: MKT_REQUIRED,
  aliases: [
    ['父asin', '父ASIN'],
    ['月', '月份'],
    ['期间', '月份'],
    ['市场销量', '市场购买量'],
    ['类目购买量', '市场购买量'],
    ['本品销量', '本品购买量'],
    ['品牌词销售额', '品牌词广告销售额'],
    ['非品牌词销售额', '非品牌广告销售额'],
  ],
  prefixes: ['品牌词广告销售额', '非品牌广告销售额'],
};

/**
 * 老品档位判定的输入：父 ASIN × 月 的市场购买量（类目 / 细分市场，Brand Analytics 或第三方工具）与本品购买量，
 * 以及广告销售额的品牌词 / 非品牌拆分（用于利润幻觉检测，可留空）。
 */
export const marketMonthlyImporter: Importer = {
  code: 'market_monthly',
  name: '市场与品牌拆分（月）',
  module: 'l2_lifecycle',
  table: 'l2_lifecycle.market_monthly',
  description: '父 ASIN × 月：市场购买量、本品购买量（份额 = 本品 ÷ 市场）、品牌词 / 非品牌广告销售额（人民币，可空）；老品档位判定与利润幻觉检测的输入',
  expectedHeaders: MKT_HEADERS,
  requiredHeaders: MKT_REQUIRED,
  columns: ['parent_asin', 'month', 'market_units', 'own_units', 'brand_ad_sales', 'nonbrand_ad_sales'],
  columnLabels: MKT_HEADERS,
  parse(aoa) {
    const issues = emptyIssues();
    if (!aoa.length) return { fatal: '文件为空', rows: [], issues, periods: [], scopes: [''] };
    const { row: hdr, map } = locateHeader(MKT_SPEC, aoa);
    issues.unknown = map.unknown;
    issues.missing = map.missing;
    if (map.requiredMissing.length) return { fatal: `缺少关键列：${map.requiredMissing.join('、')}`, rows: [], issues, periods: [], scopes: [''] };
    const get = (arr: Cell[], c: MktHeader) => (map.index[c] == null ? null : arr[map.index[c]!]);
    const rows: ParsedRow[] = [];
    const seen = new Set<string>();
    let overShare = 0;
    for (let r = hdr + 1; r < aoa.length; r++) {
      const arr = aoa[r] ?? [];
      if (arr.every((c) => c == null || String(c).trim() === '')) continue;
      const line = r + 1;
      const asin = str(get(arr, '父ASIN')).toUpperCase();
      const ym = parseYearMonth(get(arr, '月份'));
      if (!ym) {
        issues.badDate.push({ line, raw: str(get(arr, '月份')) });
        continue;
      }
      if (!asin) continue;
      const mk = num(issues, line, '市场购买量', get(arr, '市场购买量'))!;
      const own = num(issues, line, '本品购买量', get(arr, '本品购买量'))!;
      if (mk > 0 && own > mk) overShare++;
      const brand = num(issues, line, '品牌词广告销售额', get(arr, '品牌词广告销售额'), true);
      const nb = num(issues, line, '非品牌广告销售额', get(arr, '非品牌广告销售额'), true);
      const fp = fnv1a64(['market', asin, ym]);
      if (seen.has(fp)) {
        issues.fileDuplicates++;
        continue;
      }
      seen.add(fp);
      rows.push({ fp, period: ym, scope: '', values: [asin, ym, mk, own, brand, nb] });
    }
    if (overShare) issues.warnings.push(`${overShare} 行本品购买量大于市场购买量，请检查市场口径（细分市场是否过窄）`);
    if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个数值单元格无法解析`);
    const periods = [...new Set(rows.map((r) => r.period))].sort();
    return { rows, issues, periods, scopes: [''] };
  },
};

// ───────── 新品作战周报 ─────────
type WkHeader = '父ASIN' | '周起始日' | '总销售额' | '总件数' | '会话数' | '累计评论数' | '曝光份额%' | '点击份额%' | '购买份额%';
const WK_HEADERS: WkHeader[] = ['父ASIN', '周起始日', '总销售额', '总件数', '会话数', '累计评论数', '曝光份额%', '点击份额%', '购买份额%'];
const WK_REQUIRED: WkHeader[] = ['父ASIN', '周起始日', '总销售额', '总件数'];
const WK_SPEC: HeaderSpec<WkHeader> = {
  columns: WK_HEADERS,
  required: WK_REQUIRED,
  aliases: [
    ['父asin', '父ASIN'],
    ['周', '周起始日'],
    ['周开始', '周起始日'],
    ['销售额', '总销售额'],
    ['件数', '总件数'],
    ['销量', '总件数'],
    ['会话', '会话数'],
    ['sessions', '会话数'],
    ['评论数', '累计评论数'],
    ['曝光份额', '曝光份额%'],
    ['点击份额', '点击份额%'],
    ['购买份额', '购买份额%'],
  ],
  prefixes: ['总销售额'],
};

/** 份额列按百分数存（1.05 表示 1.05%）；单元格写成「1.05%」时 parseNumber 已折成小数，这里还原。 */
function share(issues: ParseIssues, line: number, column: string, v: Cell | undefined | null): number | null {
  const x = num(issues, line, column, v, true);
  if (x == null) return null;
  return typeof v === 'string' && v.trim().endsWith('%') ? x * 100 : x;
}

/**
 * 新品作战周报（非广告列）：总销售额、件数、会话、累计评论数，以及搜索查询表现（SQP）的曝光 / 点击 / 购买份额。
 * 广告花费、点击、订单与广告销售额按周汇总广告日报，不在此导入。
 */
export const launchWeeklyImporter: Importer = {
  code: 'launch_weekly',
  name: '新品作战周报',
  module: 'l2_lifecycle',
  table: 'l2_lifecycle.launch_weekly',
  description: '父 ASIN × 周：总销售额（人民币）、总件数、会话数、累计评论数、SQP 曝光 / 点击 / 购买份额（%，可空）；广告列取自广告日报',
  expectedHeaders: WK_HEADERS,
  requiredHeaders: WK_REQUIRED,
  columns: ['parent_asin', 'week_start', 'total_sales', 'units', 'sessions', 'reviews', 'imp_share', 'click_share', 'purchase_share'],
  columnLabels: WK_HEADERS,
  parse(aoa) {
    const issues = emptyIssues();
    if (!aoa.length) return { fatal: '文件为空', rows: [], issues, periods: [], scopes: [''] };
    const { row: hdr, map } = locateHeader(WK_SPEC, aoa);
    issues.unknown = map.unknown;
    issues.missing = map.missing;
    if (map.requiredMissing.length) return { fatal: `缺少关键列：${map.requiredMissing.join('、')}`, rows: [], issues, periods: [], scopes: [''] };
    const get = (arr: Cell[], c: WkHeader) => (map.index[c] == null ? null : arr[map.index[c]!]);
    const rows: ParsedRow[] = [];
    const seen = new Set<string>();
    for (let r = hdr + 1; r < aoa.length; r++) {
      const arr = aoa[r] ?? [];
      if (arr.every((c) => c == null || String(c).trim() === '')) continue;
      const line = r + 1;
      const asin = str(get(arr, '父ASIN')).toUpperCase();
      const d = parseDateCell(get(arr, '周起始日'));
      if (!d || d.from !== d.to) {
        issues.badDate.push({ line, raw: str(get(arr, '周起始日')) });
        continue;
      }
      if (!asin) continue;
      const values = [
        asin,
        d.from,
        num(issues, line, '总销售额', get(arr, '总销售额')),
        num(issues, line, '总件数', get(arr, '总件数')),
        num(issues, line, '会话数', get(arr, '会话数')),
        num(issues, line, '累计评论数', get(arr, '累计评论数')),
        share(issues, line, '曝光份额%', get(arr, '曝光份额%')),
        share(issues, line, '点击份额%', get(arr, '点击份额%')),
        share(issues, line, '购买份额%', get(arr, '购买份额%')),
      ];
      const fp = fnv1a64(['launch_week', asin, d.from]);
      if (seen.has(fp)) {
        issues.fileDuplicates++;
        continue;
      }
      seen.add(fp);
      rows.push({ fp, period: d.from.slice(0, 7), scope: '', values });
    }
    if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个数值单元格无法解析`);
    const periods = [...new Set(rows.map((r) => r.period))].sort();
    return { rows, issues, periods, scopes: [''] };
  },
};
