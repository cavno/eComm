import { emptyIssues, Importer, ParsedRow, ParseIssues, ParseResult } from '../../platform/ingest/importer';
import { fnv1a64, HeaderSpec, locateHeader, parseNumber } from '../../platform/ingest/normalize';
import { Cell } from '../../platform/ingest/parse';
import { parseTxnTime } from '../finance/settlement.importer';
import { spFbaInventoryImporter } from './fba.sp.importer';

const str = (v: Cell | undefined | null) => (v == null ? '' : v instanceof Date ? v.toISOString() : String(v).trim());

/**
 * 领星的组合列（“到货量/采购量”“创建人/创建时间”“品名/SKU”）：单元格里两个值用换行或“/”分隔。
 * at = 'first' 取第一个分隔符（右侧可能是带“/”的日期），'last' 取最后一个（左侧可能是带“/”的品名）。
 */
export function splitPair(v: Cell | null | undefined, at: 'first' | 'last' = 'first'): [string, string] {
  const s = str(v);
  if (!s) return ['', ''];
  const nl = s.indexOf('\n');
  if (nl >= 0) return [s.slice(0, nl).trim(), s.slice(nl + 1).trim()];
  const i = at === 'first' ? s.indexOf('/') : s.lastIndexOf('/');
  return i < 0 ? [s, ''] : [s.slice(0, i).trim(), s.slice(i + 1).trim()];
}

const ts = (v: Cell | string | null | undefined) => (v == null || v === '' ? null : parseTxnTime(v as Cell)?.ts ?? null);
const day = (v: Cell | string | null | undefined) => (v == null || v === '' ? null : parseTxnTime(v as Cell)?.day ?? null);

interface Ctx<H extends string> {
  get: (arr: Cell[], c: H) => Cell | null;
  has: (c: H) => boolean;
  num: (arr: Cell[], c: H, line: number) => number;
  numOrNull: (arr: Cell[], c: H, line: number) => number | null;
  issues: ParseIssues;
}

/** 领星导出的通用解析：定位表头、逐行回调；合并单元格（父项留空的续行）按 fillDown 列向下补齐。 */
function parseLx<H extends string>(
  spec: HeaderSpec<H>,
  aoa: Cell[][],
  opts: { fillDown?: readonly H[]; used: readonly H[] },
  row: (arr: Cell[], line: number, c: Ctx<H>) => ParsedRow | ParsedRow[] | null,
): ParseResult {
  const issues = emptyIssues();
  if (!aoa.length) return { fatal: '文件为空', rows: [], issues, periods: [], scopes: [] };
  const { row: hdr, map } = locateHeader(spec, aoa);
  issues.unknown = map.unknown;
  issues.missing = map.missing.filter((c) => opts.used.includes(c));
  if (map.requiredMissing.length) return { fatal: `缺少关键列：${map.requiredMissing.join('、')}`, rows: [], issues, periods: [], scopes: [] };
  const get = (arr: Cell[], c: H) => (map.index[c] == null ? null : (arr[map.index[c]!] ?? null));
  const c: Ctx<H> = {
    get,
    has: (h) => map.index[h] != null,
    num: (arr, h, line) => {
      const p = parseNumber(get(arr, h));
      if (p.bad) issues.badNumber.push({ line, column: h, raw: str(get(arr, h)) });
      return p.v;
    },
    numOrNull: (arr, h, line) => {
      const p = parseNumber(get(arr, h));
      if (p.bad) issues.badNumber.push({ line, column: h, raw: str(get(arr, h)) });
      return p.blank || p.bad ? null : p.v;
    },
    issues,
  };
  const rows: ParsedRow[] = [];
  const seen = new Set<string>();
  let prev: Cell[] | null = null;
  for (let r = hdr + 1; r < aoa.length; r++) {
    let arr = aoa[r] ?? [];
    if (arr.every((x) => x == null || String(x).trim() === '')) continue;
    if (opts.fillDown?.length && prev) {
      const fd = opts.fillDown.filter((h) => map.index[h] != null);
      if (fd.length && fd.every((h) => str(get(arr, h)) === '')) {
        arr = [...arr];
        for (const h of fd) arr[map.index[h]!] = get(prev, h);
      }
    }
    prev = arr;
    const out = row(arr, r + 1, c);
    for (const x of out == null ? [] : Array.isArray(out) ? out : [out]) {
      if (seen.has(x.fp)) {
        issues.fileDuplicates++;
        continue;
      }
      seen.add(x.fp);
      rows.push(x);
    }
  }
  if (issues.badNumber.length) issues.warnings.push(`${issues.badNumber.length} 个数值单元格无法解析，已按 0 处理`);
  if (issues.badDate.length) issues.warnings.push(`${issues.badDate.length} 行日期无法识别，已跳过`);
  return { rows, issues, periods: [...new Set(rows.map((x) => x.period))].sort(), scopes: [...new Set(rows.map((x) => x.scope))] };
}

