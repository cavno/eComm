import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../../platform/audit/audit.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser } from '../../platform/identity/permissions';
import { round2 } from '../../platform/ingest/normalize';
import { MdmService } from '../../platform/mdm/mdm.service';
import { MetricsRegistry } from '../../platform/metrics/metrics.registry';
import { MetricsService } from '../../platform/metrics/metrics.service';
import { OrgService } from '../../platform/org/org.service';
import { AttributionService } from '../attribution/attribution.service';
import { monthDays } from '../attribution/engine';
import { PlanningService, PublishTargetRow } from './planning.service';

const PERIOD_RE = /^\d{4}-\d{2}$/;
type Measure = 'sales' | 'gross' | 'adSpend';
const MEASURES: Measure[] = ['sales', 'gross', 'adSpend'];
type Amounts = Record<Measure, number> & { units: number };
const zero = (): Amounts => ({ sales: 0, gross: 0, adSpend: 0, units: 0 });
const addTo = (a: Amounts, b: Partial<Amounts>, k = 1) => {
  a.sales += (b.sales ?? 0) * k;
  a.gross += (b.gross ?? 0) * k;
  a.adSpend += (b.adSpend ?? 0) * k;
  a.units += (b.units ?? 0) * k;
  return a;
};
const round4 = (x: number) => Math.round(x * 10000) / 10000;
const r2 = (a: Amounts): Amounts => ({ sales: round2(a.sales), gross: round2(a.gross), adSpend: round2(a.adSpend), units: Math.round(a.units) });

export type AllocMethod = 'current' | 'history' | 'equal';
export const ALLOC_METHODS: Record<AllocMethod, string> = {
  current: '按当前版本结构（各父 ASIN 在该月的占比）',
  history: '按历史占比（最近 N 个月实际，负值按 0）',
  equal: '均摊',
};

interface TargetRow extends Amounts {
  period: string;
  parentAsin: string;
  parentName: string;
  owner: string;
  country: string;
  role: string;
}

/** 按权重把金额精确拆到 2 位小数（最大余数法），合计与输入完全一致。 */
export function splitExact(total: number, weights: number[]): number[] {
  const w = weights.map((x) => (x > 0 ? x : 0));
  const sum = w.reduce((s, x) => s + x, 0);
  const base = sum > 0 ? w : w.map(() => 1);
  const bs = base.reduce((s, x) => s + x, 0);
  const cents = Math.round(total * 100);
  const raw = base.map((x) => (cents * x) / bs);
  const fl = raw.map((x) => Math.floor(x));
  let rest = cents - fl.reduce((s, x) => s + x, 0);
  const order = raw.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; rest > 0 && k < order.length; k++, rest--) fl[order[k][1]]++;
  return fl.map((c) => c / 100);
}

/**
 * 目标分解：公司 → 事业部 → 负责人 → 父 ASIN × 月。负责人的目标按业绩归属规则逐日计算
 * （与达成率分母同一口径，交接按日拆分）；事业部目标可自上而下重新分解为新版本；负责人确认或提出异议。
 */
@Injectable()
export class BreakdownService {
  constructor(
    private readonly db: DbService,
    private readonly planning: PlanningService,
    private readonly attribution: AttributionService,
    private readonly metrics: MetricsService,
    private readonly registry: MetricsRegistry,
    private readonly mdm: MdmService,
    private readonly org: OrgService,
    private readonly audit: AuditService,
  ) {}

  /** 当前生效的目标版本：指标中心 SALES_ACH 指定的版本，未指定时取最近的版本。 */
  async currentVersion(): Promise<string | null> {
    const cal = await this.metrics.factCaliber();
    return cal.targetVersion ?? (await this.planning.versions())[0] ?? null;
  }

