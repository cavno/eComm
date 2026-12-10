import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { DbService } from '../db/db.service';
import { AuthUser } from '../identity/permissions';
import { ConfigRegistry, ConfigType } from './config.registry';
import { diffParams } from './diff';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD_RE = /^\d{4}-\d{2}$/;

export interface VersionRow {
  id: number;
  schemeId: number;
  type: string;
  schemeCode: string;
  schemeName: string;
  versionNo: number;
  status: 'draft' | 'pending' | 'published';
  params: unknown;
  effectiveFrom: string;
  effectiveTo: string | null;
  note: string | null;
  baseVersionId: number | null;
  validation: { ok: boolean; errors: string[] } | null;
  validatedAt: string | null;
  simulation: unknown;
  simulatedAt: string | null;
  createdBy: string | null;
  editedBy: string | null;
  editedAt: string;
  submittedBy: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}

const VERSION_SELECT = `
  SELECT v.id::int, v.scheme_id::int AS "schemeId", s.type, s.code AS "schemeCode", s.name AS "schemeName", v.version_no AS "versionNo",
         v.status, v.params, v.effective_from::text AS "effectiveFrom", v.effective_to::text AS "effectiveTo", v.note,
         v.base_version_id::int AS "baseVersionId", v.validation, v.validated_at AS "validatedAt", v.simulation, v.simulated_at AS "simulatedAt",
         v.created_by AS "createdBy", v.edited_by AS "editedBy", v.edited_at AS "editedAt", v.submitted_by AS "submittedBy",
         v.decided_by AS "decidedBy", v.decided_at AS "decidedAt", v.decision_note AS "decisionNote"
    FROM platform_config.versions v JOIN platform_config.schemes s ON s.id = v.scheme_id`;

const monthEnd = (period: string) => {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const dayBefore = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);

/** 版本的展示状态：草稿 / 待审批 / 待生效 / 生效中 / 已停用。 */
export function versionState(v: Pick<VersionRow, 'status' | 'effectiveFrom' | 'effectiveTo'>, on = today()) {
  if (v.status !== 'published') return v.status;
  if (v.effectiveFrom > on) return 'scheduled';
  if (v.effectiveTo && v.effectiveTo < on) return 'retired';
  return 'active';
}

@Injectable()
export class ConfigService {
  constructor(
    private readonly db: DbService,
    private readonly registry: ConfigRegistry,
    private readonly audit: AuditService,
  ) {}

  private type(code: string): ConfigType {
    const t = this.registry.get(code);
    if (!t) throw new BadRequestException(`未登记的配置类型：${code}`);
    return t;
  }

  types() {
    return this.registry.list().map((t) => ({
      code: t.code,
      name: t.name,
      module: t.module,
      description: t.description,
      lockByPeriod: t.lockByPeriod,
      simulatable: !!t.simulate,
    }));
  }

  async schemes(type?: string) {
    const schemes = await this.db.query<{ id: number; type: string; code: string; name: string; description: string | null }>(
      `SELECT id::int, type, code, name, description FROM platform_config.schemes WHERE ($1::text IS NULL OR type = $1) ORDER BY type, code`,
      [type ?? null],
    );
    const versions = await this.db.query<VersionRow>(`${VERSION_SELECT} WHERE ($1::text IS NULL OR s.type = $1) ORDER BY v.scheme_id, v.version_no`, [type ?? null]);
    return schemes.map((s) => {
      const vs = versions.filter((v) => v.schemeId === s.id);
      const active = vs.find((v) => versionState(v) === 'active');
      return {
        ...s,
        typeName: this.registry.get(s.type)?.name ?? s.type,
        activeVersion: active ? { id: active.id, versionNo: active.versionNo, effectiveFrom: active.effectiveFrom } : null,
        versions: vs.map((v) => ({ id: v.id, versionNo: v.versionNo, state: versionState(v), effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo })),
      };
    });
  }

