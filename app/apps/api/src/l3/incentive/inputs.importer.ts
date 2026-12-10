import { emptyIssues, Importer, ParsedRow } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, locateHeader, parseNumber, parseYearMonth } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';

const str = (v: Cell | undefined) => (v == null ? '' : String(v).trim());

/** “类型：细分” → [类型, 细分]（全角或半角冒号）。 */
export function splitType(raw: string): [string, string] {
  const i = raw.search(/[：:]/);
  return i < 0 ? [raw.trim(), ''] : [raw.slice(0, i).trim(), raw.slice(i + 1).trim()];
}

type EventHeader = '类型' | '月份' | '父ASIN' | '父体名称' | '员工' | '数值' | '说明';
const EVENT_SPEC: HeaderSpec<EventHeader> = {
  columns: ['类型', '月份', '父ASIN', '父体名称', '员工', '数值', '说明'],
  required: ['类型', '月份'],
  custom: (k) => {
    if (k === '类型' || k === '事件类型') return '类型';
    if (k === '月份' || k === '年月') return '月份';
    if (k === '父asin') return '父ASIN';
    if (k === '父体名称' || k === '父品名') return '父体名称';
    if (k === '员工' || k === '工号' || k === '姓名') return '员工';
    if (k === '数值' || k === '金额' || k === '次数') return '数值';
    if (k === '说明' || k === '备注') return '说明';
    return null;
  },
};

/**
 * 07 扣减与事件输入：库龄货值（按父 ASIN）、账户健康红色事件（按员工）、开发事件（类型“开发事件：立项通过”等，数值为次数）。
 * 类型按冒号拆成 event_type / event_key；员工列可填工号或姓名。
 */
export const eventsImporter: Importer = {
  code: 'incentive_events',
  name: '扣减与事件输入',
  module: 'l3_incentive',
  table: 'l3_incentive.events',
  description: '提成扣减与事件：库龄 > 180 天货值、账户健康红色事件、开发里程碑事件等；类型可写成“大类：细分”',
  expectedHeaders: ['类型', '月份', '父ASIN', '父体名称', '员工', '数值', '说明'],
  requiredHeaders: ['类型', '月份'],
  columns: ['event_type', 'event_key', 'parent_asin', 'parent_name', 'emp_ref', 'value', 'note'],
  columnLabels: ['类型', '细分', '父ASIN', '父体名称', '员工', '数值', '说明'],
  parse(aoa) {
    const issues = emptyIssues();
    if (!aoa.length) return { fatal: '文件为空', rows: [], issues, periods: [], scopes: [''] };
    const { row: hdr, map } = locateHeader(EVENT_SPEC, aoa);
    issues.unknown = map.unknown;
    issues.missing = map.missing;
    if (map.requiredMissing.length) return { fatal: `缺少关键列：${map.requiredMissing.join('、')}`, rows: [], issues, periods: [], scopes: [''] };
    const get = (arr: Cell[], c: EventHeader) => (map.index[c] == null ? null : arr[map.index[c]!]);
    const rows: ParsedRow[] = [];
    const seen = new Set<string>();
    for (let r = hdr + 1; r < aoa.length; r++) {
      const arr = aoa[r] ?? [];
      if (arr.every((c) => c == null || String(c).trim() === '')) continue;
      const line = r + 1;
      const ym = parseYearMonth(get(arr, '月份'));
      if (!ym) {
        issues.badDate.push({ line, raw: str(get(arr, '月份')) });
        continue;
      }
      const [type, key] = splitType(str(get(arr, '类型')));
      const rawVal = get(arr, '数值');
      const p = parseNumber(rawVal);
      if (p.bad) issues.badNumber.push({ line, column: '数值', raw: str(rawVal) });
      const vals = [type, key, str(get(arr, '父ASIN')), str(get(arr, '父体名称')), str(get(arr, '员工')), p.blank ? null : p.v, str(get(arr, '说明'))];
      const fp = fnv1a64([ym, type, key, vals[2], vals[4], vals[6]]);
      if (seen.has(fp)) {
        issues.fileDuplicates++;
        continue;
      }
      seen.add(fp);
      rows.push({ fp, period: ym, scope: '', values: vals });
    }
    return { rows, issues, periods: [...new Set(rows.map((r) => r.period))].sort(), scopes: [''] };
  },
};