  private async rows(version: string): Promise<TargetRow[]> {
    return this.db.query<TargetRow>(
      `SELECT t.period, coalesce(nullif(t.parent_asin, ''), p.asin, '') AS "parentAsin", t.parent_name AS "parentName", t.owner_name AS owner, t.country, t.role,
              t.units::float8 AS units, t.sales::float8 AS sales, t.gross::float8 AS gross, t.ad_spend::float8 AS "adSpend"
         FROM l3_planning.targets t LEFT JOIN platform_mdm.parent_asins p ON t.parent_asin = '' AND p.name = t.parent_name
        WHERE t.active AND t.scope = $1 ORDER BY t.period, t.id`,
      [version],
    );
  }

  /** 每月 × 父 ASIN 的负责人份额（运营角色：毛利份额；销售额考核份额），来自当月生效的归属规则。 */
  private async shares(rows: TargetRow[]) {
    const out = new Map<string, { gross: Map<string, number>; sales: Map<string, number>; handover: Set<string> }>(); // `${period}|${asin}`
    const warnings: string[] = [];
    for (const period of [...new Set(rows.map((r) => r.period))].sort()) {
      let engine;
      try {
        engine = (await this.attribution.engineFor(period)).engine;
      } catch (e) {
        warnings.push(`${period}：${(e as Error).message}，该月目标无法落到人`);
        continue;
      }
      for (const asin of new Set(rows.filter((r) => r.period === period && r.parentAsin).map((r) => r.parentAsin))) {
        const { gross, sales } = engine.targetShares(asin, period);
        const g = new Map<string, number>();
        for (const [emp, roles] of gross) {
          let v = 0;
          for (const [role, s] of roles) if (engine.opsRoles.has(role)) v += s;
          if (v > 0) g.set(emp, v);
        }
        // 月内交接：某人的日份额在当月内有变化（与达成率分母一致，按日拆分）
        const handover = new Set<string>();
        const daily = monthDays(period).map((d) => engine.salesShareOn(asin, d));
        const emps = new Set(daily.flatMap((m) => [...m.keys()]));
        for (const e of emps) {
          const v = daily.map((m) => m.get(e) ?? 0);
          if (Math.max(...v) - Math.min(...v) > 1e-9) handover.add(e);
        }
        out.set(`${period}|${asin}`, { gross: g, sales, handover });
      }
    }
    return { shares: out, warnings };
  }

  /** 某版本中有目标落到其名下的员工（运营角色或销售额考核份额 > 0）。 */
  async peopleOf(version: string): Promise<Set<string>> {
    const { shares } = await this.shares(await this.rows(version));
    const s = new Set<string>();
    for (const v of shares.values()) for (const m of [v.gross, v.sales]) for (const [emp, x] of m) if (x > 0) s.add(emp);
    return s;
  }

