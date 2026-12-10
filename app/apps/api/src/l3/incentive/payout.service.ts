import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { AuditService } from '../../platform/audit/audit.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser, hasPermission } from '../../platform/identity/permissions';
import { round2 } from '../../platform/ingest/normalize';
import { MdmService } from '../../platform/mdm/mdm.service';
import { OrgService } from '../../platform/org/org.service';
import { SalesService } from '../../l2/sales/sales.service';
import { AttributionService } from '../attribution/attribution.service';

const PERIOD_RE = /^\d{4}-\d{2}$/;
const lastDay = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
const KIND: Record<string, string> = { current: '当期发放', deferred_release: '递延到期释放', adjustment: '申诉调整' };

/**
 * 提成结果之后的环节：员工明细下钻、提成申诉、发放批次（当期 + 到期递延 + 申诉调整）的审批、发放与导出。
 */
@Injectable()
export class PayoutService {
  constructor(
    private readonly db: DbService,
    private readonly mdm: MdmService,
    private readonly org: OrgService,
    private readonly sales: SalesService,
    private readonly attribution: AttributionService,
    private readonly audit: AuditService,
  ) {}

  private async visibleIds(user: AuthUser): Promise<{ all: boolean; ids: Set<string>; self: string | null }> {
    if (hasPermission(user.permissions, 'l3.incentive.view_all')) return { all: true, ids: new Set(), self: null };
    const scope = await this.mdm.scopeFor(user, 'l3.incentive.view_all');
    if (scope.all) return { all: true, ids: new Set(), self: scope.employeeId };
    const ids = await this.org.employeeIdsInUnits(scope.units);
    if (scope.employeeId) ids.add(scope.employeeId);
    return { all: false, ids, self: scope.employeeId };
  }

  private async assertVisible(user: AuthUser, empNo: string) {
    const e = await this.org.employeeByNo(empNo);
    if (!e) throw new NotFoundException('员工不存在');
    const v = await this.visibleIds(user);
    if (!v.all && !v.ids.has(e.id)) throw new ForbiddenException('无权查看该员工的提成明细');
    return { ...e, self: v.self === e.id };
  }

  // ───────── 明细下钻 ─────────
  /** 员工 → 方案结果（含计算轨迹）→ 父 ASIN → MSKU → 销售明细行（逐层）。 */
  async detail(user: AuthUser, period: string, empNo: string) {
    const e = await this.assertVisible(user, empNo);
    const [run] = await this.db.query<{ id: number; status: string }>(`SELECT id::int, status FROM l3_incentive.runs WHERE period = $1 AND status <> 'superseded'`, [period]);
    if (!run) throw new NotFoundException(`${period} 尚未核算提成`);
    const results = await this.db.query(
      `SELECT id::int, scheme_code AS "schemeCode", scheme_label AS scheme, version_no AS "versionNo", base::float8, gate, calc::float8, coefs, deduct::float8, cap::float8,
              pool_out::float8 AS "poolOut", pool_in::float8 AS "poolIn", final::float8, current_pay::float8 AS current, deferred::float8, release_at AS "releaseAt", note, trace
         FROM l3_incentive.results WHERE run_id = $1 AND emp_no = $2 ORDER BY seq`,
      [run.id, empNo],
    );
    let lines: { rows: Record<string, unknown>[] } = { rows: [] };
    try {
      lines = await this.attribution.lines(user, period, { empNo });
    } catch {
      /* 归属尚未计算时只返回结果 */
    }
    const appeals = await this.db.query(
      `SELECT id::int, scheme_code AS "schemeCode", reason, status, adjustment::float8, resolution, created_at AS "createdAt" FROM l3_incentive.appeals
        WHERE period = $1 AND employee_id = $2 ORDER BY id`,
      [period, e.id],
    );
    return { period, empNo, name: e.name, runStatus: run.status, isSelf: e.self, results, attribution: lines.rows, appeals };
  }

