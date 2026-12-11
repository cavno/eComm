import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../../platform/audit/audit.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser, hasPermission } from '../../platform/identity/permissions';
import { round2 } from '../../platform/ingest/normalize';
import { MetricsRegistry } from '../../platform/metrics/metrics.registry';
import { OrgService } from '../../platform/org/org.service';
import { ReviewService } from './review.service';

const SYSTEM: AuthUser = { id: '00000000-0000-0000-0000-000000000000', username: 'system', displayName: '系统', roles: [], permissions: ['*'] };
const PERIOD_RE = /^\d{4}-\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const monthEnd = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
const SOURCE_KINDS = ['variance', 'anomaly', 'hypothesis', 'deviation', 'incentive', 'manual'] as const;
type SourceKind = (typeof SOURCE_KINDS)[number];
const ACTION_STATUS: Record<string, string> = { open: '待开始', in_progress: '进行中', done: '已完成 · 待验收', verified: '已验收', dropped: '已取消' };

interface BoardParent {
  parentAsin: string;
  name: string;
  buUnit: string | null;
  sales: number;
  gross: number;
  grossMargin: number | null;
  tacos: number | null;
  roiR3: number | null;
  salesTarget: number | null;
  grossTarget: number | null;
  salesAch: number | null;
  grossAch: number | null;
}
interface Suggestion {
  kind: SourceKind;
  ref: string | null;
  title: string;
  detail: string;
  ownerEmpNo: string | null;
  ownerName: string | null;
}
interface ActionRow {
  id: number;
  packId: number | null;
  period: string;
  title: string;
  detail: string | null;
  sourceKind: string;
  sourceRef: string | null;
  ownerId: string;
  ownerEmpNo: string;
  ownerName: string;
  dueDate: string;
  status: string;
  result: string | null;
  createdBy: string | null;
  verifyNote: string | null;
}

const ACTION_SELECT = `SELECT a.id::int, a.pack_id::int AS "packId", a.period, a.title, a.detail, a.source_kind AS "sourceKind", a.source_ref AS "sourceRef",
       a.owner_id AS "ownerId", a.owner_emp_no AS "ownerEmpNo", a.owner_name AS "ownerName", a.due_date::text AS "dueDate", a.status, a.result,
       a.created_by AS "createdBy", cu.display_name AS "createdByName", a.created_at AS "createdAt", a.done_at AS "doneAt",
       vu.display_name AS "verifiedBy", a.verified_at AS "verifiedAt", a.verify_note AS "verifyNote"
  FROM l3_review.actions a
  LEFT JOIN platform_identity.users cu ON cu.id = a.created_by
  LEFT JOIN platform_identity.users vu ON vu.id = a.verified_by`;

/**
 * 月度复盘包（v1.0 §7.5、v2.0 §4.6）：目标达成 → 偏差 Top N 与因子归因 → 异常 ASIN → 战略假设检验 → 角色执行偏差
 * → 激励健康度 → 行动项回顾；每个信号可一键转为行动项。发布后冻结快照。
 */
@Injectable()
export class PackService {
  constructor(
    private readonly db: DbService,
    private readonly review: ReviewService,
    private readonly metrics: MetricsRegistry,
    private readonly org: OrgService,
    private readonly audit: AuditService,
  ) {}

