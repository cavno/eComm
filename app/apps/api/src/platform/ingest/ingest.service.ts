import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { DbService } from '../db/db.service';
import { AuthUser } from '../identity/permissions';
import { commit, compare, prepare, rollback } from './engine';
import { IMPORT_MODES, ImportMode, Importer } from './importer';
import { IngestRegistry } from './ingest.registry';

export interface UploadInput {
  importer: string;
  fileName: string;
  /** 文件内容（base64） */
  content: string;
  label?: string;
  mode?: ImportMode;
}

const PREVIEW_ROWS = 20;

@Injectable()
export class IngestService {
  constructor(
    private readonly db: DbService,
    private readonly registry: IngestRegistry,
    private readonly audit: AuditService,
  ) {}

  importers() {
    return {
      modes: Object.entries(IMPORT_MODES).map(([code, description]) => ({ code, description })),
      importers: this.registry.list().map((i) => ({
        code: i.code,
        name: i.name,
        module: i.module,
        description: i.description,
        expectedHeaders: i.expectedHeaders,
        requiredHeaders: i.requiredHeaders,
        labelMeaning: i.labelMeaning ?? '批次备注',
      })),
    };
  }

  private importer(code: string): Importer {
    const i = this.registry.get(code);
    if (!i) throw new NotFoundException(`未知导入器：${code}`);
    return i;
  }

  private async prepared(input: UploadInput) {
    const importer = this.importer(input.importer);
    if (!input.fileName || !input.content) throw new BadRequestException('请选择文件');
    try {
      const p = await prepare(importer, { fileName: input.fileName, content: Buffer.from(input.content, 'base64'), label: input.label });
      return { importer, p };
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
  }

  /** 预检：解析、校验、与现有数据对比，不写入。 */
  async preview(input: UploadInput) {
    const { importer, p } = await this.prepared(input);
    const cmp = p.parsed.fatal ? null : await this.db.tx((c) => compare(c, importer, p));
    return {
      importer: importer.code,
      label: p.label,
      fatal: p.parsed.fatal ?? null,
      rows: p.parsed.rows.length,
      periods: p.parsed.periods,
      scopes: p.parsed.scopes,
      issues: p.parsed.issues,
      compare: cmp,
      columns: importer.columnLabels,
      sample: p.parsed.rows.slice(0, PREVIEW_ROWS).map((r) => r.values),
    };
  }

  async commit(input: UploadInput, user: AuthUser) {
    const mode = input.mode ?? 'merge';
    if (!(mode in IMPORT_MODES)) throw new BadRequestException(`未知导入方式：${mode}`);
    const { importer, p } = await this.prepared(input);
    if (p.parsed.fatal) throw new BadRequestException(p.parsed.fatal);
    const out = await this.db.tx((c) => commit(c, importer, p, { fileName: input.fileName, mode, userId: user.id })).catch((e: Error) => {
      throw new BadRequestException(e.message);
    });
    await this.audit.record({
      action: 'ingest.batch_committed',
      actorId: user.id,
      actorName: user.username,
      objectType: 'ingest_batch',
      objectId: String(out.batchId),
      detail: { importer: importer.code, fileName: input.fileName, mode, label: p.label, ...out.stats },
    });
    return { batchId: out.batchId, label: p.label, periods: p.parsed.periods, issues: p.parsed.issues, ...out.stats };
  }

  async batches(importer?: string) {
    return this.db.query(
      `SELECT b.id::int, b.importer, b.file_name AS "fileName", b.label, b.mode, b.status, b.periods, b.scopes, b.stats,
              b.issues->'warnings' AS warnings, b.created_at AS "createdAt", u.display_name AS "createdBy",
              b.rolled_back_at AS "rolledBackAt"
         FROM platform_ingest.batches b LEFT JOIN platform_identity.users u ON u.id = b.created_by
        WHERE ($1::text IS NULL OR b.importer = $1) ORDER BY b.id DESC LIMIT 200`,
      [importer ?? null],
    );
  }

  async rollback(id: number, user: AuthUser) {
    const [b] = await this.db.query<{ importer: string; status: string }>(`SELECT importer, status FROM platform_ingest.batches WHERE id = $1`, [id]);
    if (!b) throw new NotFoundException('批次不存在');
    if (b.status !== 'active') throw new BadRequestException('批次已回滚');
    const importer = this.importer(b.importer);
    const out = await this.db.tx((c) => rollback(c, importer, id, user.id)).catch((e: Error) => {
      throw new BadRequestException(e.message);
    });
    await this.audit.record({
      action: 'ingest.batch_rolled_back',
      actorId: user.id,
      actorName: user.username,
      objectType: 'ingest_batch',
      objectId: String(id),
      detail: out,
    });
    return out;
  }
}
