import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../../platform/audit/audit.service';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser, hasPermission } from '../../platform/identity/permissions';
import { MdmService } from '../../platform/mdm/mdm.service';
import { CERT_REQUIREMENT, CertRequirementParams, DEFAULT_CERT_REQUIREMENT } from './compliance.config';

const TZ = 'Asia/Shanghai';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_FILE = 10 * 1024 * 1024;
export const GATE_ACTIONS: Record<string, string> = { purchase: '采购计划 / 采购单审批', shipment: '发货计划 / FBA 货件审批' };
const DAY = 86_400_000;

export type ReqStatus = 'ok' | 'expiring' | 'expired' | 'missing';
const RANK: Record<ReqStatus, number> = { ok: 0, expiring: 1, expired: 2, missing: 3 };
export const STATUS_NAME: Record<ReqStatus, string> = { ok: '有效', expiring: '即将到期', expired: '已过期', missing: '缺失' };

interface Sku {
  sku: string;
  parentAsin: string;
  parentName: string;
  category: string | null;
  buUnit: string | null;
  marketplaces: string[];
}
interface Cert {
  id: number;
  certType: string;
  certNo: string;
  lab: string | null;
  marketplaces: string[];
  issuedOn: string | null;
  expiresOn: string;
  fileName: string | null;
  skus: string[];
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/** 合规与认证：认证档案、SKU × 必备认证矩阵、到期提醒、放行检查（阻断）与特批。 */
@Injectable()
export class ComplianceService {
  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService,
    private readonly mdm: MdmService,
    private readonly audit: AuditService,
  ) {}

  async today() {
    return (await this.db.query<{ d: string }>(`SELECT (now() AT TIME ZONE '${TZ}')::date::text AS d`))[0].d;
  }

  async requirements(on?: string): Promise<{ params: CertRequirementParams; source: string }> {
    const [v] = await this.config.resolveAll<CertRequirementParams>(CERT_REQUIREMENT, on ?? (await this.today()));
    return v ? { params: v.params, source: `${v.schemeCode} v${v.versionNo}` } : { params: DEFAULT_CERT_REQUIREMENT, source: '内置默认' };
  }

  /** SKU 清单：来自 Listing 镜像（SKU 为空时用 MSKU），站点来自店铺。 */
  async skus(): Promise<Sku[]> {
    return this.db.query<Sku>(
      `SELECT coalesce(nullif(l.sku, ''), l.msku) AS sku, min(l.parent_asin) AS "parentAsin", min(p.name) AS "parentName", min(p.category) AS category, min(p.bu_unit) AS "buUnit",
              array_agg(DISTINCT s.marketplace ORDER BY s.marketplace) AS marketplaces
         FROM platform_mdm.listings l JOIN platform_mdm.shops s ON s.code = l.shop_code LEFT JOIN platform_mdm.parent_asins p ON p.asin = l.parent_asin
        GROUP BY 1 ORDER BY 1`,
    );
  }

  async certificates(opts: { includeRevoked?: boolean } = {}): Promise<(Cert & { revokedAt: Date | null; revokedReason: string | null; note: string | null; createdBy: string })[]> {
    return this.db.query(
      `SELECT c.id::int, c.cert_type AS "certType", c.cert_no AS "certNo", c.lab, c.marketplaces, c.issued_on::text AS "issuedOn", c.expires_on::text AS "expiresOn",
              c.file_name AS "fileName", c.note, c.created_by AS "createdBy", c.revoked_at AS "revokedAt", c.revoked_reason AS "revokedReason",
              coalesce(array_agg(cs.sku ORDER BY cs.sku) FILTER (WHERE cs.sku IS NOT NULL), '{}') AS skus
         FROM l2_compliance.certificates c LEFT JOIN l2_compliance.certificate_skus cs ON cs.cert_id = c.id
        WHERE ($1 OR c.revoked_at IS NULL) GROUP BY c.id ORDER BY c.expires_on, c.id`,
      [opts.includeRevoked ?? false],
    );
  }