  /** 销售明细行（费用项）；只有该员工在此行上有归属时可看。 */
  async salesRow(user: AuthUser, period: string, empNo: string, rowId: number) {
    await this.assertVisible(user, empNo);
    const { rows } = await this.attribution.lines(user, period, { empNo });
    if (!rows.some((r) => r.salesRowId === rowId)) throw new ForbiddenException('该员工在此行上没有业绩归属');
    const r = await this.sales.rowById(rowId);
    if (!r) throw new NotFoundException('销售明细行不存在');
    return r;
  }

  // ───────── 提成申诉 ─────────
  async appeal(user: AuthUser, resultId: number, reason: string) {
    const [r] = await this.db.query<{ runId: number; period: string; employeeId: string; empNo: string; name: string; schemeCode: string; status: string }>(
      `SELECT r.run_id::int AS "runId", r.period, r.employee_id AS "employeeId", r.emp_no AS "empNo", r.emp_name AS name, r.scheme_code AS "schemeCode", u.status
         FROM l3_incentive.results r JOIN l3_incentive.runs u ON u.id = r.run_id WHERE r.id = $1`,
      [resultId],
    );
    if (!r) throw new NotFoundException('结果行不存在');
    const v = await this.visibleIds(user);
    if (v.self !== r.employeeId) throw new ForbiddenException('只能对本人的提成结果申诉');
    if (r.status !== 'computed') throw new BadRequestException('只能在核算结果确认前申诉');
    if (!reason?.trim()) throw new BadRequestException('请填写申诉理由');
    const [a] = await this.db.query<{ id: number }>(
      `INSERT INTO l3_incentive.appeals(run_id, period, employee_id, emp_no, emp_name, scheme_code, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id::int`,
      [r.runId, r.period, r.employeeId, r.empNo, r.name, r.schemeCode, reason, user.id],
    );
    await this.audit.record({ action: 'incentive.appealed', actorId: user.id, actorName: user.username, objectType: 'incentive_appeal', objectId: String(a.id), detail: { period: r.period, scheme: r.schemeCode, reason } });
    return { id: a.id, status: 'open' };
  }

  async appeals(period: string) {
    return this.db.query(
      `SELECT a.id::int, a.period, a.emp_no AS "empNo", a.emp_name AS name, a.scheme_code AS "schemeCode", a.reason, a.status, a.adjustment::float8, a.resolution,
              a.created_at AS "createdAt", a.resolved_at AS "resolvedAt", u.display_name AS "resolvedBy"
         FROM l3_incentive.appeals a LEFT JOIN platform_identity.users u ON u.id = a.resolved_by WHERE a.period = $1 ORDER BY a.id`,
      [period],
    );
  }

  /** 处理申诉：改判给出调整金额（正负均可，进入发放调整），或驳回；处理人不能是申诉人。 */
  async resolveAppeal(user: AuthUser, id: number, body: { accept: boolean; adjustment?: number; note: string }) {
    const [a] = await this.db.query<{ status: string; createdBy: string | null; employeeId: string }>(
      `SELECT status, created_by AS "createdBy", employee_id AS "employeeId" FROM l3_incentive.appeals WHERE id = $1`,
      [id],
    );
    if (!a) throw new NotFoundException('申诉不存在');
    if (a.status !== 'open') throw new BadRequestException('申诉已处理');
    const v = await this.visibleIds(user);
    if (a.createdBy === user.id || v.self === a.employeeId) throw new ForbiddenException('不能处理本人的申诉');
    if (!body?.note?.trim()) throw new BadRequestException('请填写处理意见');
    const adj = body.accept ? Number(body.adjustment ?? 0) : 0;
    if (body.accept && (!Number.isFinite(adj) || adj === 0)) throw new BadRequestException('改判须给出非零的调整金额（重算解决的问题请驳回并说明）');
    await this.db.query(
      `UPDATE l3_incentive.appeals SET status = $2, adjustment = $3, resolution = $4, resolved_by = $5, resolved_at = now() WHERE id = $1`,
      [id, body.accept ? 'accepted' : 'rejected', round2(adj), body.note, user.id],
    );
    await this.audit.record({ action: 'incentive.appeal_resolved', actorId: user.id, actorName: user.username, objectType: 'incentive_appeal', objectId: String(id), detail: { accept: body.accept, adjustment: adj } });
    return { id, status: body.accept ? 'accepted' : 'rejected', adjustment: round2(adj) };
  }

