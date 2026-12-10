/**
 * 导入清洗工具：表头容错、数值清洗、日期解析、行指纹。
 * 规则沿用现有工具「销售明细透视台 v3」的成熟实现（03_research 第 13 节），改写为服务端 TypeScript。
 */

/** 表头匹配键：去掉所有空白（含换行、全角空格、不间断空格），半角括号转全角，ASCII 转小写。 */
export function matchKey(s: unknown): string {
  return String(s ?? '')
    .replace(/[\s 　*]+/g, '')
    .replace(/\(/g, '（')
    .replace(/\)/g, '）')
    .replace(/[A-Z]/g, (c) => c.toLowerCase());
}

export interface HeaderSpec<C extends string> {
  columns: readonly C[];
  /** 必填列：缺失则拒绝整个文件 */
  required: readonly C[];
  /** 别名：原始表头 → 规范列名 */
  aliases?: readonly (readonly [string, C])[];
  /** 前缀规则：兼容「FBA发货费（已扣减多渠道发货费）」一类带尾注的列名 */
  prefixes?: readonly C[];
  /** 自定义识别（优先于精确匹配），返回 null 表示交给通用规则 */
  custom?: (key: string) => C | null;
}

export interface HeaderMap<C extends string> {
  index: Partial<Record<C, number>>;
  unknown: string[];
  missing: C[];
  requiredMissing: C[];
}

export function mapHeaders<C extends string>(spec: HeaderSpec<C>, headers: unknown[]): HeaderMap<C> {
  const exact = new Map<string, C>();
  for (const c of spec.columns) exact.set(matchKey(c), c);
  for (const [a, c] of spec.aliases ?? []) exact.set(matchKey(a), c);
  const prefixes = (spec.prefixes ?? []).map((c) => [matchKey(c), c] as const);
  const index: Partial<Record<C, number>> = {};
  const unknown: string[] = [];
  headers.forEach((h, i) => {
    const k = matchKey(h);
    if (!k) return;
    let c: C | null = spec.custom?.(k) ?? exact.get(k) ?? null;
    if (!c) for (const [p, col] of prefixes) if (k.startsWith(p)) c = col;
    if (c) {
      if (!(c in index)) index[c] = i;
    } else unknown.push(String(h));
  });
  const missing = spec.columns.filter((c) => !(c in index));
  return { index, unknown, missing, requiredMissing: spec.required.filter((c) => !(c in index)) };
}

/** 在前 10 行内找命中必填列最多的一行作为表头（允许表头前有标题行或空行）。 */
export function locateHeader<C extends string>(spec: HeaderSpec<C>, aoa: unknown[][]): { row: number; map: HeaderMap<C> } {
  let best = { row: 0, map: mapHeaders(spec, aoa[0] ?? []) };
  for (let i = 0; i < Math.min(10, aoa.length); i++) {
    const map = mapHeaders(spec, aoa[i] ?? []);
    if (map.requiredMissing.length < best.map.requiredMissing.length) best = { row: i, map };
    if (map.requiredMissing.length === 0) return { row: i, map };
  }
  return best;
}

/** 空 / 横线 → 0（视为无发生额）；"1,234.5" "￥-3.2" "(500)" "12%" 均可解析。 */
export function parseNumber(v: unknown): { v: number; bad?: boolean; blank?: boolean } {
  if (v == null || v === '') return { v: 0, blank: true };
  if (typeof v === 'number') return Number.isFinite(v) ? { v } : { v: 0, bad: true };
  let s = String(v).trim();
  if (s === '' || s === '-' || s === '—' || s === '--') return { v: 0, blank: true };
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  let pct = false;
  if (s.endsWith('%')) {
    pct = true;
    s = s.slice(0, -1);
  }
  s = s.replace(/[,，\s ]/g, '').replace(/^[￥¥$€£￡＄]/, '');
  const n = Number(s);
  if (!Number.isFinite(n) || s === '') return { v: 0, bad: true };
  let r = neg ? -n : n;
  if (pct) r /= 100;
  return { v: r };
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const ymd = (y: number, m: number, d: number) => `${y}-${pad2(m)}-${pad2(d)}`;

function validYMD(y: number, m: number, d: number): string | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return ymd(y, m, d);
}

/** Excel 序列号 → YYYY-MM-DD（1900 日期系统）。 */
function serialToYMD(n: number): string {
  const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000);
  return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

function parseSingleDate(s: string): string | null {
  let m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(s);
  if (m) return validYMD(+m[1], +m[2], +m[3]);
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return validYMD(+m[1], +m[2], +m[3]);
  return null;
}

/** 年月：YYYYMM / YYYY-MM / YYYY/MM / YYYY年M月 → YYYY-MM。 */
export function parseYearMonth(v: unknown): string | null {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  const m = /^(\d{4})(\d{2})$/.exec(s) ?? /^(\d{4})[-/.年](\d{1,2})月?$/.exec(s);
  if (!m) return null;
  const y = +m[1];
  const mo = +m[2];
  return y >= 2000 && y <= 2100 && mo >= 1 && mo <= 12 ? `${y}-${pad2(mo)}` : null;
}

/** 日期单元格：单日、区间（~ ～ 至 到）、年月（展开为整月）、Excel 序列号、Date 对象。 */
export function parseDateCell(v: unknown): { from: string; to: string } | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) {
    if (v < 20000 || v > 80000) return null;
    const d = serialToYMD(v);
    return { from: d, to: d };
  }
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    const d = ymd(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate());
    return { from: d, to: d };
  }
  const s = String(v).trim();
  if (!s) return null;
  const parts = s.split(/\s*(?:~|～|至|到)\s*/);
  if (parts.length === 2) {
    const a = parseSingleDate(parts[0]);
    const b = parseSingleDate(parts[1]);
    if (a && b) return a <= b ? { from: a, to: b } : { from: b, to: a };
    return null;
  }
  const one = parseSingleDate(s);
  if (one) return { from: one, to: one };
  const ym = parseYearMonth(s);
  if (ym) {
    const [y, m] = ym.split('-').map(Number);
    return { from: ymd(y, m, 1), to: ymd(y, m, daysInMonth(y, m)) };
  }
  if (/^\d+(\.\d+)?$/.test(s)) return parseDateCell(Number(s));
  return null;
}

/**
 * FNV-1a 行指纹。沿用现有工具的 FNV-1a 算法，但从 32 位扩展到 64 位：
 * 32 位在 7.7 万行时碰撞概率已达 50%，服务端台账会累积到百万行级，64 位在百万行时约 3×10⁻⁸。
 */
export function fnv1a64(parts: readonly unknown[]): string {
  const str = parts.map((p) => String(p ?? '')).join('\x1f');
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const buf = Buffer.from(str, 'utf8');
  for (const byte of buf) {
    h ^= BigInt(byte);
    h = (h * prime) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

/**
 * 最终舍入：ROUND_HALF_UP 保留 2 位（HANDOFF 计算规则）。
 * 按数值的最短十进制表示舍入，与金标准 calc_demo.py 的 Decimal(str(x)).quantize 一致（1.005 → 1.01）。
 */
export function round2(x: number): number {
  if (!Number.isFinite(x)) return x;
  const s = Math.abs(x).toString();
  if (s.includes('e')) return Math.round(x * 100) / 100;
  const [i, f = ''] = s.split('.');
  if (f.length <= 2) return x;
  let cents = BigInt(i + f.slice(0, 2));
  if (f.charCodeAt(2) >= 53) cents += 1n;
  const r = Number(cents) / 100;
  return x < 0 ? -r : r;
}