  /** SKU × 必备认证状态（on 日）。每个认证组取覆盖该 SKU 与站点、到期最晚的一张。 */
  async evaluate(on: string, onlySkus?: string[]) {
    const { params, source } = await this.requirements(on);
    const window = Math.max(...params.remind_days);
    const certs = await this.certificates();
    const bySku = new Map<string, Cert[]>();
    for (const c of certs) for (const s of c.skus) bySku.set(s, [...(bySku.get(s) ?? []), c]);
    const all = await this.skus();
    const list = onlySkus ? onlySkus.map((s) => all.find((x) => x.sku === s) ?? { sku: s, parentAsin: '', parentName: '', category: null, buUnit: null, marketplaces: [] }) : all;
    const rows = list.map((sku) => {
      const reqs: { marketplace: string; group: string[]; status: ReqStatus; cert: { id: number; certType: string; certNo: string; expiresOn: string } | null; daysLeft: number | null }[] = [];
      const notes: string[] = [];
      if (!sku.parentAsin) notes.push('主数据中没有该 SKU');
      else if (!sku.category || !params.requirements[sku.category]) notes.push(`品类“${sku.category ?? '未设置'}”没有配置必备认证`);
      for (const mk of sku.marketplaces) {
        const groups = (sku.category && params.requirements[sku.category]?.[mk]) || [];
        if (sku.category && params.requirements[sku.category] && !groups.length) notes.push(`${sku.category} · ${mk} 没有配置必备认证`);
        for (const g of groups) {
          const cands = (bySku.get(sku.sku) ?? [])
            .filter((c) => g.includes(c.certType) && c.marketplaces.includes(mk) && (!c.issuedOn || c.issuedOn <= on))
            .sort((a, b) => b.expiresOn.localeCompare(a.expiresOn));
          const best = cands[0];
          let status: ReqStatus = 'missing';
          let daysLeft: number | null = null;
          if (best) {
            daysLeft = daysBetween(on, best.expiresOn);
            status = daysLeft < 0 ? 'expired' : daysLeft <= window ? 'expiring' : 'ok';
          }
          reqs.push({ marketplace: mk, group: g, status, cert: best ? { id: best.id, certType: best.certType, certNo: best.certNo, expiresOn: best.expiresOn } : null, daysLeft });
        }
      }
      const worst = reqs.reduce<ReqStatus>((w, r) => (RANK[r.status] > RANK[w] ? r.status : w), 'ok');
      return { ...sku, status: reqs.length ? worst : ('missing' as ReqStatus), configured: reqs.length > 0, requirements: reqs, notes };
    });
    return { on, source, remindDays: params.remind_days, rows };
  }

  async matrix(q: { on?: string }) {
    const on = q.on && DATE_RE.test(q.on) ? q.on : await this.today();
    const ev = await this.evaluate(on);
    const waivers = await this.waivers({ activeOn: on });
    const counts = { ok: 0, expiring: 0, expired: 0, missing: 0 } as Record<ReqStatus, number>;
    for (const r of ev.rows) counts[r.status]++;
    return { ...ev, counts, statusNames: STATUS_NAME, waivers };
  }

  // ───────── 认证档案 ─────────
  async createCertificate(
    user: AuthUser,
    b: { certType: string; certNo: string; lab?: string; marketplaces: string[]; issuedOn?: string; expiresOn: string; skus: string[]; fileName?: string; content?: string; mime?: string; note?: string },
  ) {
    if (!b?.certType?.trim() || !b.certNo?.trim()) throw new BadRequestException('请填写认证类型与证书编号');
    if (!DATE_RE.test(b.expiresOn ?? '')) throw new BadRequestException('有效期至格式应为 YYYY-MM-DD');
    if (b.issuedOn && (!DATE_RE.test(b.issuedOn) || b.issuedOn > b.expiresOn)) throw new BadRequestException('签发日期应为 YYYY-MM-DD 且不晚于有效期');
    if (!Array.isArray(b.marketplaces) || !b.marketplaces.length || b.marketplaces.some((m) => !/^[A-Z]{2}$/.test(m))) throw new BadRequestException('适用站点应为两位大写代码，如 US');
    if (!Array.isArray(b.skus) || !b.skus.length) throw new BadRequestException('请选择该证书覆盖的 SKU');
    const known = new Set((await this.skus()).map((s) => s.sku));
    const unknown = b.skus.filter((s) => !known.has(s));
    if (unknown.length) throw new BadRequestException(`主数据中没有这些 SKU：${unknown.join('、')}`);
    const types = new Set(Object.values((await this.requirements()).params.requirements).flatMap((m) => Object.values(m).flat(2)));
    if (!types.has(b.certType.trim())) throw new BadRequestException(`认证类型应为必备认证配置中的名称：${[...types].join(' / ')}`);
    let buf: Buffer | null = null;
    if (b.content) {
      if (!b.fileName) throw new BadRequestException('证书文件需要文件名');
      buf = Buffer.from(b.content, 'base64');
      if (buf.length > MAX_FILE) throw new BadRequestException('证书文件不能超过 10 MB');
    }
    const id = await this.db.tx(async (c) => {
      const { rows } = await c.query<{ id: number }>(
        `INSERT INTO l2_compliance.certificates(cert_type, cert_no, lab, marketplaces, issued_on, expires_on, file_name, mime, content, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id::int`,
        [b.certType.trim(), b.certNo.trim(), b.lab?.trim() || null, b.marketplaces, b.issuedOn || null, b.expiresOn, buf ? b.fileName : null, buf ? b.mime || null : null, buf, b.note?.trim() || null, user.username],
      );
      for (const s of new Set(b.skus)) await c.query(`INSERT INTO l2_compliance.certificate_skus(cert_id, sku) VALUES ($1,$2)`, [rows[0].id, s]);
      return rows[0].id;
    });
    await this.audit.record({ action: 'compliance.cert_created', actorId: user.id, actorName: user.username, objectType: 'certificate', objectId: String(id), detail: { certType: b.certType, certNo: b.certNo, expiresOn: b.expiresOn, skus: b.skus } });
    return { id };
  }

