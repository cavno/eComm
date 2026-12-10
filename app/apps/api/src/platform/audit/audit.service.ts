import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';

export interface AuditEntry {
  action: string;
  actorId?: string;
  actorName?: string;
  objectType?: string;
  objectId?: string;
  detail?: Record<string, unknown>;
  ip?: string;
}

@Injectable()
export class AuditService {
  constructor(private readonly db: DbService) {}

  async record(e: AuditEntry): Promise<void> {
    await this.db.query(
      `INSERT INTO platform_audit.audit_log(actor_id, actor_name, action, object_type, object_id, detail, ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [e.actorId ?? null, e.actorName ?? null, e.action, e.objectType ?? null, e.objectId ?? null, JSON.stringify(e.detail ?? {}), e.ip ?? null],
    );
  }

  async list(limit: number, action?: string) {
    return this.db.query(
      `SELECT id, occurred_at AS "occurredAt", actor_name AS "actorName", action, object_type AS "objectType",
              object_id AS "objectId", detail, ip
         FROM platform_audit.audit_log
        WHERE ($2::text IS NULL OR action = $2)
        ORDER BY id DESC LIMIT $1`,
      [limit, action ?? null],
    );
  }
}