  async breakdown(user: AuthUser, q: { version?: string; from?: string; to?: string }) {
    const versions = await this.planning.versions();
    const current = await this.currentVersion();
    const version = q.version || current;
    if (!version) return { version: null, versions, current, months: [], units: [], unmatched: [], warnings: ['尚未导入年度目标'] };
    if (!versions.includes(version)) throw new NotFoundException(`目标版本不存在：${version}`);
    for (const m of [q.from, q.to]) if (m && !PERIOD_RE.test(m)) throw new BadRequestException('月份格式应为 YYYY-MM');
    const all = await this.rows(version);
    const months = [...new Set(all.map((r) => r.period))].sort();
    const from = q.from || months[0];
    const to = q.to || months[months.length - 1];
    const rows = all.filter((r) => r.period >= from && r.period <= to);
    const { shares, warnings } = await this.shares(rows);

    const scope = await this.mdm.scopeFor(user, 'platform.metrics.view_all');
    const me = (await this.org.contextForUser(user.id))?.employeeId ?? null;
    const parents = new Map((await this.mdm.parentList()).map((p) => [p.asin, p]));
    const unitInfo = new Map(((await this.org.units()) as { code: string; name: string; parentCode: string | null }[]).map((u) => [u.code, u]));
    const confirms = new Map(
      (
        await this.db.query<{ employeeId: string; id: number; status: string; note: string | null; reply: string | null; updatedAt: Date }>(
          `SELECT employee_id AS "employeeId", id::int, status, note, reply, updated_at AS "updatedAt" FROM l3_planning.confirmations WHERE version = $1`,
          [version],
        )
      ).map((c) => [c.employeeId, c]),
    );

    // 事业部 → 负责人 → 父 ASIN
    type PersonAcc = { totals: Amounts; parents: Map<string, { totals: Amounts; months: { period: string; salesShare: number; grossShare: number; handover: boolean; amounts: Amounts }[] }> };
    const units = new Map<string, { totals: Amounts; byMonth: Map<string, Amounts>; people: Map<string, PersonAcc>; parents: Map<string, Amounts>; assigned: Amounts }>();
    const unmatched: { period: string; parentName: string; owner: string; amounts: Amounts }[] = [];
    for (const r of rows) {
      const p = parents.get(r.parentAsin);
      if (!r.parentAsin || !p) {
        unmatched.push({ period: r.period, parentName: r.parentName, owner: r.owner, amounts: r2(r) });
        continue;
      }
      const bu = p.buUnit ?? '未分配';
      const u = units.get(bu) ?? { totals: zero(), byMonth: new Map(), people: new Map(), parents: new Map(), assigned: zero() };
      units.set(bu, u);
      addTo(u.totals, r);
      u.byMonth.set(r.period, addTo(u.byMonth.get(r.period) ?? zero(), r));
      u.parents.set(r.parentAsin, addTo(u.parents.get(r.parentAsin) ?? zero(), r));
      const sh = shares.get(`${r.period}|${r.parentAsin}`);
      const emps = new Set([...(sh?.gross.keys() ?? []), ...(sh?.sales.keys() ?? [])]);
      for (const emp of emps) {
        const gs = sh!.gross.get(emp) ?? 0;
        const ss = sh!.sales.get(emp) ?? 0;
        const a: Amounts = { sales: r.sales * ss, gross: r.gross * gs, adSpend: r.adSpend * ss, units: r.units * ss };
        const pa = u.people.get(emp) ?? { totals: zero(), parents: new Map() };
        addTo(pa.totals, a);
        const pp = pa.parents.get(r.parentAsin) ?? { totals: zero(), months: [] };
        addTo(pp.totals, a);
        pp.months.push({ period: r.period, salesShare: round4(ss), grossShare: round4(gs), handover: sh!.handover.has(emp), amounts: r2(a) });
        pa.parents.set(r.parentAsin, pp);
        u.people.set(emp, pa);
        addTo(u.assigned, a);
      }
    }

    const ids = [...new Set([...units.values()].flatMap((u) => [...u.people.keys()]))];
    const names = await this.org.employeeNames(ids);
    const visibleUnit = (bu: string) => scope.all || scope.units.includes(bu);
    const unitRows = [...units.entries()]
      .filter(([bu, u]) => visibleUnit(bu) || (me != null && u.people.has(me)))
      .map(([bu, u]) => {
        const full = visibleUnit(bu);
        const people = [...u.people.entries()]
          .filter(([emp]) => full || emp === me)
          .map(([emp, pa]) => {
            const n = names.get(emp);
            const c = confirms.get(emp);
            return {
              empNo: n?.empNo ?? null,
              name: n?.name ?? emp,
              mine: emp === me,
              totals: r2(pa.totals),
              confirmation: c ? { id: c.id, status: c.status, note: c.note, reply: c.reply, updatedAt: c.updatedAt } : null,
              parents: [...pa.parents.entries()].map(([asin, pp]) => ({
                parentAsin: asin,
                name: parents.get(asin)?.name ?? asin,
                totals: r2(pp.totals),
                months: pp.months.sort((a, b) => a.period.localeCompare(b.period)),
                handover: pp.months.some((m) => m.handover),
                partial: pp.months.some((m) => m.salesShare < 0.9999),
              })),
            };
          })
          .sort((a, b) => String(a.empNo).localeCompare(String(b.empNo)));
        // 毛利目标在运营角色之间按份额拆分，余下部分属于支持岗位（广告 / 计划等）的归属份额；销售额为考核份额，协作运营可重叠计入，不做差额
        const grossToSupport = round2(u.totals.gross - u.assigned.gross);
        return {
          unitCode: bu,
          name: unitInfo.get(bu)?.name ?? bu,
          full,
          totals: full ? r2(u.totals) : null,
          byMonth: full ? [...u.byMonth.entries()].sort().map(([period, a]) => ({ period, ...r2(a) })) : [],
          grossToSupport: full ? grossToSupport : null,
          parents: full ? [...u.parents.entries()].map(([asin, a]) => ({ parentAsin: asin, name: parents.get(asin)?.name ?? asin, ...r2(a) })) : [],
          people,
        };
      })
      .sort((a, b) => a.unitCode.localeCompare(b.unitCode));
    const company = scope.all ? r2([...units.values()].reduce((s, u) => addTo(s, u.totals), zero())) : null;
    const companyUnit = unitRows.length ? unitInfo.get(unitRows[0].unitCode)?.parentCode : null;
    return {
      version,
      versions,
      current,
      isCurrent: version === current,
      months,
      from,
      to,
      company: company ? { unitCode: companyUnit ?? null, name: companyUnit ? (unitInfo.get(companyUnit)?.name ?? companyUnit) : '合计', totals: company } : null,
      units: unitRows,
      unmatched: scope.all ? unmatched : [],
      methods: ALLOC_METHODS,
      notes: [
        '负责人目标 = 父 ASIN 月目标 × 当月按日平均的归属份额（与达成率分母同一口径），月内交接按日拆分',
        '毛利目标按运营角色的毛利份额拆分；销售额 / 广告费 / 销量按销售额考核份额（协作运营可重叠计入，合计可能超过事业部目标）',
      ],
      warnings,
    };
  }