  // ───────── 发放批次 ─────────
  async createPayout(period: string, user: AuthUser) {
    if (!PERIOD_RE.test(period ?? '')) throw new BadRequestException('期间格式应为 YYYY-MM');
    const [run] = await this.db.query<{ id: number; status: string }>(`SELECT id::int, status FROM l3_incentive.runs WHERE period = $1 AND status <> 'superseded'`, [period]);
    if (!run || run.status !== 'confirmed') throw new BadRequestException(`${period} 的提成核算尚未确认，不能编制发放批次`);
    const [exists] = await this.db.query(`SELECT 1 FROM l3_incentive.payouts WHERE period = $1 AND status <> 'cancelled'`, [period]);
    if (exists) throw new BadRequestException(`${period} 已有发放批次`);
    const end = lastDay(period);
    return this.db.tx(async (c) => {
      const { rows: p } = await c.query<{ id: string }>(`INSERT INTO l3_incentive.payouts(period, created_by) VALUES ($1,$2) RETURNING id`, [period, user.id]);
      const pid = Number(p[0].id);
      // ① 当期发放
      await c.query(
        `INSERT INTO l3_incentive.payout_lines(payout_id, employee_id, emp_no, emp_name, position_name, scheme_code, scheme_label, source_period, kind, result_id, amount)
         SELECT $1, employee_id, emp_no, emp_name, position_name, scheme_code, scheme_label, period, 'current', id, current_pay
           FROM l3_incentive.results WHERE run_id = $2 AND current_pay <> 0`,
        [pid, run.id],
      );
      // ② 已确认期间中、发放时点不晚于本期期末、尚未释放的递延
      await c.query(
        `INSERT INTO l3_incentive.payout_lines(payout_id, employee_id, emp_no, emp_name, position_name, scheme_code, scheme_label, source_period, kind, result_id, amount)
         SELECT $1, r.employee_id, r.emp_no, r.emp_name, r.position_name, r.scheme_code, r.scheme_label, r.period, 'deferred_release', r.id, r.deferred
           FROM l3_incentive.results r JOIN l3_incentive.runs u ON u.id = r.run_id AND u.status = 'confirmed'
          WHERE r.deferred <> 0 AND r.period <= $2 AND r.release_at ~ '^\\d{4}-\\d{2}-\\d{2}' AND substring(r.release_at, 1, 10)::date <= $3::date
            AND NOT EXISTS (SELECT 1 FROM l3_incentive.payout_lines l JOIN l3_incentive.payouts q ON q.id = l.payout_id AND q.status <> 'cancelled'
                             WHERE l.result_id = r.id AND l.kind = 'deferred_release')`,
        [pid, period, end],
      );
      // ③ 已改判、尚未发放的申诉调整
      await c.query(
        `INSERT INTO l3_incentive.payout_lines(payout_id, employee_id, emp_no, emp_name, position_name, scheme_code, scheme_label, source_period, kind, appeal_id, amount)
         SELECT $1, a.employee_id, a.emp_no, a.emp_name, coalesce(r.position_name, ''), a.scheme_code, coalesce(r.scheme_label, a.scheme_code), a.period, 'adjustment', a.id, a.adjustment
           FROM l3_incentive.appeals a
           LEFT JOIN LATERAL (SELECT position_name, scheme_label FROM l3_incentive.results x WHERE x.run_id = a.run_id AND x.employee_id = a.employee_id AND x.scheme_code = a.scheme_code LIMIT 1) r ON true
          WHERE a.status = 'accepted' AND a.adjustment <> 0 AND a.period <= $2
            AND NOT EXISTS (SELECT 1 FROM l3_incentive.payout_lines l JOIN l3_incentive.payouts q ON q.id = l.payout_id AND q.status <> 'cancelled'
                             WHERE l.appeal_id = a.id)`,
        [pid, period],
      );
      const { rows: t } = await c.query<{ kind: string; amount: number; people: number }>(
        `SELECT kind, sum(amount)::float8 AS amount, count(DISTINCT employee_id)::int AS people FROM l3_incentive.payout_lines WHERE payout_id = $1 GROUP BY kind`,
        [pid],
      );
      const { rows: ppl } = await c.query<{ n: number }>(`SELECT count(DISTINCT employee_id)::int AS n FROM l3_incentive.payout_lines WHERE payout_id = $1`, [pid]);
      const by = (k: string) => round2(t.find((x) => x.kind === k)?.amount ?? 0);
      const totals = { current: by('current'), deferredRelease: by('deferred_release'), adjustment: by('adjustment'), total: round2(by('current') + by('deferred_release') + by('adjustment')), people: ppl[0].n };
      await c.query(`UPDATE l3_incentive.payouts SET totals = $2 WHERE id = $1`, [pid, JSON.stringify(totals)]);
      await this.audit.record({ action: 'incentive.payout_created', actorId: user.id, actorName: user.username, objectType: 'incentive_payout', objectId: String(pid), detail: { period, ...totals } });
      return { id: pid, period, status: 'pending', totals };
    });
  }