/**
 * 领星“父项 / 子项”导出：父项表头 + 子项表头，每个父项行下面跟若干子项行（子项行不带单号）。
 * 找到子项表头时，把每个子项行拼到所属父项行后面，变成“父项 + 子项同一行”的二维表；没有子项的父项单独成一行。
 * 父项与子项本来就在同一行（或子项列带单号）的导出原样返回。重复出现的表头行跳过。
 */
export function unstackLx(aoa: Cell[][], parentKey: string, childKeys: string[]): Cell[][] {
  const cells = (r: Cell[] | undefined) => (r ?? []).map((x) => str(x));
  const pr = aoa.slice(0, 10).findIndex((r) => cells(r).includes(parentKey));
  if (pr < 0) return aoa;
  const isChildHeader = (r: Cell[] | undefined) => {
    const c = cells(r);
    return childKeys.every((k) => c.includes(k)) && !c.includes(parentKey);
  };
  const cr = aoa.findIndex((r, i) => i > pr && isChildHeader(r));
  if (cr < 0) return aoa;
  const pHdr = cells(aoa[pr]);
  while (pHdr.length && !pHdr[pHdr.length - 1]) pHdr.pop();
  const cHdr = cells(aoa[cr]);
  while (cHdr.length && !cHdr[cHdr.length - 1]) cHdr.pop();
  const keyIdx = pHdr.indexOf(parentKey);
  const pad = (r: Cell[], n: number) => Array.from({ length: n }, (_, i) => r[i] ?? null);
  const out: Cell[][] = [[...pHdr, ...cHdr]];
  let cur: Cell[] | null = null;
  let children = 0;
  const flush = () => {
    if (cur && !children) out.push(pad(cur, pHdr.length));
  };
  for (let r = pr + 1; r < aoa.length; r++) {
    const row = aoa[r] ?? [];
    const c = cells(row);
    if (c.every((x) => !x)) continue;
    if (c[keyIdx] === parentKey || isChildHeader(row)) continue;
    const key = c[keyIdx];
    // 子项行在父项单号的位置上是“图片”列：为空或是图片链接
    if (key && !/^https?:\/\//i.test(key)) {
      flush();
      cur = row;
      children = 0;
    } else if (cur) {
      out.push([...pad(cur, pHdr.length), ...pad(row, cHdr.length)]);
      children++;
    }
  }
  flush();
  return out;
}

const REPLACE_HINT = '单据会变化（到货量、状态），重复导入请选择“覆盖”模式，以最新文件为准';
const snapLabel = (label: string) => (/^\d{4}-\d{2}-\d{2}$/.test(label.trim()) ? label.trim() : null);

// ───────────────────────── 采购单（父项 + 子项同一行） ─────────────────────────

