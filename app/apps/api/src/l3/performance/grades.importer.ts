import { emptyIssues, Importer, ParsedRow } from '../../platform/ingest/importer';
import { fnv1a64, matchKey, parseYearMonth } from '../../platform/ingest/normalize';

/** 考核结果（宽表）：工号、姓名，之后每列一个月份（YYYY-MM / YYYYMM / YYYY年M月），值为绩效等级。 */
export const gradesImporter: Importer = {
  code: 'perf_grades',
  name: '考核结果（绩效等级）',
  module: 'l3_performance',
  table: 'l3_performance.grades',
  description: '每人每月绩效等级；每个月份一列（宽表），等级为 S / A / B / C / D 等，系数在提成通用设置中配置',
  expectedHeaders: ['工号', '姓名', '2026-09', '2026-10', '…'],
  requiredHeaders: ['工号'],
  columns: ['emp_no', 'emp_name', 'grade'],
  columnLabels: ['工号', '姓名', '等级'],
  parse(aoa) {
    const issues = emptyIssues();
    const empty = { rows: [], issues, periods: [], scopes: [''] };
    if (!aoa.length) return { ...empty, fatal: '文件为空' };
    let hdr = -1;
    for (let i = 0; i < Math.min(10, aoa.length); i++) if ((aoa[i] ?? []).some((h) => matchKey(h) === '工号')) { hdr = i; break; }
    if (hdr < 0) return { ...empty, fatal: '缺少关键列：工号' };
    const header = aoa[hdr];
    const iNo = header.findIndex((h) => matchKey(h) === '工号');
    const iName = header.findIndex((h) => matchKey(h) === '姓名');
    const months: [number, string][] = [];
    header.forEach((h, i) => {
      const ym = parseYearMonth(h);
      if (ym) months.push([i, ym]);
      else if (i !== iNo && i !== iName && String(h ?? '').trim()) issues.unknown.push(String(h));
    });
    if (!months.length) return { ...empty, fatal: '没有识别到月份列（表头应为 YYYY-MM）' };
    const rows: ParsedRow[] = [];
    for (let r = hdr + 1; r < aoa.length; r++) {
      const arr = aoa[r] ?? [];
      const empNo = String(arr[iNo] ?? '').trim();
      if (!empNo) continue;
      const name = iName >= 0 ? String(arr[iName] ?? '').trim() : '';
      for (const [i, ym] of months) {
        const g = String(arr[i] ?? '').trim().toUpperCase();
        if (!g) continue;
        rows.push({ fp: fnv1a64([empNo, ym]), period: ym, scope: '', values: [empNo, name, g] });
      }
    }
    return { rows, issues, periods: [...new Set(rows.map((r) => r.period))].sort(), scopes: [''] };
  },
};