  // ───────── 自上而下分解 ─────────
  private async assertUnit(user: AuthUser, buUnit: string) {
    const scope = await this.mdm.scopeFor(user, 'platform.metrics.view_all');
    if (!scope.all && !scope.units.includes(buUnit)) throw new ForbiddenException('只能分解本人所辖事业部的目标');
  }

  /** 预览：把事业部各月目标按方法分解到父 ASIN。 */
  async allocate(
    user: AuthUser,
    body: { baseVersion: string; buUnit: string; method: AllocMethod; historyMonths?: number; months: ({ period: string } & Partial<Record<Measure, number>>)[] },
  ) {
    if (!body?.baseVersion || !body.buUnit) throw new BadRequestException('请指定基准版本与事业部');
    if (!(body.method in ALLOC_METHODS)) throw new BadRequestException(`分解方法应为 ${Object.keys(ALLOC_METHODS).join(' / ')}`);
    if (!Array.isArray(body.months) || !body.months.length) throw new BadRequestException('请填写至少一个月的事业部目标');
    for (const m of body.months) {
      if (!PERIOD_RE.test(m.period ?? '')) throw new BadRequestException('月份格式应为 YYYY-MM');
      for (const k of MEASURES) if (m[k] != null && !Number.isFinite(Number(m[k]))) throw new BadRequestException(`${m.period} ${k} 不是数值`);
    }
    await this.assertUnit(user, body.buUnit);
    if (!(await this.planning.versions()).includes(body.baseVersion)) throw new NotFoundException(`目标版本不存在：${body.baseVersion}`);
    const base = await this.rows(body.baseVersion);
    const buParents = (await this.mdm.parentList()).filter((p) => p.buUnit === body.buUnit);
    if (!buParents.length) throw new BadRequestException(`${body.buUnit} 下没有父 ASIN`);

    // 历史占比：最近 N 个有数据的月份（结算口径实际）
    let history: Map<string, Record<Measure, number>> | null = null;
    let historyWindow: string[] = [];
    if (body.method === 'history') {
      const n = Math.max(1, Math.min(12, Number(body.historyMonths ?? 3)));
      const facts = this.registry.facts;
      if (!facts) throw new BadRequestException('指标数据源未就绪');
      historyWindow = (await facts.periods()).slice(0, n).sort();
      if (!historyWindow.length) throw new BadRequestException('没有可用的历史销售数据');
      const cal = await this.metrics.factCaliber();
      history = new Map();
      for (const f of await facts.parentMonth(historyWindow, [cal.sales, cal.gross, cal.ad])) {
        const h = history.get(f.parentAsin) ?? { sales: 0, gross: 0, adSpend: 0 };
        h.sales += f.values[cal.sales];
        h.gross += f.values[cal.gross];
        h.adSpend += Math.abs(f.values[cal.ad]);
        history.set(f.parentAsin, h);
      }
    }

    const out: { period: string; parentAsin: string; name: string; base: Amounts; next: Amounts }[] = [];
    const notes: string[] = [];
    for (const m of body.months) {
      const baseOf = (asin: string) => base.filter((r) => r.period === m.period && r.parentAsin === asin).reduce((s, r) => addTo(s, r), zero());
      const bases = buParents.map((p) => baseOf(p.asin));
      const next = buParents.map(() => zero());
      for (const k of MEASURES) {
        const total = m[k] == null ? bases.reduce((s, b) => s + b[k], 0) : Number(m[k]);
        let w: number[];
        if (body.method === 'equal') w = buParents.map(() => 1);
        else if (body.method === 'history') w = buParents.map((p) => history!.get(p.asin)?.[k] ?? 0);
        else w = bases.map((b) => b[k]);
        if (!w.some((x) => x > 0)) {
          if (total) notes.push(`${m.period} ${k === 'sales' ? '销售额' : k === 'gross' ? '毛利' : '广告费'}没有可用权重，已均摊`);
          w = buParents.map(() => 1);
        }
        splitExact(total, w).forEach((v, i) => (next[i][k] = v));
      }
      buParents.forEach((p, i) => {
        // 销量随销售额同比例调整
        next[i].units = bases[i].sales ? Math.round((bases[i].units * next[i].sales) / bases[i].sales) : 0;
        out.push({ period: m.period, parentAsin: p.asin, name: p.name, base: r2(bases[i]), next: next[i] });
      });
    }
    const sum = (k: Measure, which: 'base' | 'next') => round2(out.reduce((s, r) => s + r[which][k], 0));
    return {
      baseVersion: body.baseVersion,
      buUnit: body.buUnit,
      method: body.method,
      methodName: ALLOC_METHODS[body.method],
      historyWindow,
      rows: out,
      totals: Object.fromEntries(MEASURES.map((k) => [k, { base: sum(k, 'base'), next: sum(k, 'next') }])),
      notes: [...new Set(notes)],
    };
  }