  private async payout(id: number) {
    const [p] = await this.db.query<{ id: number; period: string; status: string; createdBy: string | null; totals: Record<string, number> }>(
      `SELECT id::int, period, status, created_by AS "createdBy", totals FROM l3_incentive.payouts WHERE id = $1`,
      [id],
    );
    if (!p) throw new NotFoundException('发放批次不存在');
    return p;
  }

  async approvePayout(id: number, user: AuthUser) {
    const p = await this.payout(id);
    if (p.status !== 'pending') throw new BadRequestException(`批次状态为 ${p.status}，不能审批`);
    if (p.createdBy === user.id) throw new ForbiddenException('编制人与审批人不能为同一人');
    await this.db.query(`UPDATE l3_incentive.payouts SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1`, [id, user.id]);
    await this.audit.record({ action: 'incentive.payout_approved', actorId: user.id, actorName: user.username, objectType: 'incentive_payout', objectId: String(id), detail: p.totals });
    return { id, status: 'approved' };
  }

  async markPaid(id: number, user: AuthUser) {
    const p = await this.payout(id);
    if (p.status !== 'approved') throw new BadRequestException('批次审批通过后才能标记已发放');
    await this.db.query(`UPDATE l3_incentive.payouts SET status = 'paid', paid_by = $2, paid_at = now() WHERE id = $1`, [id, user.id]);
    await this.audit.record({ action: 'incentive.payout_paid', actorId: user.id, actorName: user.username, objectType: 'incentive_payout', objectId: String(id), detail: p.totals });
    return { id, status: 'paid' };
  }

  async cancelPayout(id: number, user: AuthUser) {
    const p = await this.payout(id);
    if (p.status !== 'pending') throw new BadRequestException('只有待审批的批次可以作废');
    await this.db.query(`UPDATE l3_incentive.payouts SET status = 'cancelled' WHERE id = $1`, [id]);
    await this.audit.record({ action: 'incentive.payout_cancelled', actorId: user.id, actorName: user.username, objectType: 'incentive_payout', objectId: String(id) });
    return { id, status: 'cancelled' };
  }