  // ───────── 复盘包 ─────────
  private async buildSnapshot(period: string) {
    const c = await this.review.cockpit(SYSTEM, period);
    const parents = c.parents as unknown as BoardParent[];
    const board = (await this.review.board(SYSTEM, period)) as unknown as { people: { empNo: string | null; name: string; scope: string[] }[] };
    const opsOf = new Map<string, { empNo: string; name: string }>();
    for (const p of board.people) for (const a of p.scope) if (p.empNo && !opsOf.has(a)) opsOf.set(a, { empNo: p.empNo, name: p.name });

    // ② 偏差 Top N：毛利偏差 = 量（销售额差 × 目标毛利率）+ 率（毛利率差 × 实际销售额）；广告费差另列
    const tgt = c.targetVersion && this.metrics.targets ? await this.metrics.targets.parentMonth([period], c.targetVersion) : [];
    const adTarget = new Map(tgt.filter((t) => t.parentAsin).map((t) => [t.parentAsin!, t.adSpend]));
    const variance = parents
      .filter((p) => p.grossTarget != null && p.salesTarget)
      .map((p) => {
        const tMargin = p.grossTarget! / p.salesTarget!;
        const aMargin = p.sales ? p.gross / p.sales : 0;
        const volume = (p.sales - p.salesTarget!) * tMargin;
        const rate = (aMargin - tMargin) * p.sales;
        const ad = Math.abs(p.tacos ?? 0) * p.sales;
        return {
          parentAsin: p.parentAsin,
          name: p.name,
          buUnit: p.buUnit,
          owner: opsOf.get(p.parentAsin) ?? null,
          sales: p.sales,
          salesTarget: p.salesTarget,
          gross: p.gross,
          grossTarget: p.grossTarget,
          grossGap: round2(p.gross - p.grossTarget!),
          volumeEffect: round2(volume),
          rateEffect: round2(rate),
          targetMargin: tMargin,
          actualMargin: aMargin,
          adSpend: round2(ad),
          adTarget: adTarget.get(p.parentAsin) ?? null,
          adGap: adTarget.has(p.parentAsin) ? round2(ad - adTarget.get(p.parentAsin)!) : null,
        };
      })
      .sort((a, b) => Math.abs(b.grossGap) - Math.abs(a.grossGap))
      .slice(0, 5);

    // ③ 异常 ASIN
    const anomalies = parents
      .map((p) => {
        const why: string[] = [];
        if (p.grossMargin != null && p.grossMargin < 0.05) why.push(`毛利率 ${(p.grossMargin * 100).toFixed(1)}% < 5%`);
        if (p.roiR3 != null && p.roiR3 < 2) why.push(`滚动 ROI ${p.roiR3.toFixed(2)} < 2`);
        if (p.salesAch != null && p.salesAch < 0.8) why.push(`销售达成 ${(p.salesAch * 100).toFixed(0)}% < 80%`);
        return { parentAsin: p.parentAsin, name: p.name, buUnit: p.buUnit, owner: opsOf.get(p.parentAsin) ?? null, reasons: why };
      })
      .filter((x) => x.reasons.length);

    // ⑦ 行动项回顾：到期（截止日 ≤ 本月末）或仍未关闭的往期行动项
    const end = monthEnd(period);
    const review = await this.db.query<ActionRow & { overdue: boolean }>(
      `${ACTION_SELECT} WHERE a.period < $1 AND (a.status NOT IN ('verified', 'dropped') OR (a.verified_at IS NOT NULL AND to_char(a.verified_at, 'YYYY-MM') = $1))
        ORDER BY a.due_date, a.id`,
      [period],
    );
    const actionsReview = review.map((a) => ({ ...a, overdue: !['done', 'verified', 'dropped'].includes(a.status) && a.dueDate <= end, statusLabel: ACTION_STATUS[a.status] }));

    // 建议行动项：每个负向信号一条，父 ASIN 类默认指派给当月主运营
    const sug: Suggestion[] = [];
    const own = (asin: string) => opsOf.get(asin) ?? null;
    for (const v of variance.filter((x) => x.grossGap < 0)) {
      const main = Math.abs(v.volumeEffect) >= Math.abs(v.rateEffect) ? '量（销售额不足）' : '率（毛利率下滑）';
      sug.push({ kind: 'variance', ref: v.parentAsin, title: `${v.name} 毛利低于目标 ${Math.round(-v.grossGap)}，主因${main}`, detail: `量 ${Math.round(v.volumeEffect)} / 率 ${Math.round(v.rateEffect)}`, ownerEmpNo: own(v.parentAsin)?.empNo ?? null, ownerName: own(v.parentAsin)?.name ?? null });
    }
    for (const a of anomalies) sug.push({ kind: 'anomaly', ref: a.parentAsin, title: `${a.name}：${a.reasons.join('；')}`, detail: '查明原因并给出改善或角色调整建议', ownerEmpNo: a.owner?.empNo ?? null, ownerName: a.owner?.name ?? null });
    for (const h of c.hypotheses.filter((x) => x.verdict === '不支持')) sug.push({ kind: 'hypothesis', ref: h.code, title: `战略假设 ${h.code} 未被数据支持：${h.statement}`, detail: h.basis, ownerEmpNo: null, ownerName: null });
    for (const d of c.deviations.filter((x) => x.kind !== '建议角色不一致')) sug.push({ kind: 'deviation', ref: d.parentAsin, title: `${d.name}（${d.role ?? '未设定'}）${d.kind}`, detail: d.text, ownerEmpNo: own(d.parentAsin)?.empNo ?? null, ownerName: own(d.parentAsin)?.name ?? null });
    for (const a of (c.incentive.alerts ?? []) as { level: string; topic: string; text: string }[]) sug.push({ kind: 'incentive', ref: a.topic, title: `激励健康度【${a.topic}】`, detail: a.text, ownerEmpNo: null, ownerName: null });

    return {
      period,
      targetVersion: c.targetVersion,
      intent: c.intent,
      achievement: c.units,
      trend: c.trend,
      variance,
      anomalies,
      bounds: c.bounds,
      hypotheses: c.hypotheses,
      deviations: c.deviations,
      incentive: c.incentive,
      actionsReview,
      suggestions: sug,
    };
  }