  /** 发布分解结果为新目标版本：基准版本的其余行原样保留，所选事业部 × 月份替换为分解结果。 */
  async publish(user: AuthUser, body: Parameters<BreakdownService['allocate']>[1] & { name: string; note?: string }) {
    if (!body?.name?.trim()) throw new BadRequestException('请填写新版本名称');
    const plan = await this.allocate(user, body);
    const base = await this.rows(body.baseVersion);
    const periods = new Set(body.months.map((m) => m.period));
    const buAsins = new Set(plan.rows.map((r) => r.parentAsin));
    // 基准行按 父 ASIN（或父体名称）× 月 合并，避免同一父 ASIN 多国家行冲突
    const keep = new Map<string, PublishTargetRow>();
    for (const r of base) {
      if (periods.has(r.period) && buAsins.has(r.parentAsin)) continue;
      const k = `${r.period}|${r.parentAsin || r.parentName}`;
      const x = keep.get(k) ?? { period: r.period, parentAsin: r.parentAsin, parentName: r.parentName, owner: r.owner, country: r.country, units: 0, sales: 0, gross: 0, adSpend: 0, role: r.role, source: 'breakdown' };
      x.units = (x.units ?? 0) + r.units;
      x.sales = round2(x.sales + r.sales);
      x.gross = round2(x.gross + r.gross);
      x.adSpend = round2(x.adSpend + r.adSpend);
      keep.set(k, x);
    }
    const owners = new Map(base.map((r) => [r.parentAsin, r]));
    const rows: PublishTargetRow[] = [
      ...keep.values(),
      ...plan.rows.map((r) => ({
        period: r.period,
        parentAsin: r.parentAsin,
        parentName: r.name,
        owner: owners.get(r.parentAsin)?.owner ?? '',
        country: owners.get(r.parentAsin)?.country ?? '',
        units: r.next.units,
        sales: r.next.sales,
        gross: r.next.gross,
        adSpend: r.next.adSpend,
        role: owners.get(r.parentAsin)?.role ?? '',
        source: 'breakdown',
      })),
    ];
    const out = await this.planning.publishVersion(body.name.trim(), rows);
    await this.audit.record({
      action: 'planning.breakdown_published',
      actorId: user.id,
      actorName: user.username,
      objectType: 'target_version',
      objectId: body.name.trim(),
      detail: { baseVersion: body.baseVersion, buUnit: body.buUnit, method: body.method, months: [...periods], totals: plan.totals, note: body.note ?? null },
    });
    return { ...out, baseVersion: body.baseVersion, totals: plan.totals };
  }