  async payouts(period?: string) {
    return this.db.query(
      `SELECT p.id::int, p.period, p.status, p.totals, p.created_at AS "createdAt", cu.display_name AS "createdBy", p.approved_at AS "approvedAt",
              au.display_name AS "approvedBy", p.paid_at AS "paidAt", pu.display_name AS "paidBy"
         FROM l3_incentive.payouts p
         LEFT JOIN platform_identity.users cu ON cu.id = p.created_by
         LEFT JOIN platform_identity.users au ON au.id = p.approved_by
         LEFT JOIN platform_identity.users pu ON pu.id = p.paid_by
        WHERE ($1::text IS NULL OR p.period = $1) ORDER BY p.period DESC, p.id DESC`,
      [period ?? null],
    );
  }

  async lines(id: number) {
    await this.payout(id);
    return this.db.query<{ empNo: string; name: string; position: string; scheme: string; sourcePeriod: string; kind: string; amount: number }>(
      `SELECT emp_no AS "empNo", emp_name AS name, position_name AS position, scheme_label AS scheme, source_period AS "sourcePeriod", kind, amount::float8
         FROM l3_incentive.payout_lines WHERE payout_id = $1 ORDER BY emp_no, source_period, kind, scheme_code`,
      [id],
    );
  }

  /** 导出 XLSX：明细与按人汇总两张表（不含薪资字段）。 */
  async export(id: number, user: AuthUser) {
    const p = await this.payout(id);
    const lines = await this.lines(id);
    const wb = new ExcelJS.Workbook();
    wb.creator = 'eComm OS';
    const byPerson = new Map<string, { name: string; position: string; current: number; deferred: number; adjustment: number }>();
    for (const l of lines) {
      const m = byPerson.get(l.empNo) ?? { name: l.name, position: l.position, current: 0, deferred: 0, adjustment: 0 };
      if (l.kind === 'current') m.current += l.amount;
      else if (l.kind === 'deferred_release') m.deferred += l.amount;
      else m.adjustment += l.amount;
      byPerson.set(l.empNo, m);
    }
    const sum = wb.addWorksheet('按人汇总');
    sum.columns = [
      { header: '工号', key: 'empNo', width: 10 },
      { header: '姓名', key: 'name', width: 10 },
      { header: '岗位', key: 'position', width: 18 },
      { header: '当期发放', key: 'current', width: 14, style: { numFmt: '#,##0.00' } },
      { header: '递延到期释放', key: 'deferred', width: 14, style: { numFmt: '#,##0.00' } },
      { header: '申诉调整', key: 'adjustment', width: 12, style: { numFmt: '#,##0.00' } },
      { header: '本次发放合计', key: 'total', width: 14, style: { numFmt: '#,##0.00' } },
    ];
    for (const [empNo, m] of [...byPerson.entries()].sort()) {
      sum.addRow({ empNo, ...m, current: round2(m.current), deferred: round2(m.deferred), adjustment: round2(m.adjustment), total: round2(m.current + m.deferred + m.adjustment) });
    }
    sum.addRow({ empNo: '合计', current: p.totals.current, deferred: p.totals.deferredRelease, adjustment: p.totals.adjustment, total: p.totals.total });
    const det = wb.addWorksheet('明细');
    det.columns = [
      { header: '工号', key: 'empNo', width: 10 },
      { header: '姓名', key: 'name', width: 10 },
      { header: '岗位', key: 'position', width: 18 },
      { header: '方案', key: 'scheme', width: 28 },
      { header: '来源期间', key: 'sourcePeriod', width: 10 },
      { header: '类型', key: 'kind', width: 14 },
      { header: '金额', key: 'amount', width: 12, style: { numFmt: '#,##0.00' } },
    ];
    for (const l of lines) det.addRow({ ...l, kind: KIND[l.kind] });
    for (const ws of [sum, det]) ws.getRow(1).font = { bold: true };
    await this.audit.record({ action: 'incentive.payout_exported', actorId: user.id, actorName: user.username, objectType: 'incentive_payout', objectId: String(id) });
    return { fileName: `提成发放_${p.period}_批次${id}.xlsx`, buffer: Buffer.from(await wb.xlsx.writeBuffer()) };
  }
}
