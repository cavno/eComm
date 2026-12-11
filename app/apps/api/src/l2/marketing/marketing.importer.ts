import { emptyIssues, Importer, ParsedRow, ParseIssues } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, locateHeader, parseDateCell, parseNumber, parseYearMonth } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';

const str = (v: Cell | undefined | null) => (v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim());
const num = (issues: ParseIssues, line: number, column: string, v: Cell | undefined | null) => {
  const p = parseNumber(v);
  if (p.bad) issues.badNumber.push({ line, column, raw: str(v) });
  return Math.abs(p.v);
};

function run<H extends string>(spec: HeaderSpec<H>, aoa: Cell[][], row: (get: (arr: Cell[], c: H) => Cell | null, arr: Cell[], line: number, issues: ParseIssues) => ParsedRow | null) {
  const issues = emptyIssues();
  if (!aoa.length) return { fatal: '文件为空', rows: [], issues, periods: [], scopes: [''] };
  const { row: hdr, map } = locateHeader(spec, aoa);
  issues.unknown = map.unknown;
  issues.missing = map.missing;
  if (map.requiredMissing.length) return { fatal: `缺少关键列：${map.requiredMissing.join('、')}`, rows: [], issues, periods: [], scopes: [''] };
  const get = (arr: Cell[], c: H) => (map.index[c] == null ? null : arr[map.index[c]!]);
  const rows: ParsedRow[] = [];
  const seen = new Set<string>();
  for (let r = hdr + 1; r < aoa.length; r++) {
    const arr = aoa[r] ?? [];
    if (arr.every((c) => c == null || String(c).trim() === '')) continue;
    const x = row(get, arr, r + 1, issues);
    if (!x) continue;
    if (seen.has(x.fp)) {
      issues.fileDuplicates++;
      continue;
    }
    seen.add(x.fp);
    rows.push(x);
  }
  if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个数值单元格无法解析，已按 0 处理`);
  return { rows, issues, periods: [...new Set(rows.map((r) => r.period))].sort(), scopes: [''] };
}

// ───────── 归因明细 ─────────
type AH = '日期' | '归因方式' | '标识' | '发布商' | '父ASIN' | '点击量' | '详情页浏览' | '加购数' | '订单数' | '销量' | '销售额';
const A_HEADERS: AH[] = ['日期', '归因方式', '标识', '发布商', '父ASIN', '点击量', '详情页浏览', '加购数', '订单数', '销量', '销售额'];
const A_SPEC: HeaderSpec<AH> = {
  columns: A_HEADERS,
  required: ['日期', '标识', '订单数', '销售额'],
  aliases: [
    ['标签', '标识'],
    ['归因标签', '标识'],
    ['优惠码', '标识'],
    ['tag', '标识'],
    ['渠道', '发布商'],
    ['publisher', '发布商'],
    ['点击', '点击量'],
    ['clicks', '点击量'],
    ['详情页浏览量', '详情页浏览'],
    ['detail page views', '详情页浏览'],
    ['加入购物车', '加购数'],
    ['add to carts', '加购数'],
    ['购买数', '订单数'],
    ['purchases', '订单数'],
    ['units sold', '销量'],
    ['product sales', '销售额'],
    ['父asin', '父ASIN'],
  ],
  prefixes: ['销售额'],
};
const METHOD: Record<string, 'tag' | 'code' | 'link'> = { 标签: 'tag', tag: 'tag', attribution: 'tag', 优惠码: 'code', 促销码: 'code', code: 'code', promo: 'code', 链接: 'link', link: 'link' };

/** 归因明细：Amazon Attribution 报表（标签）与优惠码使用汇总（订单报表按促销码汇总），日 × 标识；金额为人民币。 */
export const attributionImporter: Importer = {
  code: 'mkt_attribution',
  name: '站外归因明细',
  module: 'l2_marketing',
  table: 'l2_marketing.attribution',
  description: 'Amazon Attribution 报表（标签）与优惠码使用汇总：日 × 归因方式 × 标识的点击、详情页浏览、加购、订单、销量、销售额（人民币）；按营销活动登记的标识 / 优惠码归到活动',
  expectedHeaders: A_HEADERS,
  requiredHeaders: ['日期', '标识', '订单数', '销售额'],
  columns: ['day', 'method', 'ident', 'publisher', 'parent_asin', 'clicks', 'dpv', 'atc', 'orders', 'units', 'sales'],
  columnLabels: A_HEADERS,
  parse(aoa) {
    let badMethod = 0;
    const res = run(A_SPEC, aoa, (get, arr, line, issues) => {
      const d = parseDateCell(get(arr, '日期'));
      if (!d || d.from !== d.to) {
        issues.badDate.push({ line, raw: str(get(arr, '日期')) });
        return null;
      }
      const ident = str(get(arr, '标识')).toUpperCase();
      if (!ident) return null;
      const mraw = str(get(arr, '归因方式')).toLowerCase();
      const method = mraw ? METHOD[mraw] : 'tag';
      if (!method) {
        badMethod++;
        return null;
      }
      const publisher = str(get(arr, '发布商'));
      const parent = str(get(arr, '父ASIN')).toUpperCase();
      return {
        fp: fnv1a64(['attr', d.from, method, ident, publisher, parent]),
        period: d.from.slice(0, 7),
        scope: '',
        values: [d.from, method, ident, publisher, parent, ...(['点击量', '详情页浏览', '加购数', '订单数', '销量', '销售额'] as AH[]).map((h) => num(issues, line, h, get(arr, h)))],
      };
    });
    if (badMethod) res.issues.warnings.push(`${badMethod} 行归因方式无法识别（应为 标签 / 优惠码 / 链接），已跳过`);
    return res;
  },
};

// ───────── 邮件发送 ─────────
type EH = '发送日期' | '邮件名称' | '活动编码' | '负责人工号' | '发送数' | '送达数' | '打开数' | '点击数' | '退订数';
const E_HEADERS: EH[] = ['发送日期', '邮件名称', '活动编码', '负责人工号', '发送数', '送达数', '打开数', '点击数', '退订数'];
const E_SPEC: HeaderSpec<EH> = {
  columns: E_HEADERS,
  required: ['发送日期', '邮件名称', '负责人工号', '送达数', '打开数'],
  aliases: [
    ['日期', '发送日期'],
    ['主题', '邮件名称'],
    ['subject', '邮件名称'],
    ['营销活动', '活动编码'],
    ['负责人', '负责人工号'],
    ['sent', '发送数'],
    ['delivered', '送达数'],
    ['唯一打开', '打开数'],
    ['unique opens', '打开数'],
    ['唯一点击', '点击数'],
    ['unique clicks', '点击数'],
    ['unsubscribes', '退订数'],
  ],
};

/** 邮件发送（EDM 平台导出，每次发送一行）：送达、唯一打开、唯一点击、退订；按负责人工号汇总打开率 / 点击率。 */
export const edmSendsImporter: Importer = {
  code: 'mkt_edm_sends',
  name: '邮件发送统计（EDM）',
  module: 'l2_marketing',
  table: 'l2_marketing.edm_sends',
  description: 'EDM 平台导出的每次发送：发送日期、邮件名称、关联活动编码、负责人工号、发送 / 送达 / 唯一打开 / 唯一点击 / 退订（只含汇总，不含收件人）',
  expectedHeaders: E_HEADERS,
  requiredHeaders: ['发送日期', '邮件名称', '负责人工号', '送达数', '打开数'],
  columns: ['send_date', 'subject', 'campaign_code', 'owner_emp_no', 'sent', 'delivered', 'opens', 'clicks', 'unsubs'],
  columnLabels: E_HEADERS,
  parse(aoa) {
    let bad = 0;
    const res = run(E_SPEC, aoa, (get, arr, line, issues) => {
      const d = parseDateCell(get(arr, '发送日期'));
      if (!d || d.from !== d.to) {
        issues.badDate.push({ line, raw: str(get(arr, '发送日期')) });
        return null;
      }
      const subject = str(get(arr, '邮件名称'));
      const owner = str(get(arr, '负责人工号')).toUpperCase();
      if (!subject || !owner) return null;
      const v = (['发送数', '送达数', '打开数', '点击数', '退订数'] as EH[]).map((h) => Math.round(num(issues, line, h, get(arr, h))));
      if (v[0] && v[1] > v[0]) v[0] = v[1];
      if (v[2] > v[1] || v[3] > v[2]) bad++;
      return { fp: fnv1a64(['edm', d.from, subject, owner]), period: d.from.slice(0, 7), scope: '', values: [d.from, subject, str(get(arr, '活动编码')).toUpperCase(), owner, ...v] };
    });
    if (bad) res.issues.warnings.push(`${bad} 行打开数大于送达数或点击数大于打开数，请检查是否混用了总打开 / 唯一打开`);
    return res;
  },
};

// ───────── 会员与私域 ─────────
type MH = '月份' | '平台' | '类型' | '负责人工号' | '期末会员数' | '新增会员' | '流失会员' | '活跃会员';
const M_HEADERS: MH[] = ['月份', '平台', '类型', '负责人工号', '期末会员数', '新增会员', '流失会员', '活跃会员'];
const M_SPEC: HeaderSpec<MH> = {
  columns: M_HEADERS,
  required: M_HEADERS,
  aliases: [
    ['期间', '月份'],
    ['社群', '平台'],
    ['渠道', '平台'],
    ['负责人', '负责人工号'],
    ['会员数', '期末会员数'],
    ['新增', '新增会员'],
    ['流失', '流失会员'],
    ['退出', '流失会员'],
    ['活跃', '活跃会员'],
  ],
};
const KIND: Record<string, 'edm' | 'community'> = { edm: 'edm', 邮件: 'edm', 邮件列表: 'edm', community: 'community', 社区: 'community', 社群: 'community' };

/** 会员与私域（月 × 平台）：期末会员、新增、流失、活跃（只存汇总与匿名统计，遵守数据合规）。 */
export const memberMonthlyImporter: Importer = {
  code: 'mkt_members',
  name: '会员与私域（月）',
  module: 'l2_marketing',
  table: 'l2_marketing.member_monthly',
  description: '邮件列表 / 社群平台的月度汇总：期末会员数、新增、流失、活跃会员（只存汇总与匿名统计，不导入个人信息）',
  expectedHeaders: M_HEADERS,
  requiredHeaders: M_HEADERS,
  columns: ['month', 'platform', 'kind', 'owner_emp_no', 'members_end', 'joined', 'left_count', 'active_count'],
  columnLabels: M_HEADERS,
  parse(aoa) {
    let badKind = 0;
    const res = run(M_SPEC, aoa, (get, arr, line, issues) => {
      const ym = parseYearMonth(get(arr, '月份'));
      if (!ym) {
        issues.badDate.push({ line, raw: str(get(arr, '月份')) });
        return null;
      }
      const platform = str(get(arr, '平台'));
      const kind = KIND[str(get(arr, '类型')).toLowerCase()];
      if (!kind) {
        badKind++;
        return null;
      }
      const owner = str(get(arr, '负责人工号')).toUpperCase();
      if (!platform || !owner) return null;
      return {
        fp: fnv1a64(['member', ym, platform]),
        period: ym,
        scope: '',
        values: [ym, platform, kind, owner, ...(['期末会员数', '新增会员', '流失会员', '活跃会员'] as MH[]).map((h) => Math.round(num(issues, line, h, get(arr, h))))],
      };
    });
    if (badKind) res.issues.warnings.push(`${badKind} 行类型无法识别（应为 邮件列表 / 社群），已跳过`);
    return res;
  },
};
