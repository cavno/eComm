import { emptyIssues, Importer, ParsedRow, ParseResult } from '../../platform/ingest/importer';
import { fnv1a64, matchKey, parseDateCell, parseNumber } from '../../platform/ingest/normalize';
import { Cell, unflattenJson } from '../../platform/ingest/parse';

/**
 * ABA 热门搜索词（Brand Analytics · Search Terms）：一个搜索词一行，搜索频率排名（SFR）+ 点击最多的前三个 ASIN 及其点击份额 / 转化份额。
 * 市场尽调（结构维：前三点击份额 = 词级寡头度）与关键词节奏（周 SFR 序列）共用。
 *
 * 支持三种文件：
 *   ① 卖家平台「品牌分析 → 热门搜索词」下载的 CSV / XLSX（旧版“#1 Clicked ASIN / #1 Click Share”或新版“Top Clicked Product #1: Click Share”，中文表头亦可）；
 *      表头前的“Reporting Range=…”说明行会被跳过；
 *   ② SP-API GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT 的 JSON（dataByDepartmentAndSearchTerm，每词 × 点击排名一行，这里还原成每词一行）；
 *   ③ 手工整理的“搜索词, 搜索频率排名, …”同样表头的表格。
 * 全站报告每周数百万词，请在卖家平台按核心词筛选后下载；SP-API 全量报告只导入需要的部分。
 *
 * 批次标签：“站点 截止日 周期”，如 “US 2026-11-28 WEEK”（缺省 US、周报；截止日缺省取文件里的报告日期 / dataEndTime）。
 */

const s = (v: unknown) => (v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim());
const fail = (fatal: string): ParseResult => ({ fatal, rows: [], issues: emptyIssues(), periods: [], scopes: [] });
const share = (v: unknown) => {
  const p = parseNumber(v);
  if (p.blank) return 0;
  // parseNumber 已把“35.2%”换成 0.352；不带 % 的 35.2 视为百分数
  return !s(v).includes('%') && p.v > 1 ? p.v / 100 : p.v;
};

export function parseAbaLabel(label: string) {
  const t = (label ?? '').trim().toUpperCase();
  const day = /(\d{4}-\d{2}-\d{2})/.exec(t)?.[1] ?? null;
  const range = /\b(WEEK|MONTH|QUARTER)\b/.exec(t)?.[1] ?? null;
  const site = /(?:^|[^A-Z])([A-Z]{2})(?:[^A-Z]|$)/.exec(t.replace(/\b(WEEK|MONTH|QUARTER)\b/g, ' '))?.[1] ?? null;
  return { day, range, site };
}

type Col = 'term' | 'sfr' | 'dept' | 'date' | `asin${1 | 2 | 3}` | `cs${1 | 2 | 3}` | `vs${1 | 2 | 3}`;

/** 表头 → 列：搜索词 / SFR / 部门 / 报告日期，以及 #1–#3 的 ASIN、点击份额、转化份额（品牌、标题列忽略）。 */
export function abaColumn(header: unknown): Col | null {
  const k = matchKey(header);
  if (!k) return null;
  const rank = /#?([123])(?![0-9])/.exec(k)?.[1];
  const isConv = /conversionshare|转化份额|转化共享|转化率份额/.test(k);
  const isClick = !isConv && /clickshare|点击份额|点击共享/.test(k);
  if (rank && (isConv || isClick)) return `${isConv ? 'vs' : 'cs'}${rank}` as Col;
  if (rank && /asin/.test(k) && !/title|标题|名称|品牌|brand/.test(k)) return `asin${rank}` as Col;
  if (/searchfrequencyrank|搜索频率排名|搜索频率排行/.test(k)) return 'sfr';
  if (/^(searchterm|搜索词|搜索术语|客户搜索词|关键词)$/.test(k)) return 'term';
  if (/^(department|部门|类别)$/.test(k)) return 'dept';
  if (/^(reportingdate|报告日期|日期|周结束日期|weekenddate)$/.test(k)) return 'date';
  return null;
}