const PO_PARENT = [
  '采购单号', '1688订单号', '配送择优策略', '配送方式', '供应商', '采购仓库', '采购方', '采购员', '采购总额/付款状态', '运费', '1688账号', '1688开票设置',
  '1688应付', '1688运费', '物流信息', '到货量/采购量', '单据备注', '1688留言', '创建时间', '下单时间', '采购状态', '总产品毛重(g)', '跟单记录', '结算描述',
] as const;
const PO_CHILD = [
  '图片', '业务标识', '明细编号', '款名/SPU', '品名/SKU', '品名/SKU 组合', '属性', '店铺', 'MSKU/FNSKU', '库龄', '识别码', '型号', '品牌', '分类', '产品材质',
  '单位', '单价', '含税单价', '供应商报价', '参考价', '单位费用', '含费用采购价', '参考价（含费用）', '采购金额', '产品采购成本', '参考采购量', '采购量',
  '单箱数量', '箱数', '箱规名称', '箱子尺寸(cm)', '箱子毛重(kg)', '单品毛重(g)', '税率', '税额', '货值', '价税合计', '到货量', '超量收货量', '待到货量',
  '采购可用状态', '换货量', '退货量', '结束差异量', '结束到货原因', '预计到货时间', '产品备注', '采购备注', '已开票量', '未开票量', '开票状态', '计划创建人',
] as const;
type PoH = (typeof PO_PARENT)[number] | (typeof PO_CHILD)[number] | 'SKU' | '品名';
const PO_USED: PoH[] = ['采购单号', '供应商', '采购仓库', '采购员', '采购总额/付款状态', '创建时间', '下单时间', '采购状态', '明细编号', '款名/SPU', '品名/SKU', '店铺', 'MSKU/FNSKU', '单价', '含税单价', '参考价', '单位费用', '税率', '采购金额', '采购量', '到货量', '超量收货量', '待到货量', '换货量', '退货量', '结束差异量', '结束到货原因', '预计到货时间', '计划创建人'];
const PO_SPEC: HeaderSpec<PoH> = {
  columns: [...PO_PARENT, ...PO_CHILD, 'SKU', '品名'],
  required: ['采购单号'],
  aliases: [
    ['采购单', '采购单号'],
    ['单号', '采购单号'],
    ['采购员/跟单员', '采购员'],
    ['预计到货日期', '预计到货时间'],
    ['数量', '采购量'],
  ],
};

export const purchaseImporter: Importer = {
  code: 'lx_purchase',
  name: '采购单（领星）',
  module: 'l2_supply',
  table: 'l2_supply.po_lines',
  description: `领星采购单导出：父项行下跟子项行（子项不带采购单号，自动归到上方父项），或父项 + 子项在同一行（父项为合并单元格时按续行补齐）。每个子项一个采购明细，按下单时间归期；${REPLACE_HINT}`,
  expectedHeaders: PO_USED,
  requiredHeaders: ['采购单号'],
  columns: [
    'po_no', 'supplier', 'warehouse', 'buyer', 'status', 'pay_status', 'created_at', 'ordered_at', 'item_no', 'sku', 'product_name', 'spu', 'shop', 'msku',
    'unit_price', 'tax_unit_price', 'ref_price', 'unit_fee', 'tax_rate', 'qty', 'amount', 'received', 'over_received', 'pending', 'returned', 'exchanged',
    'end_diff', 'end_reason', 'expected_date', 'plan_creator',
  ],
  columnLabels: ['采购单号', '供应商', '采购仓库', '采购员', '采购状态', '付款状态', '创建时间', '下单时间', '明细编号', 'SKU', '品名', 'SPU', '店铺', 'MSKU', '单价', '含税单价', '参考价', '单位费用', '税率', '采购量', '采购金额', '到货量', '超量收货量', '待到货量', '退货量', '换货量', '结束差异量', '结束到货原因', '预计到货时间', '计划创建人'],
  parse(aoa) {
    const parentCols = PO_PARENT.filter((h) => h !== '采购单号') as PoH[];
    aoa = unstackLx(aoa, '采购单号', ['品名/SKU', '采购量']);
    const res = parseLx(PO_SPEC, aoa, { fillDown: ['采购单号', ...parentCols], used: PO_USED }, (arr, line, c) => {
      const po = str(c.get(arr, '采购单号'));
      if (!po) return null;
      // 子项列都缺：父项单独导出，按整单一行（数量取“到货量/采购量”）
      const [nameA, skuA] = splitPair(c.get(arr, '品名/SKU'), 'last');
      const sku = skuA || str(c.get(arr, 'SKU')) || (c.has('品名/SKU') ? nameA : '');
      const name = skuA ? nameA : str(c.get(arr, '品名'));
      const [spuName, spu] = splitPair(c.get(arr, '款名/SPU'), 'last');
      const [msku] = splitPair(c.get(arr, 'MSKU/FNSKU'), 'first');
      const [amt, pay] = splitPair(c.get(arr, '采购总额/付款状态'), 'last');
      void amt;
      const [recvP, qtyP] = splitPair(c.get(arr, '到货量/采购量'), 'first');
      const ordered = ts(c.get(arr, '下单时间'));
      const created = ts(c.get(arr, '创建时间'));
      const at = ordered ?? created;
      if (!at) {
        c.issues.badDate.push({ line, raw: str(c.get(arr, '下单时间')) || str(c.get(arr, '创建时间')) });
        return null;
      }
      const hasChild = Boolean(sku) || str(c.get(arr, '采购量')) !== '';
      const qty = hasChild ? c.num(arr, '采购量', line) : parseNumber(qtyP).v;
      const received = hasChild ? c.num(arr, '到货量', line) : parseNumber(recvP).v;
      const unit = c.num(arr, '单价', line);
      const amount = c.has('采购金额') ? c.num(arr, '采购金额', line) : unit * qty;
      const item = str(c.get(arr, '明细编号'));
      const taxRate = c.num(arr, '税率', line);
      return {
        fp: fnv1a64(['po', po, item || sku || String(line)]),
        period: at.slice(0, 7),
        scope: '',
        values: [
          po, str(c.get(arr, '供应商')), str(c.get(arr, '采购仓库')), splitPair(c.get(arr, '采购员'), 'first')[0], str(c.get(arr, '采购状态')), pay, created, ordered,
          item, sku, name, spu || spuName, str(c.get(arr, '店铺')), msku, unit, c.num(arr, '含税单价', line), c.numOrNull(arr, '参考价', line),
          c.num(arr, '单位费用', line), taxRate > 1 ? taxRate / 100 : taxRate, qty, amount, received, c.num(arr, '超量收货量', line),
          c.has('待到货量') ? c.num(arr, '待到货量', line) : Math.max(qty - received, 0), c.num(arr, '退货量', line), c.num(arr, '换货量', line),
          c.num(arr, '结束差异量', line), str(c.get(arr, '结束到货原因')), day(c.get(arr, '预计到货时间')), str(c.get(arr, '计划创建人')),
        ],
      };
    });
    if (!res.fatal) res.issues.warnings.push(REPLACE_HINT);
    return res;
  },
};