  async packs() {
    return this.db.query(
      `SELECT p.id::int, p.period, p.status, p.generated_at AS "generatedAt", gu.display_name AS "generatedBy", p.published_at AS "publishedAt", pu.display_name AS "publishedBy",
              (SELECT count(*)::int FROM l3_review.actions a WHERE a.pack_id = p.id) AS actions,
              jsonb_array_length(p.snapshot->'suggestions') AS signals
         FROM l3_review.packs p
         LEFT JOIN platform_identity.users gu ON gu.id = p.generated_by
         LEFT JOIN platform_identity.users pu ON pu.id = p.published_by
        ORDER BY p.period DESC`,
    );
  }

  /** 生成（或重新生成）草稿复盘包；已发布的期间不能再生成。 */
  async generate(period: string, user: AuthUser) {
    if (!PERIOD_RE.test(period ?? '')) throw new BadRequestException('期间格式应为 YYYY-MM');
    const [cur] = await this.db.query<{ id: number; status: string }>(`SELECT id::int, status FROM l3_review.packs WHERE period = $1`, [period]);
    if (cur?.status === 'published') throw new BadRequestException(`${period} 复盘包已发布，快照已冻结`);
    const snap = await this.buildSnapshot(period);
    const [p] = await this.db.query<{ id: number }>(
      `INSERT INTO l3_review.packs(period, snapshot, generated_by) VALUES ($1, $2, $3)
       ON CONFLICT (period) DO UPDATE SET snapshot = EXCLUDED.snapshot, generated_by = EXCLUDED.generated_by, generated_at = now()
       RETURNING id::int`,
      [period, JSON.stringify(snap), user.id],
    );
    await this.audit.record({ action: 'review.pack_generated', actorId: user.id, actorName: user.username, objectType: 'review_pack', objectId: String(p.id), detail: { period, signals: snap.suggestions.length } });
    return { id: p.id, period, status: 'draft', signals: snap.suggestions.length };
  }

  async pack(id: number, user: AuthUser) {
    const [p] = await this.db.query<{ id: number; period: string; status: string; snapshot: Record<string, unknown>; summary: string | null; generatedAt: string; publishedAt: string | null; publishedBy: string | null }>(
      `SELECT p.id::int, p.period, p.status, p.snapshot, p.summary, p.generated_at AS "generatedAt", p.published_at AS "publishedAt", pu.display_name AS "publishedBy"
         FROM l3_review.packs p LEFT JOIN platform_identity.users pu ON pu.id = p.published_by WHERE p.id = $1`,
      [id],
    );
    if (!p) throw new NotFoundException('复盘包不存在');
    const snapshot = { ...p.snapshot };
    // 激励健康度含个人零发放原因：无权限者只看到提示
    if (!hasPermission(user.permissions, 'l3.review.incentive_health')) {
      snapshot.incentive = { available: false, note: '激励健康度仅对财务、HR 与总经理开放' };
      snapshot.suggestions = ((snapshot.suggestions as Suggestion[]) ?? []).filter((s) => s.kind !== 'incentive');
    }
    const actions = await this.db.query(`${ACTION_SELECT} WHERE a.pack_id = $1 ORDER BY a.id`, [id]);
    return { ...p, snapshot, actions };
  }