  // ───────── 负责人确认 / 异议 ─────────
  async confirm(user: AuthUser, body: { version: string; action: 'confirm' | 'dispute'; note?: string }) {
    const ctx = await this.org.contextForUser(user.id);
    if (!ctx) throw new ForbiddenException('当前账号没有员工档案');
    if (!body?.version) throw new BadRequestException('请指定目标版本');
    if (body.action !== 'confirm' && body.action !== 'dispute') throw new BadRequestException('action 应为 confirm 或 dispute');
    if (body.action === 'dispute' && !body.note?.trim()) throw new BadRequestException('提出异议需写明原因与建议目标');
    if (!(await this.peopleOf(body.version)).has(ctx.employeeId)) throw new BadRequestException(`${body.version} 中没有落到您名下的目标`);
    const status = body.action === 'confirm' ? 'confirmed' : 'disputed';
    const [prev] = await this.db.query<{ status: string }>(`SELECT status FROM l3_planning.confirmations WHERE version = $1 AND employee_id = $2`, [body.version, ctx.employeeId]);
    if (prev?.status === 'confirmed') throw new BadRequestException('已确认，不能重复操作');
    if (prev?.status === 'disputed') throw new BadRequestException('异议待答复');
    await this.db.query(
      `INSERT INTO l3_planning.confirmations(version, employee_id, emp_no, emp_name, status, note) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (version, employee_id) DO UPDATE SET status = EXCLUDED.status, note = coalesce(EXCLUDED.note, l3_planning.confirmations.note), updated_at = now()`,
      [body.version, ctx.employeeId, ctx.empNo, ctx.name, status, body.note?.trim() || null],
    );
    await this.audit.record({ action: `planning.target_${status}`, actorId: user.id, actorName: user.username, objectType: 'target_version', objectId: body.version, detail: { note: body.note ?? null } });
    return { version: body.version, status };
  }

  async reply(user: AuthUser, id: number, body: { reply: string }) {
    if (!body?.reply?.trim()) throw new BadRequestException('请填写答复（是否调整及理由）');
    const [c] = await this.db.query<{ status: string; employeeId: string; version: string }>(
      `SELECT status, employee_id AS "employeeId", version FROM l3_planning.confirmations WHERE id = $1`,
      [id],
    );
    if (!c) throw new NotFoundException('异议不存在');
    if (c.status !== 'disputed') throw new BadRequestException('只能答复待处理的异议');
    const me = await this.org.contextForUser(user.id);
    if (me?.employeeId === c.employeeId) throw new ForbiddenException('不能答复自己的异议');
    await this.db.query(`UPDATE l3_planning.confirmations SET status = 'answered', reply = $2, replied_by = $3, replied_at = now(), updated_at = now() WHERE id = $1`, [id, body.reply.trim(), user.id]);
    await this.audit.record({ action: 'planning.target_dispute_answered', actorId: user.id, actorName: user.username, objectType: 'target_version', objectId: c.version, detail: { id, reply: body.reply } });
    return { id, status: 'answered' };
  }
}