// ───────────────────────── 入库单 ─────────────────────────

const IN_PARENT = ['入库单号', '入库仓库', '类型', '供应商', '关联单号', '创建人/创建时间', '操作人/入库时间', '总入库量', '付款状态', '备注'] as const;
const IN_CHILD = ['图片', '品名/SKU', 'FNSKU/店铺', '入库量', '良品量', '次品量', '待检量', '单价(¥)', '单位费用(¥)', '单位头程(¥)', '单位入库成本(¥)', '货值(¥)', '费用(¥)', '头程(¥)', '入库成本(¥)', '打印条码状态'] as const;
type InH = (typeof IN_PARENT)[number] | (typeof IN_CHILD)[number] | 'SKU' | '入库时间';
const IN_USED: InH[] = ['入库单号', '入库仓库', '类型', '供应商', '关联单号', '创建人/创建时间', '操作人/入库时间', '总入库量', '付款状态'];
const IN_SPEC: HeaderSpec<InH> = {
  columns: [...IN_PARENT, ...IN_CHILD, 'SKU', '入库时间'],
  required: ['入库单号'],
  aliases: [
    ['采购单号', '关联单号'],
    ['可用量', '良品量'],
    ['可用入库量', '良品量'],
    ['次品入库量', '次品量'],
  ],
};

