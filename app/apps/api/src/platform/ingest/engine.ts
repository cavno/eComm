import { createHash } from 'node:crypto';
import { PoolClient } from 'pg';
import { ImportMode, Importer, ParseResult } from './importer';
import { readTable } from './parse';

const IDENT = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/;
function ident(s: string): string {
  if (!IDENT.test(s)) throw new Error(`非法标识符：${s}`);
  return s;
}

export interface FileInput {
  fileName: string;
  content: Buffer;
  label?: string;
}

export interface Prepared {
  parsed: ParseResult;
  sha256: string;
  label: string;
}

export async function prepare(importer: Importer, file: FileInput): Promise<Prepared> {
  const aoa = await readTable(file.fileName, file.content);
  const label = (file.label ?? '').trim() || file.fileName.replace(/\.[^.]+$/, '');
  return { parsed: importer.parse(aoa, { label }), sha256: createHash('sha256').update(file.content).digest('hex'), label };
}

/** 与现有生效数据对比：重复指纹数、隔离模式将停用的行数、同一文件是否已导入。 */
export async function compare(c: PoolClient, importer: Importer, p: Prepared) {
  const t = ident(importer.table);
  const fps = p.parsed.rows.map((r) => r.fp);
  const dup = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t} WHERE active AND fp = ANY($1)`, [fps]);
  const iso = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t} WHERE active AND period = ANY($1) AND scope = ANY($2)`, [
    p.parsed.periods,
    p.parsed.scopes,
  ]);
  const same = await c.query<{ id: string }>(
    `SELECT id FROM platform_ingest.batches WHERE importer = $1 AND file_sha256 = $2 AND label = $3 AND status = 'active' ORDER BY id`,
    [importer.code, p.sha256, p.label],
  );
  return { duplicates: dup.rows[0].n, isolateWouldDeactivate: iso.rows[0].n, sameFileBatches: same.rows.map((r) => Number(r.id)) };
}

export interface CommitStats {
  rows: number;
  inserted: number;
  skipped: number;
  replaced: number;
  deactivated: number;
}

export async function commit(
  c: PoolClient,
  importer: Importer,
  p: Prepared,
  opts: { fileName: string; mode: ImportMode; userId: string | null },
): Promise<{ batchId: number; stats: CommitStats }> {
  if (p.parsed.fatal) throw new Error(p.parsed.fatal);
  if (!p.parsed.rows.length) throw new Error('文件中没有可导入的数据行');
  const t = ident(importer.table);
  const { rows: b } = await c.query<{ id: string }>(
    `INSERT INTO platform_ingest.batches(importer, file_name, file_sha256, label, mode, periods, scopes, issues, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [importer.code, opts.fileName, p.sha256, p.label, opts.mode, p.parsed.periods, p.parsed.scopes, JSON.stringify(p.parsed.issues), opts.userId],
  );
  const batchId = Number(b[0].id);
  const fps = p.parsed.rows.map((r) => r.fp);
  let replaced = 0;
  let deactivated = 0;
  if (opts.mode === 'replace') {
    const r = await c.query(`UPDATE ${t} SET active = false, superseded_by = $1 WHERE active AND fp = ANY($2)`, [batchId, fps]);
    replaced = r.rowCount ?? 0;
  } else if (opts.mode === 'isolate') {
    const r = await c.query(`UPDATE ${t} SET active = false, superseded_by = $1 WHERE active AND period = ANY($2) AND scope = ANY($3)`, [
      batchId,
      p.parsed.periods,
      p.parsed.scopes,
    ]);
    deactivated = r.rowCount ?? 0;
  }
  const cols = ['batch_id', 'fp', 'period', 'scope', ...importer.columns.map(ident)];
  const chunk = Math.max(1, Math.floor(30000 / cols.length));
  let inserted = 0;
  for (let i = 0; i < p.parsed.rows.length; i += chunk) {
    const part = p.parsed.rows.slice(i, i + chunk);
    const params: unknown[] = [];
    const tuples = part.map((r) => {
      const vals = [batchId, r.fp, r.period, r.scope, ...r.values];
      const ph = vals.map((v) => {
        params.push(v);
        return `$${params.length}`;
      });
      return `(${ph.join(',')})`;
    });
    const res = await c.query(`INSERT INTO ${t} (${cols.join(',')}) VALUES ${tuples.join(',')} ON CONFLICT (fp) WHERE active DO NOTHING`, params);
    inserted += res.rowCount ?? 0;
  }
  const stats: CommitStats = { rows: p.parsed.rows.length, inserted, skipped: p.parsed.rows.length - inserted, replaced, deactivated };
  await c.query(`UPDATE platform_ingest.batches SET stats = $2 WHERE id = $1`, [batchId, JSON.stringify(stats)]);
  const extra = (await importer.afterCommit?.(c, batchId)) || [];
  if (extra.length) {
    p.parsed.issues.warnings.push(...extra);
    await c.query(`UPDATE platform_ingest.batches SET issues = jsonb_set(issues, '{warnings}', $2::jsonb) WHERE id = $1`, [batchId, JSON.stringify(p.parsed.issues.warnings)]);
  }
  return { batchId, stats };
}

/**
 * 回滚批次：停用本批次的行，恢复被本批次替代 / 隔离的旧行。
 * 若本批次的行已被后续批次替代，需先回滚后续批次（保证台账可逆、顺序一致）。
 */
export async function rollback(c: PoolClient, importer: Importer, batchId: number, userId: string | null) {
  const t = ident(importer.table);
  const { rows: later } = await c.query<{ superseded_by: string }>(
    `SELECT DISTINCT superseded_by FROM ${t} WHERE batch_id = $1 AND superseded_by IS NOT NULL ORDER BY 1`,
    [batchId],
  );
  if (later.length) throw new Error(`本批次的部分行已被批次 ${later.map((r) => '#' + r.superseded_by).join('、')} 替代，请先回滚这些批次`);
  const off = await c.query(`UPDATE ${t} SET active = false WHERE batch_id = $1 AND active`, [batchId]);
  const on = await c.query(
    `UPDATE ${t} o SET active = true, superseded_by = NULL
      WHERE o.superseded_by = $1 AND NOT EXISTS (SELECT 1 FROM ${t} x WHERE x.active AND x.fp = o.fp)`,
    [batchId],
  );
  await c.query(`UPDATE ${t} SET superseded_by = NULL WHERE superseded_by = $1`, [batchId]);
  await c.query(`UPDATE platform_ingest.batches SET status = 'rolled_back', rolled_back_at = now(), rolled_back_by = $2 WHERE id = $1`, [batchId, userId]);
  return { deactivated: off.rowCount ?? 0, restored: on.rowCount ?? 0 };
}
