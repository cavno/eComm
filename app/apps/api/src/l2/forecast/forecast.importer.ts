import { emptyIssues, Importer, ParsedRow, ParseIssues } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, locateHeader, parseDateCell, parseNumber, parseYearMonth } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';

const str = (v: Cell | undefined | null) => (v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim());
function num(issues: ParseIssues, line: number, column: string, v: Cell | undefined | null, nullable = false): number | null {
  const p = parseNumber(v);
  if (p.bad) issues.badNumber.push({ line, column, raw: str(v) });
  if (nullable && (p.blank || p.bad)) return null;
  return p.v;
}

// ───────── 月度需求与流量 ─────────
type DH = '父ASIN' | '月份' | '销量' | '会话数' | '断货天数' | '促销增量件数' | '广告花费' | '广告点击';
const D_HEADERS: DH[] = ['父ASIN', '月份', '销量', '会话数', '断货天数', '促销增量件数', '广告花费', '广告点击'];
const D_REQUIRED: DH[] = ['父ASIN', '月份', '销量'];
const D_SPEC: HeaderSpec<DH> = {
  columns: D_HEADERS,
  required: D_REQUIRED,
  aliases: [
    ['父asin', '父ASIN'],
    ['期间', '月份'],
    ['件数', '销量'],
    ['已订购商品数量', '销量'],
    ['会话', '会话数'],
    ['会话次数总计', '会话数'],
    ['断货日数', '断货天数'],
    ['促销增量', '促销增量件数'],
    ['广告点击量', '广告点击'],
    ['点击量', '广告点击'],
  ],
  prefixes: ['广告花费'],
};

/**
 * 预测输入：父 ASIN × 月的件数、会话（业务报告）、断货天数、促销增量件数，以及广告花费 / 点击（人民币，可空；
 * 为空时预测作业取广告日报的月合计）。只导入完整月。
 */
export const demandMonthlyImporter: Importer = {
  code: 'demand_monthly',
  name: '月度需求与流量（预测输入）',
  module: 'l2_forecast',
  table: 'l2_forecast.demand_monthly',
  description: '父 ASIN × 月：销量、会话数、断货天数、促销增量件数、广告花费（人民币）与点击（可空，空时取广告日报）；月销预测的历史输入，只导入完整月',
  expectedHeaders: D_HEADERS,
  requiredHeaders: D_REQUIRED,
  columns: ['parent_asin', 'month', 'units', 'sessions', 'oos_days', 'promo_units', 'ad_spend', 'ad_clicks'],
  columnLabels: D_HEADERS,
  parse(aoa) {
    const issues = emptyIssues();
    if (!aoa.length) return { fatal: '文件为空', rows: [], issues, periods: [], scopes: [''] };
    const { row: hdr, map } = locateHeader(D_SPEC, aoa);
    issues.unknown = map.unknown;
    issues.missing = map.missing;
    if (map.requiredMissing.length) return { fatal: `缺少关键列：${map.requiredMissing.join('、')}`, rows: [], issues, periods: [], scopes: [''] };
    const get = (arr: Cell[], c: DH) => (map.index[c] == null ? null : arr[map.index[c]!]);
    const rows: ParsedRow[] = [];
    const seen = new Set<string>();
    let badOos = 0;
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
      let oos = Math.round(num(issues, line, '断货天数', get(arr, '断货天数'))!);
      if (oos < 0 || oos > 27) {
        badOos++;
        oos = Math.max(0, Math.min(27, oos));
      }
      const fp = fnv1a64(['demand', asin, ym]);
      if (seen.has(fp)) {
        issues.fileDuplicates++;
        continue;
      }
      seen.add(fp);
      rows.push({
        fp,
        period: ym,
        scope: '',
        values: [
          asin,
          ym,
          num(issues, line, '销量', get(arr, '销量')),
          num(issues, line, '会话数', get(arr, '会话数')),
          oos,
          Math.abs(num(issues, line, '促销增量件数', get(arr, '促销增量件数'))!),
          (() => {
            const v = num(issues, line, '广告花费', get(arr, '广告花费'), true);
            return v == null ? null : Math.abs(v);
          })(),
          num(issues, line, '广告点击', get(arr, '广告点击'), true),
        ],
      });
    }
    if (badOos) issues.warnings.push(`${badOos} 行断货天数超出 0–27，已截断（断货超过 27 天的月份请不要用于预测）`);
    if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个数值单元格无法解析`);
    const periods = [...new Set(rows.map((r) => r.period))].sort();
    return { rows, issues, periods, scopes: [''] };
  },
};

// ───────── 库存快照 ─────────
type IH = '父ASIN' | '快照日期' | '可售库存' | '在途库存';
const I_HEADERS: IH[] = ['父ASIN', '快照日期', '可售库存', '在途库存'];
const I_SPEC: HeaderSpec<IH> = {
  columns: I_HEADERS,
  required: I_HEADERS.slice(0, 3),
  aliases: [
    ['父asin', '父ASIN'],
    ['日期', '快照日期'],
    ['可售', '可售库存'],
    ['在库', '可售库存'],
    ['在途', '在途库存'],
  ],
};

/** 库存快照：父 ASIN 的可售（FBA + 海外仓）与在途（已发货未上架 + 已下单未到货）件数；补货建议用最新一期。 */
export const inventorySnapshotImporter: Importer = {
  code: 'inventory_snapshot',
  name: '库存快照',
  module: 'l2_forecast',
  table: 'l2_forecast.inventory_snapshots',
  description: '父 ASIN × 快照日：可售库存、在途库存（件）；补货建议的现有库存口径（领星库存接入前手工导入）',
  expectedHeaders: I_HEADERS,
  requiredHeaders: I_HEADERS.slice(0, 3),
  columns: ['parent_asin', 'snap_date', 'onhand', 'inbound'],
  columnLabels: I_HEADERS,
  parse(aoa) {
    const issues = emptyIssues();
    if (!aoa.length) return { fatal: '文件为空', rows: [], issues, periods: [], scopes: [''] };
    const { row: hdr, map } = locateHeader(I_SPEC, aoa);
    issues.unknown = map.unknown;
    issues.missing = map.missing;
    if (map.requiredMissing.length) return { fatal: `缺少关键列：${map.requiredMissing.join('、')}`, rows: [], issues, periods: [], scopes: [''] };
    const get = (arr: Cell[], c: IH) => (map.index[c] == null ? null : arr[map.index[c]!]);
    const rows: ParsedRow[] = [];
    const seen = new Set<string>();
    for (let r = hdr + 1; r < aoa.length; r++) {
      const arr = aoa[r] ?? [];
      if (arr.every((c) => c == null || String(c).trim() === '')) continue;
      const line = r + 1;
      const asin = str(get(arr, '父ASIN')).toUpperCase();
      const d = parseDateCell(get(arr, '快照日期'));
      if (!d || d.from !== d.to) {
        issues.badDate.push({ line, raw: str(get(arr, '快照日期')) });
        continue;
      }
      if (!asin) continue;
      const fp = fnv1a64(['inventory', asin, d.from]);
      if (seen.has(fp)) {
        issues.fileDuplicates++;
        continue;
      }
      seen.add(fp);
      rows.push({ fp, period: d.from.slice(0, 7), scope: '', values: [asin, d.from, num(issues, line, '可售库存', get(arr, '可售库存')), num(issues, line, '在途库存', get(arr, '在途库存'))] });
    }
    if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个数值单元格无法解析`);
    return { rows, issues, periods: [...new Set(rows.map((r) => r.period))].sort(), scopes: [''] };
  },
};