export const inboundImporter: Importer = {
  code: 'lx_inbound',
  name: '入库单（领星）',
  module: 'l2_supply',
  table: 'l2_supply.inbounds',
  description: `领星入库单导出：父项（入库单号、仓库、类型、供应商、关联单号 = 采购单号、操作人 / 入库时间、总入库量）下跟子项（品名/SKU、入库量、良品量、次品量、待检量），子项自动归到上方父项，逐 SKU 入库；只有父项时按单入库。按入库时间归期；${REPLACE_HINT}`,
  expectedHeaders: IN_USED,
  requiredHeaders: ['入库单号'],
  columns: ['inbound_no', 'warehouse', 'inbound_type', 'supplier', 'ref_no', 'creator', 'created_at', 'operator', 'received_at', 'sku', 'shop', 'qty', 'good_qty', 'defect_qty', 'pending_qc', 'unit_cost', 'cost', 'pay_status'],
  columnLabels: ['入库单号', '入库仓库', '类型', '供应商', '关联单号', '创建人', '创建时间', '操作人', '入库时间', 'SKU', '店铺', '入库量', '良品量', '次品量', '待检量', '单位入库成本', '入库成本', '付款状态'],
  parse(aoa) {
    aoa = unstackLx(aoa, '入库单号', ['品名/SKU', '入库量']);
    const res = parseLx(IN_SPEC, aoa, { fillDown: ['入库单号', '入库仓库', '类型', '供应商', '关联单号', '创建人/创建时间', '操作人/入库时间', '总入库量', '付款状态'], used: IN_USED }, (arr, line, c) => {
      const no = str(c.get(arr, '入库单号'));
      if (!no) return null;
      const [creator, createdRaw] = splitPair(c.get(arr, '创建人/创建时间'), 'first');
      const [operator, recvRaw] = splitPair(c.get(arr, '操作人/入库时间'), 'first');
      const received = ts(recvRaw) ?? ts(c.get(arr, '入库时间'));
      const created = ts(createdRaw);
      const at = received ?? created;
      if (!at) {
        c.issues.badDate.push({ line, raw: str(c.get(arr, '操作人/入库时间')) });
        return null;
      }
      const [nameA, skuA] = splitPair(c.get(arr, '品名/SKU'), 'last');
      const sku = skuA || str(c.get(arr, 'SKU')) || nameA;
      const good = c.numOrNull(arr, '良品量', line);
      const defect = c.numOrNull(arr, '次品量', line);
      const pendingQc = c.numOrNull(arr, '待检量', line);
      const inQty = c.numOrNull(arr, '入库量', line);
      // 子项行：入库量（缺时 = 良品 + 次品 + 待检）；只有父项：总入库量
      const qty = sku ? (inQty ?? (good ?? 0) + (defect ?? 0) + (pendingQc ?? 0)) : c.num(arr, '总入库量', line);
      const [fnskuOrShop, shopB] = splitPair(c.get(arr, 'FNSKU/店铺'), 'first');
      return {
        fp: fnv1a64(['in', no, sku]),
        period: at.slice(0, 7),
        scope: '',
        values: [
          no, str(c.get(arr, '入库仓库')), str(c.get(arr, '类型')), str(c.get(arr, '供应商')), str(c.get(arr, '关联单号')), creator, created, operator, received, sku,
          shopB || (fnskuOrShop && !/^X0|^B0/i.test(fnskuOrShop) ? fnskuOrShop : ''), qty, good, defect, pendingQc, c.numOrNull(arr, '单位入库成本(¥)', line),
          c.numOrNull(arr, '入库成本(¥)', line), str(c.get(arr, '付款状态')),
        ],
      };
    });
    if (!res.fatal) res.issues.warnings.push(REPLACE_HINT);
    return res;
  },
};

// ───────────────────────── 供应商 ─────────────────────────

type SupH = '供应商代码' | '供应商名称' | '关联仓库' | '规模' | '级别' | '跟进人' | '门户账号' | '备注' | '结算方式' | '结算描述' | '支付方式' | '创建时间' | '操作';
const SUP_SPEC: HeaderSpec<SupH> = {
  columns: ['供应商代码', '供应商名称', '关联仓库', '规模', '级别', '跟进人', '门户账号', '备注', '结算方式', '结算描述', '支付方式', '创建时间', '操作'],
  required: ['供应商名称'],
  aliases: [['供应商', '供应商名称'], ['供应商编码', '供应商代码']],
};
export const supplierImporter: Importer = {
  code: 'lx_supplier',
  name: '供应商（领星）',
  module: 'l2_supply',
  table: 'l2_supply.suppliers',
  description: '领星供应商列表：代码、名称、规模、级别、跟进人、结算 / 支付方式。门户账号不入库；重复导入请选择“覆盖”模式',
  expectedHeaders: ['供应商代码', '供应商名称', '关联仓库', '规模', '级别', '跟进人', '结算方式', '结算描述', '支付方式', '创建时间'],
  requiredHeaders: ['供应商名称'],
  columns: ['code', 'name', 'warehouse', 'scale', 'level', 'follower', 'settle_mode', 'settle_desc', 'pay_mode', 'created_at', 'note'],
  columnLabels: ['供应商代码', '供应商名称', '关联仓库', '规模', '级别', '跟进人', '结算方式', '结算描述', '支付方式', '创建时间', '备注'],
  parse(aoa) {
    return parseLx(SUP_SPEC, aoa, { used: ['供应商代码', '供应商名称', '级别', '跟进人', '结算方式'] }, (arr, _line, c) => {
      const name = str(c.get(arr, '供应商名称'));
      if (!name) return null;
      const code = str(c.get(arr, '供应商代码')) || name;
      const created = ts(c.get(arr, '创建时间'));
      return {
        fp: fnv1a64(['sup', code]),
        period: (created ?? '0000-00').slice(0, 7),
        scope: '',
        values: [code, name, str(c.get(arr, '关联仓库')), str(c.get(arr, '规模')), str(c.get(arr, '级别')), str(c.get(arr, '跟进人')), str(c.get(arr, '结算方式')), str(c.get(arr, '结算描述')), str(c.get(arr, '支付方式')), created, str(c.get(arr, '备注'))],
      };
    });
  },
};