  async revokeCertificate(user: AuthUser, id: number, b: { reason?: string }) {
    if (!b?.reason?.trim()) throw new BadRequestException('请写明作废原因');
    const r = await this.db.query(`UPDATE l2_compliance.certificates SET revoked_at = now(), revoked_reason = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING id`, [id, b.reason.trim()]);
    if (!r.length) throw new NotFoundException('证书不存在或已作废');
    await this.audit.record({ action: 'compliance.cert_revoked', actorId: user.id, actorName: user.username, objectType: 'certificate', objectId: String(id), detail: { reason: b.reason } });
    return { id, revoked: true };
  }

  async file(id: number) {
    const [f] = await this.db.query<{ fileName: string; mime: string | null; content: Buffer | null }>(
      `SELECT file_name AS "fileName", mime, content FROM l2_compliance.certificates WHERE id = $1`,
      [id],
    );
    if (!f?.content) throw new NotFoundException('该证书没有上传文件');
    return f;
  }

  // ───────── 特批 ─────────
  async waivers(q: { activeOn?: string; status?: string } = {}) {
    return this.db.query<{ id: number; sku: string; action: string; reason: string; validUntil: string; status: string; requestedBy: string; requestedName: string; createdAt: Date; decidedName: string | null; decidedAt: Date | null; decisionNote: string | null }>(
      `SELECT id::int, sku, action, reason, valid_until::text AS "validUntil", status, requested_by AS "requestedBy", requested_name AS "requestedName", created_at AS "createdAt",
              decided_name AS "decidedName", decided_at AS "decidedAt", decision_note AS "decisionNote"
         FROM l2_compliance.waivers
        WHERE ($1::date IS NULL OR (status IN ('pending', 'approved') AND valid_until >= $1::date)) AND ($2::text IS NULL OR status = $2)
        ORDER BY created_at DESC`,
      [q.activeOn ?? null, q.status ?? null],
    );
  }

  async requestWaiver(user: AuthUser, b: { sku: string; action: string; reason: string; validUntil: string }) {
    if (!b?.sku) throw new BadRequestException('请指定 SKU');
    if (!['purchase', 'shipment', 'all'].includes(b.action)) throw new BadRequestException('特批动作应为 purchase / shipment / all');
    if (!b.reason?.trim()) throw new BadRequestException('请写明特批理由（如续证进度、风险控制措施）');
    const today = await this.today();
    if (!DATE_RE.test(b.validUntil ?? '') || b.validUntil < today) throw new BadRequestException('特批有效期应为今天或之后的日期');
    if (daysBetween(today, b.validUntil) > 90) throw new BadRequestException('特批有效期最长 90 天');
    const ev = (await this.evaluate(today, [b.sku])).rows[0];
    if (!ev.parentAsin) throw new BadRequestException(`主数据中没有 SKU ${b.sku}`);
    if (ev.status === 'ok' || ev.status === 'expiring') throw new BadRequestException(`${b.sku} 当前认证${STATUS_NAME[ev.status]}，无需特批`);
    const [w] = await this.db.query<{ id: number }>(
      `INSERT INTO l2_compliance.waivers(sku, action, reason, valid_until, requested_by, requested_name) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id::int`,
      [b.sku, b.action, b.reason.trim(), b.validUntil, user.id, user.username],
    );
    await this.audit.record({ action: 'compliance.waiver_requested', actorId: user.id, actorName: user.username, objectType: 'waiver', objectId: String(w.id), detail: b });
    return { id: w.id, status: 'pending' };
  }

