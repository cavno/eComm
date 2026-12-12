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

/** 文件内容 → 二维数组。支持 .csv（UTF-8，可带 BOM）与 .xlsx（取第一个工作表）。 */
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
  if (lower.endsWith('.csv') || lower.endsWith('.txt')) return parseCsvText(content.toString('utf8'));
  throw new Error('仅支持 .csv 与 .xlsx 文件');
}