// ───────────────────────── FBA 库存快照 ─────────────────────────

const FBA_COLS = [
  ['父ASIN', 'parent_asin', 's'], ['仓库', 'warehouse', 's'], ['ASIN', 'asin', 's'], ['MSKU', 'msku', 's'], ['FNSKU', 'fnsku', 's'], ['品名/SKU', 'sku', 'sku'],
  ['负责人', 'owner', 's'], ['分类', 'category', 's'], ['FBA总库存', 'total', 'n'], ['FBA可用库存', 'available', 'n'], ['FBA可售', 'sellable', 'n'],
  ['FBA预留', 'reserved', 'n'], ['FBA实际在途', 'inbound', 'n'], ['FBA不可售', 'unsellable', 'n'], ['FBA总库存成本', 'stock_cost', 'n'], ['FBA总货值', 'stock_value', 'n'],
  ['单位采购成本', 'unit_cost', 'n'], ['单位头程费用', 'unit_firstleg', 'n'], ['0-30天库龄', 'age_0_30', 'n'], ['31-60天库龄', 'age_31_60', 'n'],
  ['61-90天库龄', 'age_61_90', 'n'], ['91-180天库龄', 'age_91_180', 'n'], ['181-270天库龄', 'age_181_270', 'n'], ['271-330天库龄', 'age_271_330', 'n'],
  ['331-365天库龄', 'age_331_365', 'n'], ['365天以上库龄', 'age_365_plus', 'n'], ['预计冗余数量', 'excess_qty', 'n'], ['预计30天仓储费', 'storage_30d', 'n'],
  ['售出率', 'sell_through', 'p'], ['历史供货天数', 'supply_days', 'p'], ['库存水平健康度', 'health', 's'], ['预警状态', 'alert', 's'], ['推荐操作', 'recommended', 's'],
] as const;
type FbaH = (typeof FBA_COLS)[number][0];
const FBA_SPEC: HeaderSpec<FbaH> = { columns: FBA_COLS.map((x) => x[0]), required: ['MSKU', 'FBA总库存'] };

/** 快照导入器：批次标签 = 快照日期（YYYY-MM-DD），期间 = 快照月，scope = 快照日期（同一日期重复导入用“隔离”替换整份快照）。 */
function snapshotImporter<H extends string>(o: {
  code: string; name: string; table: string; description: string; spec: HeaderSpec<H>; cols: readonly (readonly [H, string, string])[]; key: (v: Record<string, unknown>) => string[];
}): Importer {
  return {
    code: o.code,
    name: o.name,
    module: 'l2_supply',
    table: o.table,
    description: o.description,
    expectedHeaders: o.cols.map((x) => x[0]),
    requiredHeaders: [...o.spec.required],
    columns: ['snap_date', ...o.cols.map((x) => x[1])],
    columnLabels: ['快照日期', ...o.cols.map((x) => x[0])],
    labelMeaning: '快照日期（YYYY-MM-DD，导出当天）',
    parse(aoa, ctx) {
      const snap = snapLabel(ctx.label ?? '');
      if (!snap) return { fatal: '请在批次标签填写快照日期（YYYY-MM-DD，导出当天）', rows: [], issues: emptyIssues(), periods: [], scopes: [] };
      return parseLx(o.spec, aoa, { used: o.cols.map((x) => x[0]) }, (arr, line, c) => {
        const v: Record<string, unknown> = {};
        for (const [h, col, kind] of o.cols) {
          if (kind === 'n') v[col] = c.num(arr, h, line);
          else if (kind === 'p') {
            const n = c.numOrNull(arr, h, line);
            v[col] = n;
          } else if (kind === 'sku') {
            const [name, sku] = splitPair(c.get(arr, h), 'last');
            v[col] = sku || name;
          } else v[col] = str(c.get(arr, h));
        }
        const k = o.key(v);
        if (!k.some(Boolean)) return null;
        return { fp: fnv1a64([o.code, snap, ...k]), period: snap.slice(0, 7), scope: snap, values: [snap, ...o.cols.map((x) => v[x[1]])] };
      });
    },
  };
}