type MetricHeader = '类型' | '月份' | '对象' | '数值';
const METRIC_SPEC: HeaderSpec<MetricHeader> = {
  columns: ['类型', '月份', '对象', '数值'],
  required: ['类型', '月份', '对象', '数值'],
  custom: (k) => {
    if (k === '类型' || k === '指标类型') return '类型';
    if (k === '月份' || k === '年月') return '月份';
    if (k === '对象' || k === '员工' || k === '工号' || k === '姓名') return '对象';
    if (k === '数值' || k === '指标' || k === '指标值') return '数值';
    return null;
  },
};

/** “长尾词ACOS=24%；广告前毛利率=36%” → { 长尾词ACOS: 0.24, 广告前毛利率: 0.36 }；无法解析的项返回在 bad 中。 */
export function parseKv(raw: string): { metrics: Record<string, number>; bad: string[] } {
  const metrics: Record<string, number> = {};
  const bad: string[] = [];
  for (const part of raw.split(/[；;]/)) {
    const s = part.trim();
    if (!s) continue;
    const i = s.search(/[=＝:：]/);
    if (i < 0) {
      bad.push(s);
      continue;
    }
    const name = s.slice(0, i).trim();
    const p = parseNumber(s.slice(i + 1).trim());
    if (!name || p.bad || p.blank) bad.push(s);
    else metrics[name] = p.v;
  }
  return { metrics, bad };
}

/**
 * 08 专项指标输入：广告门槛、计划、采购等按人按月的指标，数值列为“名称=值；名称=值”。
 * 月份不是 YYYY-MM 的行（如“固定费用分摊 / 每月”）不导入：固定费用以提成方案参数为准。
 */
export const metricInputsImporter: Importer = {
  code: 'incentive_metrics',
  name: '专项指标输入',
  module: 'l3_incentive',
  table: 'l3_incentive.metric_inputs',
  description: '按人按月的专项指标（广告门槛、计划、采购等），数值列格式“名称=值；名称=值”，百分数自动换算',
  expectedHeaders: ['类型', '月份', '对象', '数值'],
  requiredHeaders: ['类型', '月份', '对象', '数值'],
  columns: ['input_type', 'subject', 'metrics', 'raw'],
  columnLabels: ['类型', '对象', '指标', '原文'],
  parse(aoa) {
    const issues = emptyIssues();
    if (!aoa.length) return { fatal: '文件为空', rows: [], issues, periods: [], scopes: [''] };
    const { row: hdr, map } = locateHeader(METRIC_SPEC, aoa);
    issues.unknown = map.unknown;
    issues.missing = map.missing;
    if (map.requiredMissing.length) return { fatal: `缺少关键列：${map.requiredMissing.join('、')}`, rows: [], issues, periods: [], scopes: [''] };
    const get = (arr: Cell[], c: MetricHeader) => arr[map.index[c]!];
    const rows: ParsedRow[] = [];
    const skipped: string[] = [];
    const seen = new Set<string>();
    for (let r = hdr + 1; r < aoa.length; r++) {
      const arr = aoa[r] ?? [];
      if (arr.every((c) => c == null || String(c).trim() === '')) continue;
      const line = r + 1;
      const type = str(get(arr, '类型'));
      const ym = parseYearMonth(get(arr, '月份'));
      if (!ym) {
        skipped.push(`第 ${line} 行「${type} / ${str(get(arr, '月份'))}」`);
        continue;
      }
      const subject = str(get(arr, '对象'));
      const raw = str(get(arr, '数值'));
      const { metrics, bad } = parseKv(raw);
      for (const b of bad) issues.badNumber.push({ line, column: '数值', raw: b });
      const fp = fnv1a64([ym, type, subject]);
      if (seen.has(fp)) {
        issues.fileDuplicates++;
        continue;
      }
      seen.add(fp);
      rows.push({ fp, period: ym, scope: '', values: [type, subject, JSON.stringify(metrics), raw] });
    }
    if (skipped.length) issues.warnings.push(`${skipped.length} 行月份不是具体年月，未导入（固定费用分摊以提成方案参数为准）：${skipped.join('、')}`);
    return { rows, issues, periods: [...new Set(rows.map((r) => r.period))].sort(), scopes: [''] };
  },
};