  async version(id: number): Promise<VersionRow & { state: string }> {
    const [v] = await this.db.query<VersionRow>(`${VERSION_SELECT} WHERE v.id = $1`, [id]);
    if (!v) throw new NotFoundException('配置版本不存在');
    return { ...v, state: versionState(v) };
  }

  async versionDetail(id: number) {
    const v = await this.version(id);
    const names = await this.userNames([v.createdBy, v.editedBy, v.submittedBy, v.decidedBy]);
    const base = v.baseVersionId ? await this.version(v.baseVersionId) : null;
    const log = await this.db.query(
      `SELECT id::int, action, path, old_value AS "oldValue", new_value AS "newValue", actor_name AS "actorName", reason, at
         FROM platform_config.change_log WHERE version_id = $1 ORDER BY id`,
      [id],
    );
    return {
      ...v,
      createdByName: names.get(v.createdBy ?? ''),
      editedByName: names.get(v.editedBy ?? ''),
      submittedByName: names.get(v.submittedBy ?? ''),
      decidedByName: names.get(v.decidedBy ?? ''),
      diff: base ? diffParams(base.params, v.params).map(([path, oldValue, newValue]) => ({ path, oldValue, newValue })) : [],
      baseVersionNo: base?.versionNo ?? null,
      changeLog: log,
    };
  }

