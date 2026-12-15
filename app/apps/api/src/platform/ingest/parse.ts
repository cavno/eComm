import ExcelJS from 'exceljs';

export type Cell = string | number | Date | null;

/** CSV 文本 → 二维数组；支持 BOM、双引号转义、CRLF。 */
export function parseCsvText(input: string): string[][] {
  const text = input.replace(/^﻿/, '');
  // 亚马逊结算报告（Flat File V2）等是制表符分隔：首个非空行里制表符多于逗号时按制表符拆分
  const first = text.split(/\r?\n/).find((l) => l.trim()) ?? '';
  const sep = (first.match(/\t/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function cellValue(v: ExcelJS.CellValue): Cell {
  if (v == null) return null;
  if (typeof v === 'string' || typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if ('result' in v) return cellValue((v as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue);
    if ('richText' in v) return (v as ExcelJS.CellRichTextValue).richText.map((t) => t.text).join('');
    if ('text' in v) return String((v as ExcelJS.CellHyperlinkValue).text);
    if ('error' in v) return null;
  }
  return String(v);
}

/**
 * JSON → [路径, 值] 行（亚马逊 SP-API 的 JSON 报告，如账户健康 V2）。路径形如 $.performanceMetrics[0].orderDefectRate.afn.rate；
 * 只输出叶子值（字符串、数字、布尔），null 与空对象跳过。
 */
export function flattenJson(v: unknown, path = '$', out: Cell[][] = []): Cell[][] {
  if (v == null) return out;
  if (Array.isArray(v)) v.forEach((x, i) => flattenJson(x, `${path}[${i}]`, out));
  else if (typeof v === 'object') for (const [k, x] of Object.entries(v as Record<string, unknown>)) flattenJson(x, `${path}.${k}`, out);
  else out.push([path, typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : (v as string | number)]);
  return out;
}

/**
 * flattenJson 的逆过程：“路径, 值”两列还原成 JSON 对象（导入器按对象结构解析 SP-API JSON 响应时用）。
 * 跳过表头行（path, value）与不以 $ 开头的行；空对象 / 空数组在展开时已丢失，取值时按缺失处理。
 */
export function unflattenJson(aoa: Cell[][]): unknown {
  let root: unknown;
  for (const row of aoa) {
    const path = row?.[0];
    if (typeof path !== 'string' || !path.startsWith('$')) continue;
    const keys: (string | number)[] = [];
    const re = /\.([^.[\]]+)|\[(\d+)\]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(path.slice(1)))) keys.push(m[1] != null ? m[1] : Number(m[2]));
    const value = row[1] ?? null;
    if (!keys.length) {
      root = value;
      continue;
    }
    if (root == null) root = typeof keys[0] === 'number' ? [] : {};
    let cur = root as Record<string | number, unknown>;
    keys.forEach((k, i) => {
      if (i === keys.length - 1) cur[k] = value;
      else {
        if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = typeof keys[i + 1] === 'number' ? [] : {};
        cur = cur[k] as Record<string | number, unknown>;
      }
    });
  }
  return root ?? null;
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const xmlText = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : XML_ENTITIES[e.toLowerCase()],
  );

/**
 * XML → [路径, 值] 行（亚马逊 SP-API 的 XML 报告，如卖家绩效 V1）。路径形如 /root/a/b[1]/c；同名兄弟元素从第二个起带序号，
 * 属性记为 路径/@属性名；忽略命名空间前缀、注释、声明与 CDATA 外的空白。轻量实现，不校验 DTD。
 */
export function flattenXml(xml: string): Cell[][] {
  const out: Cell[][] = [];
  const stack: { name: string; path: string; text: string; kids: Map<string, number>; hasKids: boolean }[] = [];
  const src = xml.replace(/^\uFEFF/, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<\?[\s\S]*?\?>/g, '').replace(/<!DOCTYPE[^>]*>/gi, '');
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  const local = (n: string) => n.replace(/^.*:/, '');
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1];
    if (m[1] != null) {
      if (top) top.text += m[1];
    } else if (m[6] != null) {
      if (top) top.text += xmlText(m[6]);
    } else if (m[2] === '/') {
      const el = stack.pop();
      if (el && !el.hasKids && el.text.trim() !== '') out.push([el.path, el.text.trim()]);
    } else {
      const name = local(m[3]);
      let path = `/${name}`;
      if (top) {
        top.hasKids = true;
        const n = (top.kids.get(name) ?? 0) + 1;
        top.kids.set(name, n);
        path = `${top.path}/${name}${n > 1 ? `[${n}]` : ''}`;
      }
      const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let a: RegExpExecArray | null;
      while ((a = attrRe.exec(m[4] ?? ''))) if (!/^xmlns(:|$)/.test(a[1])) out.push([`${path}/@${local(a[1])}`, xmlText(a[2] ?? a[3] ?? '')]);
      if (m[5] !== '/') stack.push({ name, path, text: '', kids: new Map(), hasKids: false });
    }
  }
  return out;
}

/** 文件内容 → 二维数组。支持 .csv / .txt（UTF-8，可带 BOM，逗号或制表符）、.xlsx（取第一个工作表）、.json / .jsonl / .xml（展开为“路径, 值”两列）。 */
export async function readTable(fileName: string, content: Buffer): Promise<Cell[][]> {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.xlsx')) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(content as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    if (!ws) return [];
    const out: Cell[][] = [];
    ws.eachRow({ includeEmpty: true }, (row, n) => {
      const values = row.values as ExcelJS.CellValue[];
      out[n - 1] = values.slice(1).map(cellValue);
    });
    return Array.from(out, (r) => r ?? []);
  }
  if (lower.endsWith('.csv') || lower.endsWith('.txt') || lower.endsWith('.tsv')) return parseCsvText(content.toString('utf8'));
  if (lower.endsWith('.json')) return [['path', 'value'], ...flattenJson(JSON.parse(content.toString('utf8').replace(/^\uFEFF/, '')))];
  // JSON Lines（Data Kiosk 查询结果）：每行一个对象，按数组展开（$[0].…、$[1].…）
  if (lower.endsWith('.jsonl') || lower.endsWith('.ndjson')) {
    const lines = content.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
    return [['path', 'value'], ...flattenJson(lines.map((l, i) => {
      try {
        return JSON.parse(l);
      } catch {
        throw new Error(`第 ${i + 1} 行不是合法的 JSON`);
      }
    }))];
  }
  if (lower.endsWith('.xml')) return [['path', 'value'], ...flattenXml(content.toString('utf8'))];
  throw new Error('仅支持 .csv / .txt / .xlsx / .json / .jsonl / .xml 文件');
}
