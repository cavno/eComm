import { emptyIssues, Importer, ParsedRow } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, locateHeader, parseDateCell, parseNumber } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';
import { CALIBER_SCOPE, DIM_COLUMNS, NUM_COLUMNS, SalesCaliber, SalesHeader, SALES_HEADERS } from './columns';

const REQUIRED: SalesHeader[] = ['国家', '日期', '店铺', '父品名汇总', 'Listing负责人', '销量', '销售额', '毛利'];
const UNFILLED_OWNER = '(未填写)';

const SPEC: HeaderSpec<SalesHeader> = {
  columns: SALES_HEADERS,
  required: REQUIRED,
  aliases: [
    ['其他收入', '其它收入'],
    ['listing负责人', 'Listing负责人'],
    ['负责人', 'Listing负责人'],
    ['补(换)货量', '补（换）货量'],
  ],
  prefixes: ['FBA发货费', '入库配置费', '月仓储', '长期仓储', '平台费'],
};

/** 事实表业务列：维度列（日期展开为 date_raw / date_from / date_to）+ 30 个数值列。 */
const COLUMNS = [
  ...DIM_COLUMNS.map(([, c]) => c).flatMap((c) => (c === 'date_raw' ? ['date_raw', 'date_from', 'date_to'] : [c])),
  ...NUM_COLUMNS.map(([, c]) => c),
];

const str = (v: Cell | undefined) => (v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim());

const META: Record<SalesCaliber, { code: string; name: string; description: string }> = {
  settlement: {
    code: 'sales_detail',
    name: '销售明细（42 列）',
    description: '结算口径销售明细：12 个维度列 + 30 个金额 / 数量列；日期可为单日或“起~止”区间',
  },
  shipping: {
    code: 'sales_detail_shipping',
    name: '销售明细·发货口径（42 列）',
    description: '发货口径销售明细（领星利润报表按发货时间导出）：列与结算口径完全相同；与结算口径并存，供口径切换与差异对账',
  },
};

/** 42 列销售明细（财务 / 领星导出），沿用销售明细透视台 v3 的导入规则。结算 / 发货两种口径共用同一解析规则。 */
export function makeSalesImporter(caliber: SalesCaliber): Importer {
  const meta = META[caliber];
  const scope = CALIBER_SCOPE[caliber];
  return {
  ...meta,
  module: 'l2_sales',
  table: 'l2_sales.sales_rows',
  expectedHeaders: SALES_HEADERS,
  requiredHeaders: REQUIRED,
  columns: COLUMNS,
  columnLabels: [
    ...DIM_COLUMNS.flatMap(([h, c]) => (c === 'date_raw' ? ['日期', '起', '止'] : [h])),
    ...NUM_COLUMNS.map(([h]) => h),
  ],
  parse(aoa) {
    const issues = emptyIssues();
    if (!aoa.length) return { fatal: '文件为空', rows: [], issues, periods: [], scopes: [] };
    const { row: hdr, map } = locateHeader(SPEC, aoa);
    issues.unknown = map.unknown;
    issues.missing = map.missing;
    if (map.requiredMissing.length) {
      return { fatal: `缺少关键列：${map.requiredMissing.join('、')}`, rows: [], issues, periods: [], scopes: [] };
    }
    const idx = map.index;
    const get = (arr: Cell[], c: SalesHeader) => (idx[c] == null ? null : arr[idx[c]!]);
    const rows: ParsedRow[] = [];
    const seen = new Set<string>();
    let blankOwner = 0;
    let noParent = 0;
    let crossMonth = 0;
    for (let r = hdr + 1; r < aoa.length; r++) {
      const arr = aoa[r] ?? [];
      if (arr.every((c) => c == null || String(c).trim() === '')) continue;
      const line = r + 1;
      const rawDate = get(arr, '日期');
      const d = parseDateCell(rawDate);
      if (!d) {
        issues.badDate.push({ line, raw: str(rawDate) });
        continue;
      }
      const dims: Record<string, string> = {};
      for (const [h] of DIM_COLUMNS) dims[h] = str(get(arr, h));
      if (!dims['Listing负责人']) {
        dims['Listing负责人'] = UNFILLED_OWNER;
        blankOwner++;
      }
      if (!dims['父ASIN']) noParent++;
      if (d.from.slice(0, 7) !== d.to.slice(0, 7)) crossMonth++;
      const nums = NUM_COLUMNS.map(([h]) => {
        const p = parseNumber(get(arr, h));
        if (p.bad) issues.badNumber.push({ line, column: h, raw: str(get(arr, h)) });
        return p.v;
      });
      // 结算口径的指纹保持 M3 起的算法不变；其他口径在指纹中带上口径，避免与结算口径行冲突
      const key = [dims['国家'], dims['店铺'], d.from, d.to, dims['MSKU'], dims['SKU'], dims['ASIN'], dims['品名']];
      const fp = fnv1a64(scope ? [scope, ...key] : key);
      if (seen.has(fp)) {
        issues.fileDuplicates++;
        continue;
      }
      seen.add(fp);
      const values = [
        ...DIM_COLUMNS.flatMap(([h, c]) => (c === 'date_raw' ? [str(rawDate) || d.from, d.from, d.to] : [dims[h]])),
        ...nums,
      ];
      rows.push({ fp, period: d.from.slice(0, 7), scope, values });
    }
    if (blankOwner) issues.warnings.push(`${blankOwner} 行缺少 Listing负责人，已记为“${UNFILLED_OWNER}”`);
    if (noParent) issues.warnings.push(`${noParent} 行缺少父ASIN，无法参与按父 ASIN 的业绩归属与指标`);
    if (crossMonth) issues.warnings.push(`${crossMonth} 行的日期区间跨月，按起始日所在月份归期`);
    if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个数值单元格无法解析，已按 0 处理`);
    const periods = [...new Set(rows.map((r) => r.period))].sort();
    return { rows, issues, periods, scopes: [scope] };
  },
  };
}

export const salesImporter = makeSalesImporter('settlement');
export const shippingSalesImporter = makeSalesImporter('shipping');