  private async userNames(ids: (string | null)[]) {
    const list = ids.filter((x): x is string => !!x);
    if (!list.length) return new Map<string, string>();
    const rows = await this.db.query<{ id: string; name: string }>(`SELECT id, display_name AS name FROM platform_identity.users WHERE id = ANY($1)`, [list]);
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private async log(c: PoolClient, versionId: number, action: string, user: AuthUser | null, extra: { path?: string; old?: unknown; new?: unknown; reason?: string } = {}) {
    await c.query(
      `INSERT INTO platform_config.change_log(version_id, action, path, old_value, new_value, actor_id, actor_name, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        versionId,
        action,
        extra.path ?? null,
        extra.old === undefined ? null : JSON.stringify(extra.old),
        extra.new === undefined ? null : JSON.stringify(extra.new),
        user?.id ?? null,
        user?.username ?? 'system',
        extra.reason ?? null,
      ],
    );
  }

  private assertDate(d: string | undefined, label = '生效日期') {
    if (!d || !DATE_RE.test(d)) throw new BadRequestException(`${label}格式应为 YYYY-MM-DD`);
  }

  /** 新建方案及其第一个草稿版本。 */
  async createScheme(input: { type: string; code: string; name: string; description?: string; params: unknown; effectiveFrom: string; note?: string }, user: AuthUser | null) {
    this.type(input.type);
    if (!input.code || !input.name) throw new BadRequestException('请填写方案编码与名称');
    this.assertDate(input.effectiveFrom);
    return this.db.tx(async (c) => {
      const exists = await c.query(`SELECT 1 FROM platform_config.schemes WHERE type = $1 AND code = $2`, [input.type, input.code]);
      if (exists.rowCount) throw new BadRequestException(`方案已存在：${input.code}`);
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO platform_config.schemes(type, code, name, description) VALUES ($1,$2,$3,$4) RETURNING id`,
        [input.type, input.code, input.name, input.description ?? null],
      );
      const v = await c.query<{ id: string }>(
        `INSERT INTO platform_config.versions(scheme_id, version_no, params, effective_from, note, created_by, edited_by)
         VALUES ($1, 1, $2, $3, $4, $5, $5) RETURNING id`,
        [rows[0].id, JSON.stringify(input.params ?? {}), input.effectiveFrom, input.note ?? null, user?.id ?? null],
      );
      await this.log(c, Number(v.rows[0].id), 'created', user, { reason: input.note });
      return { schemeId: Number(rows[0].id), versionId: Number(v.rows[0].id) };
    });
  }

  /** 修改永远是“复制出新版本再改”，旧版本只读保留。 */
  async copyVersion(id: number, user: AuthUser, input: { effectiveFrom?: string; note?: string }) {
    const src = await this.version(id);
    const from = input.effectiveFrom ?? src.effectiveFrom;
    this.assertDate(from);
    return this.db.tx(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO platform_config.versions(scheme_id, version_no, params, effective_from, note, base_version_id, created_by, edited_by)
         SELECT $1, coalesce(max(version_no), 0) + 1, $2, $3, $4, $5, $6, $6 FROM platform_config.versions WHERE scheme_id = $1
         RETURNING id`,
        [src.schemeId, JSON.stringify(src.params), from, input.note ?? null, id, user.id],
      );
      const vid = Number(rows[0].id);
      await this.log(c, vid, 'copied', user, { reason: `复制自 v${src.versionNo}` });
      return { versionId: vid };
    });
  }

  async updateDraft(id: number, input: { params?: unknown; effectiveFrom?: string; note?: string; reason?: string }, user: AuthUser) {
    const v = await this.version(id);
    if (v.status !== 'draft') throw new BadRequestException('只有草稿可以修改；已发布版本只读，请复制出新版本');
    if (input.effectiveFrom !== undefined) this.assertDate(input.effectiveFrom);
    return this.db.tx(async (c) => {
      const changes: [string, unknown, unknown][] = [];
      if (input.params !== undefined) changes.push(...diffParams(v.params, input.params).map(([p, o, n]) => [`params.${p}`, o, n] as [string, unknown, unknown]));
      if (input.effectiveFrom !== undefined && input.effectiveFrom !== v.effectiveFrom) changes.push(['effective_from', v.effectiveFrom, input.effectiveFrom]);
      if (input.note !== undefined && input.note !== v.note) changes.push(['note', v.note, input.note]);
      if (!changes.length) return { changed: 0 };
      await c.query(
        `UPDATE platform_config.versions
            SET params = coalesce($2, params), effective_from = coalesce($3, effective_from), note = coalesce($4, note),
                edited_by = $5, edited_at = now(), validation = NULL, validated_at = NULL, simulation = NULL, simulated_at = NULL
          WHERE id = $1`,
        [id, input.params === undefined ? null : JSON.stringify(input.params), input.effectiveFrom ?? null, input.note ?? null, user.id],
      );
      for (const [path, o, n] of changes) await this.log(c, id, 'edited', user, { path, old: o, new: n, reason: input.reason });
      return { changed: changes.length };
    });
  }

  /** 校验：类型校验器 + 生效期规则（月初生效、不得落入已锁定期间）。 */
  async validate(id: number, user: AuthUser) {
    const v = await this.version(id);
    if (v.status !== 'draft') throw new BadRequestException('只有草稿需要校验');
    const t = this.type(v.type);
    const errors = [...(await t.validate(v.params))];
    if (!v.effectiveFrom.endsWith('-01')) errors.push('生效日期应为某月 1 日（当期中途修改默认下期生效）');
    if (t.lockByPeriod) {
      const locked = await this.latestLock();
      if (locked && v.effectiveFrom <= monthEnd(locked)) errors.push(`生效日期落入已锁定期间（锁定至 ${locked}），追溯调整需走追溯审批`);
    }
    const validation = { ok: errors.length === 0, errors };
    await this.db.tx(async (c) => {
      await c.query(`UPDATE platform_config.versions SET validation = $2, validated_at = now() WHERE id = $1`, [id, JSON.stringify(validation)]);
      await this.log(c, id, validation.ok ? 'validated' : 'validation_failed', user, { new: validation });
    });
    return validation;
  }

  /** 模拟预演（必做）：用历史期间试算“新版本 vs 现行版本”。 */
  async simulate(id: number, period: string, user: AuthUser) {
    if (!PERIOD_RE.test(period ?? '')) throw new BadRequestException('请选择预演期间（YYYY-MM）');
    const v = await this.version(id);
    if (v.status !== 'draft') throw new BadRequestException('只有草稿需要预演');
    if (!v.validation?.ok || !v.validatedAt || v.validatedAt < v.editedAt) throw new BadRequestException('请先通过校验');
    const t = this.type(v.type);
    if (!t.simulate) throw new BadRequestException('该配置类型不支持预演');
    const result = await t.simulate(v.params, { period, schemeCode: v.schemeCode, versionId: id });
    await this.db.tx(async (c) => {
      await c.query(`UPDATE platform_config.versions SET simulation = $2, simulated_at = now() WHERE id = $1`, [id, JSON.stringify(result)]);
      await this.log(c, id, 'simulated', user, { reason: period });
    });
    return result;
  }

  async submit(id: number, user: AuthUser) {
    const v = await this.version(id);
    if (v.status !== 'draft') throw new BadRequestException('只有草稿可以提交审批');
    if (!v.validation?.ok || !v.validatedAt || v.validatedAt < v.editedAt) throw new BadRequestException('提交前须通过校验');
    if (this.type(v.type).simulate && (!v.simulatedAt || v.simulatedAt < v.editedAt)) throw new BadRequestException('提交前须完成模拟预演（审批人需看到预演结果）');
    await this.db.tx(async (c) => {
      await c.query(`UPDATE platform_config.versions SET status = 'pending', submitted_by = $2, submitted_at = now() WHERE id = $1`, [id, user.id]);
      await this.log(c, id, 'submitted', user);
    });
    await this.audit.record({ action: 'config.submitted', actorId: user.id, actorName: user.username, objectType: 'config_version', objectId: String(id) });
    return this.version(id);
  }

  /** 审批通过：配置人与审批人分离；同一方案同一时点只有一个生效版本。 */
  async approve(id: number, user: AuthUser, note?: string) {
    const v = await this.version(id);
    if (v.status !== 'pending') throw new BadRequestException('只有待审批的版本可以审批');
    if ([v.createdBy, v.editedBy, v.submittedBy].includes(user.id)) throw new ForbiddenException('配置与审批不得为同一人');
    const t = this.type(v.type);
    if (t.lockByPeriod) {
      const locked = await this.latestLock();
      if (locked && v.effectiveFrom <= monthEnd(locked)) throw new BadRequestException(`生效日期落入已锁定期间（锁定至 ${locked}）`);
    }
    const retro = v.effectiveFrom <= today();
    if (retro && !note) throw new BadRequestException('生效日期不晚于今天（当期或追溯生效），请填写审批意见说明原因');
    await this.db.tx(async (c) => {
      const later = await c.query<{ version_no: number }>(
        `SELECT version_no FROM platform_config.versions WHERE scheme_id = $1 AND status = 'published' AND effective_from >= $2 AND id <> $3`,
        [v.schemeId, v.effectiveFrom, id],
      );
      if (later.rowCount) throw new BadRequestException(`与已发布版本 v${later.rows[0].version_no} 的生效期冲突`);
      const prev = await c.query<{ id: string }>(
        `UPDATE platform_config.versions SET effective_to = $2
          WHERE scheme_id = $1 AND status = 'published' AND effective_from < $3 AND (effective_to IS NULL OR effective_to >= $3) RETURNING id`,
        [v.schemeId, dayBefore(v.effectiveFrom), v.effectiveFrom],
      );
      for (const p of prev.rows) await this.log(c, Number(p.id), 'superseded', user, { new: { effective_to: dayBefore(v.effectiveFrom) }, reason: `被 v${v.versionNo} 取代` });
      await c.query(`UPDATE platform_config.versions SET status = 'published', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [
        id,
        user.id,
        note ?? null,
      ]);
      await this.log(c, id, 'approved', user, { reason: note });
    });
    await this.audit.record({
      action: 'config.approved',
      actorId: user.id,
      actorName: user.username,
      objectType: 'config_version',
      objectId: String(id),
      detail: { scheme: v.schemeCode, versionNo: v.versionNo, effectiveFrom: v.effectiveFrom, retroactive: retro, note },
    });
    return this.version(id);
  }

  async reject(id: number, user: AuthUser, note?: string) {
    const v = await this.version(id);
    if (v.status !== 'pending') throw new BadRequestException('只有待审批的版本可以驳回');
    if (!note) throw new BadRequestException('请填写驳回原因');
    await this.db.tx(async (c) => {
      await c.query(`UPDATE platform_config.versions SET status = 'draft', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [id, user.id, note]);
      await this.log(c, id, 'rejected', user, { reason: note });
    });
    return this.version(id);
  }

  /** 供模块取数：某方案在某日生效的版本参数。 */
  async resolve<T = unknown>(type: string, code: string, on: string): Promise<{ versionId: number; versionNo: number; params: T } | null> {
    const [v] = await this.db.query<{ id: number; versionNo: number; params: T }>(
      `SELECT v.id::int, v.version_no AS "versionNo", v.params FROM platform_config.versions v JOIN platform_config.schemes s ON s.id = v.scheme_id
        WHERE s.type = $1 AND s.code = $2 AND v.status = 'published' AND v.effective_from <= $3 AND (v.effective_to IS NULL OR v.effective_to >= $3)`,
      [type, code, on],
    );
    return v ? { versionId: v.id, versionNo: v.versionNo, params: v.params } : null;
  }

  /** 某类型在某日生效的全部方案。 */
  async resolveAll<T = unknown>(type: string, on: string) {
    return this.db.query<{ schemeCode: string; schemeName: string; versionId: number; versionNo: number; params: T }>(
      `SELECT s.code AS "schemeCode", s.name AS "schemeName", v.id::int AS "versionId", v.version_no AS "versionNo", v.params
         FROM platform_config.versions v JOIN platform_config.schemes s ON s.id = v.scheme_id
        WHERE s.type = $1 AND v.status = 'published' AND v.effective_from <= $2 AND (v.effective_to IS NULL OR v.effective_to >= $2)
        ORDER BY s.code`,
      [type, on],
    );
  }

  // ───────── 期间锁 ─────────
  async locks() {
    return this.db.query(
      `SELECT l.period, l.reason, l.source, l.locked_at AS "lockedAt", u.display_name AS "lockedBy"
         FROM platform_config.period_locks l LEFT JOIN platform_identity.users u ON u.id = l.locked_by ORDER BY l.period DESC`,
    );
  }

  async latestLock(): Promise<string | null> {
    const [r] = await this.db.query<{ period: string }>(`SELECT max(period) AS period FROM platform_config.period_locks`);
    return r?.period ?? null;
  }

  async isLocked(period: string): Promise<boolean> {
    const rows = await this.db.query(`SELECT 1 FROM platform_config.period_locks WHERE period = $1`, [period]);
    return rows.length > 0;
  }

  async lock(period: string, reason: string, source: string | null, user: AuthUser | null) {
    if (!PERIOD_RE.test(period ?? '')) throw new BadRequestException('期间格式应为 YYYY-MM');
    if (!reason) throw new BadRequestException('请填写锁定原因');
    await this.db.query(
      `INSERT INTO platform_config.period_locks(period, reason, source, locked_by) VALUES ($1,$2,$3,$4) ON CONFLICT (period) DO NOTHING`,
      [period, reason, source, user?.id ?? null],
    );
    await this.audit.record({ action: 'config.period_locked', actorId: user?.id, actorName: user?.username ?? 'system', objectType: 'period', objectId: period, detail: { reason, source } });
    return { period, locked: true };
  }

  async unlock(period: string, reason: string, user: AuthUser) {
    if (!reason) throw new BadRequestException('请填写解锁原因');
    const later = await this.db.query<{ period: string }>(`SELECT period FROM platform_config.period_locks WHERE period > $1`, [period]);
    if (later.length) throw new BadRequestException(`请先解锁之后的期间：${later.map((r) => r.period).join('、')}`);
    await this.db.query(`DELETE FROM platform_config.period_locks WHERE period = $1`, [period]);
    await this.audit.record({ action: 'config.period_unlocked', actorId: user.id, actorName: user.username, objectType: 'period', objectId: period, detail: { reason } });
    return { period, locked: false };
  }
}