interface AbaRec {
  term: string;
  sfr: number;
  dept: string;
  date: string | null;
  asins: string[];
  cs: number[];
  vs: number[];
}

function fromTable(aoa: Cell[][]): { recs: AbaRec[]; badNumber: { line: number; column: string; raw: string }[] } | string {
  let hdr = -1;
  let map: Partial<Record<Col, number>> = {};
  for (let i = 0; i < Math.min(10, aoa.length); i++) {
    const m: Partial<Record<Col, number>> = {};
    (aoa[i] ?? []).forEach((h, j) => {
      const c = abaColumn(h);
      if (c && m[c] == null) m[c] = j;
    });
    if (m.term != null && m.sfr != null) {
      hdr = i;
      map = m;
      break;
    }
  }
  if (hdr < 0) return '没有找到“搜索词”与“搜索频率排名”两列（ABA 热门搜索词下载文件或同样表头的表格）';
  if (map.cs1 == null) return '缺少“#1 点击份额”列';
  const recs: AbaRec[] = [];
  const badNumber: { line: number; column: string; raw: string }[] = [];
  for (let r = hdr + 1; r < aoa.length; r++) {
    const a = aoa[r] ?? [];
    const term = s(a[map.term!]).toLowerCase();
    if (!term) continue;
    const sfr = parseNumber(a[map.sfr!]);
    if (sfr.bad || sfr.blank) {
      badNumber.push({ line: r + 1, column: '搜索频率排名', raw: s(a[map.sfr!]) });
      continue;
    }
    const pick = (c: Col) => (map[c] == null ? null : a[map[c]!]);
    const d = map.date != null ? parseDateCell(a[map.date]) : null;
    recs.push({
      term,
      sfr: sfr.v,
      dept: s(pick('dept')),
      date: d?.to ?? null,
      asins: [1, 2, 3].map((i) => s(pick(`asin${i}` as Col)).toUpperCase()),
      cs: [1, 2, 3].map((i) => share(pick(`cs${i}` as Col))),
      vs: [1, 2, 3].map((i) => share(pick(`vs${i}` as Col))),
    });
  }
  return { recs, badNumber };
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});

function fromJson(aoa: Cell[][]): { recs: AbaRec[]; end: string | null; range: string | null; site: string | null } | string {
  const root = obj(unflattenJson(aoa));
  const spec = obj(root.reportSpecification);
  const list = Array.isArray(root.dataByDepartmentAndSearchTerm) ? (root.dataByDepartmentAndSearchTerm as unknown[]) : null;
  if (!list) return '文件里没有 dataByDepartmentAndSearchTerm，请确认是 GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT 的报告文件';
  const end = /^(\d{4}-\d{2}-\d{2})/.exec(s(spec.dataEndTime))?.[1] ?? null;
  const range = s(obj(spec.reportOptions).reportPeriod).toUpperCase() || null;
  const mk = Array.isArray(spec.marketplaceIds) ? s((spec.marketplaceIds as unknown[])[0]) : '';
  const byTerm = new Map<string, AbaRec>();
  for (const x of list) {
    const o = obj(x);
    const term = s(o.searchTerm).toLowerCase();
    const rank = Number(o.clickShareRank);
    if (!term || !(rank >= 1 && rank <= 3)) continue;
    const key = `${s(o.departmentName)}|${term}`;
    let r = byTerm.get(key);
    if (!r) {
      r = { term, sfr: Number(o.searchFrequencyRank) || 0, dept: s(o.departmentName), date: end, asins: ['', '', ''], cs: [0, 0, 0], vs: [0, 0, 0] };
      byTerm.set(key, r);
    }
    r.asins[rank - 1] = s(o.clickedAsin).toUpperCase();
    r.cs[rank - 1] = Number(o.clickShare) || 0;
    r.vs[rank - 1] = Number(o.conversionShare) || 0;
  }
  return { recs: [...byTerm.values()], end, range, site: MARKETPLACE_SITE[mk] ?? null };
}