export const fbaStockImporter = snapshotImporter<FbaH>({
  code: 'lx_fba_stock',
  name: 'FBA 库存（领星）',
  table: 'l2_supply.fba_stock',
  description: '领星 FBA 库存导出：父 ASIN、MSKU、总库存 / 可售 / 在途 / 不可售、库存成本与货值、库龄分段、预计冗余、30 天仓储费、售出率。批次标签填快照日期',
  spec: FBA_SPEC,
  cols: FBA_COLS,
  key: (v) => [String(v.warehouse), String(v.msku), String(v.fnsku)],
});

const LOCAL_COLS = [
  ['仓库', 'warehouse', 's'], ['仓位', 'bin', 's'], ['品名/SKU', 'sku', 'sku'], ['店铺/FNSKU', 'shop', 'pairA'], ['MSKU', 'msku', 's'], ['国家(地区)', 'country', 's'],
  ['分类', 'category', 's'], ['可用量', 'available', 'n'], ['次品量', 'defect', 'n'], ['待检待上架量', 'pending_putaway', 'n'], ['待到货量', 'to_arrive', 'n'],
  ['调拨在途', 'transfer_in_transit', 'n'], ['实际总量', 'actual_total', 'n'], ['安全库存量', 'safety_stock', 'n'], ['单位库存成本', 'unit_cost', 'n'],
  ['库存成本', 'stock_cost', 'n'], ['平均库龄', 'avg_age', 'p'], ['0-15天库龄', 'age_0_15', 'n'], ['16-30天库龄', 'age_16_30', 'n'], ['31-90天库龄', 'age_31_90', 'n'],
  ['91天以上库龄', 'age_91_plus', 'n'], ['预警状态', 'alert', 's'],
] as const;
type LocalH = (typeof LOCAL_COLS)[number][0];
const LOCAL_SPEC: HeaderSpec<LocalH> = { columns: LOCAL_COLS.map((x) => x[0]), required: ['仓库', '品名/SKU', '可用量'] };

export const localStockImporter: Importer = (() => {
  const base = snapshotImporter<LocalH>({
    code: 'lx_local_stock',
    name: '库存明细（领星本地 / 海外仓）',
    table: 'l2_supply.local_stock',
    description: '领星库存明细导出（非 FBA 仓）：仓库、仓位、SKU、可用 / 次品 / 待检 / 待到货 / 调拨在途、安全库存、单位库存成本与库存成本、库龄。批次标签填快照日期',
    spec: LOCAL_SPEC,
    cols: LOCAL_COLS.map(([h, c, k]) => [h, c, k === 'pairA' ? 's' : k] as const),
    key: (v) => [String(v.warehouse), String(v.bin), String(v.sku), String(v.shop), String(v.msku)],
  });
  // “店铺/FNSKU” 只取店铺
  const parse = base.parse.bind(base);
  const shopIdx = base.columns.indexOf('shop');
  return {
    ...base,
    parse(aoa, ctx) {
      const r = parse(aoa, ctx);
      for (const row of r.rows) row.values[shopIdx] = splitPair(row.values[shopIdx] as string, 'first')[0];
      return r;
    },
  };
})();

export const SUPPLY_IMPORTERS = [purchaseImporter, inboundImporter, supplierImporter, fbaStockImporter, localStockImporter, spFbaInventoryImporter];