  async decideWaiver(user: AuthUser, id: number, b: { approve: boolean; note?: string }) {
    const [w] = await this.db.query<{ status: string; requestedBy: string }>(`SELECT status, requested_by AS "requestedBy" FROM l2_compliance.waivers WHERE id = $1`, [id]);
    if (!w) throw new NotFoundException('特批申请不存在');
    if (w.status !== 'pending') throw new BadRequestException('该特批已处理');
    if (w.requestedBy === user.id) throw new ForbiddenException('申请人不能批准自己的特批');
    if (!b?.note?.trim()) throw new BadRequestException('请填写审批意见（特批须留痕）');
    const status = b.approve ? 'approved' : 'rejected';
    await this.db.query(`UPDATE l2_compliance.waivers SET status = $2, decided_by = $3, decided_name = $4, decided_at = now(), decision_note = $5 WHERE id = $1`, [id, status, user.id, user.username, b.note.trim()]);
    await this.audit.record({ action: `compliance.waiver_${status}`, actorId: user.id, actorName: user.username, objectType: 'waiver', objectId: String(id), detail: { note: b.note } });
    return { id, status };
  }

  // ───────── 放行检查（阻断） ─────────
  /**
   * 计划 / 采购 / 发货审批前调用：任一必备认证缺失或已过期即阻断；有效特批（动作匹配、未过期）可放行并留痕。
   * 即将到期不阻断，只提示。
   */
  async gate(actor: string, b: { skus: string[]; action: string; on?: string; ref?: string }) {
    if (!(b?.action in GATE_ACTIONS)) throw new BadRequestException(`动作应为 ${Object.keys(GATE_ACTIONS).join(' / ')}`);
    if (!Array.isArray(b.skus) || !b.skus.length) throw new BadRequestException('请提供要检查的 SKU');
    const on = b.on && DATE_RE.test(b.on) ? b.on : await this.today();
    const ev = await this.evaluate(on, [...new Set(b.skus)]);
    const approved = (await this.waivers({ activeOn: on, status: 'approved' })).filter((w) => w.action === 'all' || w.action === b.action);
    const results = ev.rows.map((r) => {
      const failing = r.requirements.filter((x) => x.status === 'expired' || x.status === 'missing');
      const blockedByMissingConfig = !r.configured;
      const reasons = [
        ...failing.map((x) => `${x.marketplace} ${x.group.join(' 或 ')} ${x.status === 'missing' ? '缺失' : `已于 ${x.cert!.expiresOn} 过期`}`),
        ...(blockedByMissingConfig ? r.notes : []),
      ];
      const warnings = r.requirements.filter((x) => x.status === 'expiring').map((x) => `${x.marketplace} ${x.cert!.certType} 将于 ${x.cert!.expiresOn} 到期（剩 ${x.daysLeft} 天）`);
      const waiver = reasons.length ? approved.find((w) => w.sku === r.sku) : undefined;
      return { sku: r.sku, parentAsin: r.parentAsin, status: r.status, allowed: !reasons.length || !!waiver, reasons, warnings, waiver: waiver ? { id: waiver.id, validUntil: waiver.validUntil, decidedName: waiver.decidedName, note: waiver.decisionNote } : null };
    });
    const blocked = results.filter((r) => !r.allowed).map((r) => r.sku);
    const waived = results.filter((r) => r.waiver).map((r) => r.sku);
    await this.db.query(
      `INSERT INTO l2_compliance.gate_checks(action, ref, on_date, skus, blocked, waived, actor_name) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [b.action, b.ref ?? null, on, b.skus, blocked, waived, actor],
    );
    return { action: b.action, actionName: GATE_ACTIONS[b.action], on, allowed: !blocked.length, blocked, waived, results };
  }

  async gateLog(limit = 50) {
    return this.db.query(
      `SELECT id::int, action, ref, on_date::text AS "onDate", skus, blocked, waived, actor_name AS "actorName", at FROM l2_compliance.gate_checks ORDER BY id DESC LIMIT $1`,
      [limit],
    );
  }

  /** 续证待办覆盖的 SKU：采购 / 开发 / 计划覆盖全部；其他人按数据范围（所在部门事业部 ∪ 本人当前负责的父 ASIN）。 */
  async skuScope(user: AuthUser): Promise<Set<string> | null> {
    if (hasPermission(user.permissions, 'l2.compliance.all_skus')) return null;
    const scope = await this.mdm.scopeFor(user);
    if (scope.all) return null;
    const today = await this.today();
    const owned = new Set(
      (await this.mdm.parentOwnershipSpans()).filter((s) => s.employeeId === scope.employeeId && s.validFrom <= today && (!s.validTo || s.validTo >= today)).map((s) => s.parentAsin),
    );
    return new Set((await this.skus()).filter((s) => owned.has(s.parentAsin) || (s.buUnit && scope.units.includes(s.buUnit))).map((s) => s.sku));
  }
}
