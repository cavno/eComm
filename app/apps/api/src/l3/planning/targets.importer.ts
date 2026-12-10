import { emptyIssues, Importer, ParsedRow } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, locateHeader, parseNumber, parseYearMonth } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';

type PlanHeader = '月份' | '国家' | '父ASIN' | '父体名称' | '负责人' | '销量' | '销售额' | '毛利' | '广告费';
const HEADERS: PlanHeader[] = ['月份', '国家', '父ASIN', '父体名称', '负责人', '销量', '销售额', '毛利', '广告费'];
const REQUIRED: PlanHeader[] = ['月份', '负责人', '销售额'];
const UNFILLED_OWNER = '(未填写)';

/** 表头识别沿用销售明细透视台 v3 的 planHeaderResolve：兼容 RMB 后缀、带年份前缀的销量列等。 */
const SPEC: HeaderSpec<PlanHeader> = {
  columns: HEADERS,
  required: REQUIRED,
  custom: (k) => {
    if (k === '月份' || k === '年月' || k === 'month') return '月份';
    if (k.includes('负责人')) return '负责人';
    if (k === '国家') return '国家';
    if (k === '父asin') return '父ASIN';
    if (k === '父体名称' || k === '父品名' || k === '父品名汇总') return '父体名称';
    if (/^(\d{4})?销量$/.test(k)) return '销量';
    if (k === '销售额rmb' || k === '销售额') return '销售额';
    if (k === '毛利额rmb' || k === '毛利额' || k === '毛利') return '毛利';
    if (k === '广告费金额rmb' || k === '广告费金额' || k === '广告费') return '广告费';
    return null;
  },
};

const str = (v: Cell | undefined) => (v == null ? '' : String(v).trim());

/** 年度目标规划：月份 × 父 ASIN × 负责人；批次标签即规划版本。 */
export const targetsImporter: Importer = {
  code: 'annual_target',
  name: '年度目标规划',
  module: 'l3_planning',
  table: 'l3_planning.targets',
  description: '按月 × 父 ASIN 的销量、销售额、毛利额、广告费目标；同一版本内同键多行合并求和，广告费取绝对值',
  expectedHeaders: ['月份', '国家', '父ASIN', '父体名称', '负责人', '销量', '销售额RMB', '毛利额RMB', '广告费金额RMB'],
  requiredHeaders: REQUIRED,
  columns: ['country', 'parent_asin', 'parent_name', 'owner_name', 'units', 'sales', 'gross', 'ad_spend'],
  columnLabels: ['国家', '父ASIN', '父体名称', '负责人', '销量', '销售额', '毛利额', '广告费'],
  labelMeaning: '规划版本（如“2026 年初版”）；同一版本可多次导入，不同版本并存',
  parse(aoa, { label }) {
    const issues = emptyIssues();
    if (!aoa.length) return { fatal: '文件为空', rows: [], issues, periods: [], scopes: [] };
    const { row: hdr, map } = locateHeader(SPEC, aoa);
    issues.unknown = map.unknown;
    issues.missing = map.missing;
    if (map.requiredMissing.length) {
      return { fatal: `缺少关键列：${map.requiredMissing.join('、')}（需含 月份 / 负责人 / 销售额RMB）`, rows: [], issues, periods: [], scopes: [] };
    }
    const idx = map.index;
    const get = (arr: Cell[], c: PlanHeader) => (idx[c] == null ? null : arr[idx[c]!]);
    const num = (arr: Cell[], c: PlanHeader, line: number) => {
      const p = parseNumber(get(arr, c));
      if (p.bad) issues.badNumber.push({ line, column: c, raw: str(get(arr, c)) });
      return p.v;
    };
    const byKey = new Map<string, { period: string; dims: string[]; t: number[] }>();
    let blankOwner = 0;
    for (let r = hdr + 1; r < aoa.length; r++) {
      const arr = aoa[r] ?? [];
      if (arr.every((c) => c == null || String(c).trim() === '')) continue;
      const line = r + 1;
      const ym = parseYearMonth(get(arr, '月份'));
      if (!ym) {
        issues.badDate.push({ line, raw: str(get(arr, '月份')) });
        continue;
      }
      let owner = str(get(arr, '负责人'));
      if (!owner) {
        owner = UNFILLED_OWNER;
        blankOwner++;
      }
      const dims = [str(get(arr, '国家')), str(get(arr, '父ASIN')), str(get(arr, '父体名称')), owner];
      const key = [ym, ...dims].join('\x1f');
      const t = [num(arr, '销量', line), num(arr, '销售额', line), num(arr, '毛利', line), Math.abs(num(arr, '广告费', line))];
      const cur = byKey.get(key);
      if (cur) {
        cur.t = cur.t.map((v, i) => v + t[i]);
        issues.merged++;
      } else byKey.set(key, { period: ym, dims, t });
    }
    if (blankOwner) issues.warnings.push(`${blankOwner} 行缺少负责人，已记为“${UNFILLED_OWNER}”`);
    if (issues.merged) issues.warnings.push(`同一月份 × 负责人 × 产品的 ${issues.merged} 行已合并求和`);
    const rows: ParsedRow[] = [...byKey.values()].map((v) => ({
      fp: fnv1a64([label, v.period, ...v.dims]),
      period: v.period,
      scope: label,
      values: [...v.dims, ...v.t],
    }));
    const periods = [...new Set(rows.map((r) => r.period))].sort();
    return { rows, issues, periods, scopes: [label] };
  },
};