  async publish(id: number, user: AuthUser, summary: string) {
    const [p] = await this.db.query<{ status: string; period: string }>(`SELECT status, period FROM l3_review.packs WHERE id = $1`, [id]);
    if (!p) throw new NotFoundException('复盘包不存在');
    if (p.status === 'published') throw new BadRequestException('复盘包已发布');
    if (!summary?.trim()) throw new BadRequestException('请填写复盘结论（本月主要问题与决定）');
    await this.db.query(`UPDATE l3_review.packs SET status = 'published', summary = $2, published_by = $3, published_at = now() WHERE id = $1`, [id, summary, user.id]);
    await this.audit.record({ action: 'review.pack_published', actorId: user.id, actorName: user.username, objectType: 'review_pack', objectId: String(id), detail: { period: p.period } });
    return { id, status: 'published' };
  }

  // ───────── 行动项 ─────────
  async assignees(period?: string) {
    const p = period && PERIOD_RE.test(period) ? period : new Date().toISOString().slice(0, 7);
    const roster = await this.org.incentiveRoster(`${p}-01`, monthEnd(p));
    return roster.map((r) => ({ empNo: r.empNo, name: r.name, positionName: r.positionName, unitCode: r.unitCode })).sort((a, b) => a.empNo.localeCompare(b.empNo));
  }

  private async me(user: AuthUser) {
    return (await this.org.contextForUser(user.id))?.employeeId ?? null;
  }
  private canAssign = (u: AuthUser) => hasPermission(u.permissions, 'l3.review.assign') || hasPermission(u.permissions, 'l3.review.manage');

  async actions(user: AuthUser, f: { scope?: string; status?: string; period?: string }) {
    const mine = f.scope !== 'all' || !this.canAssign(user);
    const me = await this.me(user);
    if (mine && !me) return [];
    return this.db.query(
      `${ACTION_SELECT} WHERE ($1::uuid IS NULL OR a.owner_id = $1) AND ($2::text IS NULL OR a.status = $2) AND ($3::text IS NULL OR a.period = $3)
        ORDER BY CASE WHEN a.status IN ('verified', 'dropped') THEN 1 ELSE 0 END, a.due_date, a.id`,
      [mine ? me : null, f.status || null, f.period || null],
    );
  }

  private async action(id: number): Promise<ActionRow> {
    const [a] = await this.db.query<ActionRow>(`${ACTION_SELECT} WHERE a.id = $1`, [id]);
    if (!a) throw new NotFoundException('行动项不存在');
    return a;
  }

  async actionDetail(id: number, user: AuthUser) {
    const a = await this.action(id);
    if (!this.canAssign(user) && a.ownerId !== (await this.me(user))) throw new ForbiddenException('只能查看本人的行动项');
    const updates = await this.db.query(
      `SELECT status_from AS "statusFrom", status_to AS "statusTo", note, actor_name AS "actorName", at FROM l3_review.action_updates WHERE action_id = $1 ORDER BY id`,
      [id],
    );
    return { ...a, statusLabel: ACTION_STATUS[a.status], updates };
  }

  async createAction(input: { packId?: number; period?: string; title: string; detail?: string; sourceKind?: string; sourceRef?: string; ownerEmpNo: string; dueDate: string }, user: AuthUser) {
    let period = input.period;
    if (input.packId) {
      const [p] = await this.db.query<{ period: string }>(`SELECT period FROM l3_review.packs WHERE id = $1`, [input.packId]);
      if (!p) throw new NotFoundException('复盘包不存在');
      period = p.period;
    }
    if (!period || !PERIOD_RE.test(period)) throw new BadRequestException('请指定复盘包或期间');
    if (!input.title?.trim()) throw new BadRequestException('请填写行动项');
    const kind = (input.sourceKind ?? 'manual') as SourceKind;
    if (!SOURCE_KINDS.includes(kind)) throw new BadRequestException(`未知来源：${input.sourceKind}`);
    if (!DATE_RE.test(input.dueDate ?? '')) throw new BadRequestException('请填写截止日期（YYYY-MM-DD）');
    if (input.dueDate < `${period}-01`) throw new BadRequestException('截止日期不能早于复盘期间');
    const e = await this.org.employeeByNo(input.ownerEmpNo);
    if (!e || e.status !== 'active') throw new BadRequestException('责任人不存在或已离职');
    const [a] = await this.db.query<{ id: number }>(
      `INSERT INTO l3_review.actions(pack_id, period, title, detail, source_kind, source_ref, owner_id, owner_emp_no, owner_name, due_date, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id::int`,
      [input.packId ?? null, period, input.title, input.detail ?? null, kind, input.sourceRef ?? null, e.id, input.ownerEmpNo, e.name, input.dueDate, user.id],
    );
    await this.db.query(`INSERT INTO l3_review.action_updates(action_id, status_to, note, actor_id, actor_name) VALUES ($1, 'open', $2, $3, $4)`, [a.id, `指派给 ${e.name}，截止 ${input.dueDate}`, user.id, user.username]);
    await this.audit.record({ action: 'review.action_created', actorId: user.id, actorName: user.username, objectType: 'review_action', objectId: String(a.id), detail: { title: input.title, owner: input.ownerEmpNo, due: input.dueDate } });
    return this.action(a.id);
  }

