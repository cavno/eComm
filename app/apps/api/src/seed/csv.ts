import { readFileSync } from 'node:fs';
import { parseCsvText } from '../platform/ingest/parse';

/** 读取 UTF-8（可带 BOM）CSV；返回以表头为键的对象数组。 */
export function readCsv(path: string): Record<string, string>[] {
  const rows = parseCsvText(readFileSync(path, 'utf8'));
  const [header, ...data] = rows.filter((r) => r.some((c) => c.trim() !== ''));
  return data.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}