/** marketplaceId → 站点（常用站点） */
const MARKETPLACE_SITE: Record<string, string> = {
  ATVPDKIKX0DER: 'US', A2EUQ1WTGCTBG2: 'CA', A1AM78C64UM0Y8: 'MX', A1F83G8C2ARO7P: 'UK', A1PA6795UKMFR9: 'DE', A13V1IB3VIYZZH: 'FR',
  APJ6JRA9NG5V4: 'IT', A1RKKUPIHCS9HS: 'ES', A1VC38T7YXB528: 'JP', A39IBJ37TRP1C6: 'AU',
};

export const abaImporter: Importer = {
  code: 'aba_search_terms',
  name: 'ABA 热门搜索词（品牌分析）',
  module: 'l2_keywords',
  table: 'l2_keywords.aba_terms',
  description:
    '品牌分析「热门搜索词」：搜索词、搜索频率排名（SFR）、点击最多的前三个 ASIN 及点击份额 / 转化份额。卖家平台下载的 CSV / XLSX（按核心词筛选后下载）或 SP-API 品牌分析搜索词报告 JSON。市场尽调的结构维（前三点击份额）按核心词自动取数',
  expectedHeaders: ['搜索词', '搜索频率排名', '#1 已点击的 ASIN', '#1 点击份额', '#1 转化份额', '#2 …', '#3 …'],
  requiredHeaders: ['搜索词', '搜索频率排名', '#1 点击份额'],
  columns: ['report_date', 'range_type', 'marketplace', 'department', 'search_term', 'sfr', 'asin1', 'cs1', 'vs1', 'asin2', 'cs2', 'vs2', 'asin3', 'cs3', 'vs3'],
  columnLabels: ['报告截止日', '周期', '站点', '部门', '搜索词', 'SFR', '#1 ASIN', '#1 点击份额', '#1 转化份额', '#2 ASIN', '#2 点击份额', '#2 转化份额', '#3 ASIN', '#3 点击份额', '#3 转化份额'],
  labelMeaning: '站点 截止日 周期，如 US 2026-11-28 WEEK（截止日可留空，取文件里的报告日期）',
  parse(aoa, ctx) {
    if (!aoa.length) return fail('文件为空');
    const lab = parseAbaLabel(ctx.label);
    const isJson = aoa.some((r) => typeof r?.[0] === 'string' && (r[0] as string).startsWith('$'));
    let recs: AbaRec[];
    let site = lab.site;
    let range = lab.range;
    let fileEnd: string | null = null;
    const issues = emptyIssues();
    if (isJson) {
      const j = fromJson(aoa);
      if (typeof j === 'string') return fail(j);
      recs = j.recs;
      site = site ?? j.site;
      range = range ?? j.range;
      fileEnd = j.end;
    } else {
      const t = fromTable(aoa);
      if (typeof t === 'string') return fail(t);
      recs = t.recs;
      issues.badNumber = t.badNumber;
    }
    site = site ?? 'US';
    range = range ?? 'WEEK';
    const rows: ParsedRow[] = [];
    const seen = new Set<string>();
    let noDate = 0;
    for (const r of recs) {
      const day = lab.day ?? r.date ?? fileEnd;
      if (!day) {
        noDate++;
        continue;
      }
      const fp = fnv1a64(['aba', site, range, day, r.dept, r.term]);
      if (seen.has(fp)) {
        issues.fileDuplicates++;
        continue;
      }
      seen.add(fp);
      rows.push({
        fp,
        period: day.slice(0, 7),
        scope: '',
        values: [day, range, site, r.dept, r.term, r.sfr, r.asins[0], r.cs[0], r.vs[0], r.asins[1], r.cs[1], r.vs[1], r.asins[2], r.cs[2], r.vs[2]],
      });
    }
    if (noDate) issues.warnings.push(`${noDate} 个搜索词没有报告日期，已跳过：请在批次标签里填截止日（如 US 2026-11-28 WEEK）`);
    if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 行搜索频率排名无法解析，已跳过`);
    return { rows, issues, periods: [...new Set(rows.map((r) => r.period))].sort(), scopes: [''] };
  },
};