  /** 进展：责任人推进 open → in_progress → done（完成须写结果）；指派人可取消（须写理由）。 */
  async progress(id: number, body: { status?: string; note: string; result?: string }, user: AuthUser) {
    const a = await this.action(id);
    const isOwner = a.ownerId === (await this.me(user));
    if (!isOwner && !this.canAssign(user)) throw new ForbiddenException('只有责任人或指派人可以更新行动项');
    if (['verified', 'dropped'].includes(a.status)) throw new BadRequestException('行动项已关闭');
    if (!body?.note?.trim()) throw new BadRequestException('请填写进展说明');
    const to = body.status ?? a.status;
    const allowed: Record<string, string[]> = { open: ['open', 'in_progress', 'done', 'dropped'], in_progress: ['in_progress', 'done', 'dropped'], done: ['done', 'in_progress'] };
    if (!allowed[a.status]?.includes(to)) throw new BadRequestException(`不能从「${ACTION_STATUS[a.status]}」改为「${ACTION_STATUS[to] ?? to}」`);
    if (to === 'dropped' && !this.canAssign(user)) throw new ForbiddenException('取消行动项需由指派人操作');
    if (to === 'done' && !(body.result ?? a.result)?.trim()) throw new BadRequestException('完成须填写结果（做了什么、数据变化）');
    await this.db.tx(async (c) => {
      await c.query(
        `UPDATE l3_review.actions SET status = $2, result = coalesce($3, result), done_at = CASE WHEN $2 = 'done' THEN now() WHEN $2 = 'in_progress' THEN NULL ELSE done_at END WHERE id = $1`,
        [id, to, body.result ?? null],
      );
      await c.query(`INSERT INTO l3_review.action_updates(action_id, status_from, status_to, note, actor_id, actor_name) VALUES ($1,$2,$3,$4,$5,$6)`, [id, a.status, to, body.note, user.id, user.username]);
    });
    return this.actionDetail(id, user);
  }

  /** 下次复盘验收：只验收“已完成”的行动项；验收人不能是责任人；不通过则退回进行中。 */
  async verify(id: number, body: { accept: boolean; note: string }, user: AuthUser) {
    const a = await this.action(id);
    if (a.status !== 'done') throw new BadRequestException('只有已完成的行动项可以验收');
    if (a.ownerId === (await this.me(user))) throw new ForbiddenException('责任人不能验收自己的行动项');
    if (!body?.note?.trim()) throw new BadRequestException('请填写验收意见');
    const to = body.accept ? 'verified' : 'in_progress';
    await this.db.tx(async (c) => {
      await c.query(
        `UPDATE l3_review.actions SET status = $2, verified_by = CASE WHEN $2 = 'verified' THEN $3::uuid END, verified_at = CASE WHEN $2 = 'verified' THEN now() END,
                verify_note = $4, done_at = CASE WHEN $2 = 'verified' THEN done_at END WHERE id = $1`,
        [id, to, user.id, body.note],
      );
      await c.query(`INSERT INTO l3_review.action_updates(action_id, status_from, status_to, note, actor_id, actor_name) VALUES ($1,'done',$2,$3,$4,$5)`, [id, to, `验收${body.accept ? '通过' : '不通过'}：${body.note}`, user.id, user.username]);
    });
    await this.audit.record({ action: 'review.action_verified', actorId: user.id, actorName: user.username, objectType: 'review_action', objectId: String(id), detail: body });
    return this.actionDetail(id, user);
  }
}
