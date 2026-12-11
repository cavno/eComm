import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { AuthUser } from '../identity/permissions';
import { round2 } from '../ingest/normalize';
import { MdmService } from '../mdm/mdm.service';
import { OrgService } from '../org/org.service';
import { Caliber, CALIBERS, DEFAULT_CALIBER, caliberLabel } from './caliber';
import { MetricsRegistry, ParentMonthFacts, ParentMonthTarget, PersonMonthFacts } from './metrics.registry';

export interface MetricDef {
  code: string;
  name: string;
  category: string;
  kind: string;
  unit: 'amount' | 'ratio' | 'multiple';
  direction: 'up' | 'down' | 'band';
  formula: string;
  params: Record<string, unknown>;
  guards: string[];
  grains: string[];
  ownerPosition: string | null;
  version: number;
  description: string | null;
}

/** 一个对象（父 ASIN / 组织 / 人）在一个月的可加总量。比率一律由合计值计算（先聚合后相除）。 */
interface Sums {
  sales: number;
  gross: number;
  payback: number;
  invest: number;
  ad: number;
  refund: number;
}
const zero = (): Sums => ({ sales: 0, gross: 0, payback: 0, invest: 0, ad: 0, refund: 0 });
const add = (a: Sums, b: Sums): Sums => ({
  sales: a.sales + b.sales,
  gross: a.gross + b.gross,
  payback: a.payback + b.payback,
  invest: a.invest + b.invest,
  ad: a.ad + b.ad,
  refund: a.refund + b.refund,
});
const div = (a: number, b: number): number | null => (b ? a / b : null);

const PERIOD_RE = /^\d{4}-\d{2}$/;

export function windowMonths(period: string, n: number): string[] {
  const [y, m] = period.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}

@Injectable()
export class MetricsService {
  constructor(
    private readonly db: DbService,
    private readonly registry: MetricsRegistry,
    private readonly mdm: MdmService,
    private readonly org: OrgService,
  ) {}

  async defs(): Promise<MetricDef[]> {
    return this.db.query<MetricDef>(
      `SELECT code, name, category, kind, unit, direction, formula, params, guards, grains, owner_position AS "ownerPosition", version, description
         FROM platform_metrics.metric_defs ORDER BY sort, code`,
    );
  }

  /** 求和类指标引用的事实列（如 GROSS → “毛利”），供其他模块保持口径一致。 */
  async measureColumn(code: string): Promise<string> {
    const [d] = await this.db.query<{ column: string | null }>(`SELECT params->>'column' AS column FROM platform_metrics.metric_defs WHERE code = $1`, [code]);
    if (!d?.column) throw new ServiceUnavailableException(`指标 ${code} 未注册或不是求和类指标`);
    return d.column;
  }

  /** 有销售数据的月份（供页面选择）。 */
  async periods(caliber: Caliber = DEFAULT_CALIBER): Promise<string[]> {
    return this.registry.facts ? this.registry.facts.periods(caliber) : [];
  }

  /** 各口径有数据的月份（口径切换开关用）。 */
  async caliberPeriods() {
    const out: { code: Caliber; name: string; periods: string[] }[] = [];
    for (const code of Object.keys(CALIBERS) as Caliber[]) out.push({ code, name: CALIBERS[code], periods: await this.periods(code) });
    return out;
  }

  /** 指标口径（列映射、滚动窗口），供提成等模块与指标中心保持同一口径。 */
  async factCaliber() {
    return this.caliber(await this.defs());
  }

  private caliber(defs: MetricDef[]) {
    const d = new Map(defs.map((x) => [x.code, x.params]));
    const p = (code: string) => {
      const v = d.get(code);
      if (!v) throw new ServiceUnavailableException(`指标 ${code} 未注册`);
      return v as Record<string, never>;
    };
    const cal = {
      sales: p('SALES').column as string,
      gross: p('GROSS').column as string,
      paybackGross: p('PAYBACK').gross_column as string,
      addBack: p('PAYBACK').add_back_columns as string[],
      investCols: p('INVEST').cost_columns as string[],
      ad: p('TACOS').column as string,
      refund: p('REFUND_RATE').column as string,
      roiWindow: Number(p('ROI_R3').window_months),
      prWindow: Number(p('PAYBACK_RATE_R3').window_months),
      targetVersion: (p('SALES_ACH').target_version as string | null) ?? null,
    };
    const measures = [cal.sales, cal.gross, cal.paybackGross, ...cal.addBack, ...cal.investCols, cal.ad, cal.refund];
    return { ...cal, measures };
  }

  /**
   * 经营指标看板：父 ASIN、组织（事业部 / 运营部）、运营人员三个粒度，
   * 含当月口径与滚动口径、目标达成。按用户数据范围过滤。
   * caliber：结算口径（默认）/ 发货口径，同一张看板即时切换（PRD v1.0 §17.3.2）。
   */
  async board(user: AuthUser, period: string, version?: string, caliber: Caliber = DEFAULT_CALIBER) {
    if (!PERIOD_RE.test(period)) throw new BadRequestException('period 格式应为 YYYY-MM');
    const { facts, targets, attribution } = this.registry;
    if (!facts || !targets || !attribution) throw new ServiceUnavailableException('指标数据源未就绪');
    const defs = await this.defs();
    const cal = this.caliber(defs);
    const months = windowMonths(period, Math.max(cal.roiWindow, cal.prWindow, 1));
    const warnings: string[] = [];

    // ① 父 ASIN × 月合计
    const toSums = (f: ParentMonthFacts): Sums => {
      const v = f.values;
      return {
        sales: v[cal.sales],
        gross: v[cal.gross],
        payback: v[cal.paybackGross] - cal.addBack.reduce((s, c) => s + v[c], 0),
        invest: -cal.investCols.reduce((s, c) => s + v[c], 0),
        ad: v[cal.ad],
        refund: v[cal.refund],
      };
    };
    const pm = new Map<string, Sums>(); // `${asin}|${period}`
    const monthsWithData = new Set<string>();
    for (const f of await facts.parentMonth(months, cal.measures, caliber)) {
      pm.set(`${f.parentAsin}|${f.period}`, toSums(f));
      monthsWithData.add(f.period);
    }
    const sumOf = (asin: string, m: string) => pm.get(`${asin}|${m}`);
    const missing = months.filter((m) => !monthsWithData.has(m));
    if (!monthsWithData.has(period)) warnings.push(`${period} 没有${caliberLabel(caliber)}的销售明细${caliber === DEFAULT_CALIBER ? '' : '，请在导入中心导入发货口径销售明细'}`);
    else if (missing.length) warnings.push(`滚动窗口内 ${missing.join('、')} 无${caliberLabel(caliber)}销售数据，滚动口径按已有月份计算`);

    // ② 目标（指定版本，默认最近导入的版本）
    const versions = await targets.versions();
    const targetVersion = version ?? cal.targetVersion ?? versions[0] ?? null;
    const tg: ParentMonthTarget[] = targetVersion ? await targets.parentMonth(months, targetVersion) : [];
    const unmatched = tg.filter((t) => !t.parentAsin && t.period === period);
    if (unmatched.length) warnings.push(`${unmatched.length} 条目标无法匹配到父 ASIN，未参与达成率计算`);
    if (!targetVersion) warnings.push('尚未导入年度目标，达成率为空');
    const tgOf = new Map(tg.filter((t) => t.parentAsin).map((t) => [`${t.parentAsin}|${t.period}`, t]));

    // ③ 业绩归属（个人 × 月）
    const rows = await facts.rows(months, cal.sales, cal.gross, caliber);
    let ruleSet: string | null = null;
    let people: PersonMonthFacts[] = [];
    try {
      const out = await attribution.personMonths(rows, tg);
      ruleSet = out.ruleSet;
      people = out.people;
    } catch (e) {
      warnings.push((e as Error).message);
    }

    const ratioBlock = (s: Sums) => ({
      sales: round2(s.sales),
      gross: round2(s.gross),
      payback: round2(s.payback),
      invest: round2(s.invest),
      grossMargin: div(s.gross, s.sales),
      roi: div(s.payback, s.invest),
      paybackRate: div(s.payback - s.invest, s.sales),
      tacos: div(Math.abs(s.ad), s.sales),
      refundRate: div(Math.abs(s.refund), s.sales),
    });
    const rolling = (byMonth: (m: string) => Sums | undefined) => {
      const agg = (w: number) => {
        const ms = windowMonths(period, w);
        let s = zero();
        let n = 0;
        for (const m of ms) {
          const x = byMonth(m);
          if (x) {
            s = add(s, x);
            n++;
          }
        }
        return { s, n };
      };
      const r = agg(cal.roiWindow);
      const p = agg(cal.prWindow);
      return { roiR3: div(r.s.payback, r.s.invest), paybackRateR3: div(p.s.payback - p.s.invest, p.s.sales), windowMonthsWithData: r.n };
    };
    const achievement = (s: Sums, t: { sales: number; gross: number } | null) => ({
      salesTarget: t ? round2(t.sales) : null,
      grossTarget: t ? round2(t.gross) : null,
      salesAch: t ? div(s.sales, t.sales) : null,
      grossAch: t ? div(s.gross, t.gross) : null,
    });

    // 数据范围
    const scope = await this.mdm.scopeFor(user, 'platform.metrics.view_all');
    const visibleEmployees = scope.all ? null : await this.org.employeeIdsInUnits(scope.units);
    if (visibleEmployees && scope.employeeId) visibleEmployees.add(scope.employeeId);

    // ④ 父 ASIN
    const parents = await this.mdm.parentList();
    const parentInfo = new Map(parents.map((p) => [p.asin, p]));
    const myAsins = new Set(people.filter((p) => p.employeeId === scope.employeeId && p.period === period).flatMap((p) => p.scope));
    const parentRows = parents
      .filter((p) => sumOf(p.asin, period))
      .filter((p) => scope.all || (p.buUnit && scope.units.includes(p.buUnit)) || myAsins.has(p.asin))
      .map((p) => {
        const s = sumOf(p.asin, period)!;
        const t = tgOf.get(`${p.asin}|${period}`) ?? null;
        return { parentAsin: p.asin, name: p.name, category: p.category, buUnit: p.buUnit, ...ratioBlock(s), ...rolling((m) => sumOf(p.asin, m)), ...achievement(s, t) };
      });

    // ⑤ 组织：事业部 + 合计
    const unitNames = new Map(((await this.org.units()) as { code: string; name: string; parentCode: string | null }[]).map((u) => [u.code, u]));
    const unitSums = (filter: (asin: string) => boolean) => {
      const byMonth = new Map<string, Sums>();
      const tByMonth = new Map<string, { sales: number; gross: number }>();
      for (const m of months) {
        let s: Sums | undefined;
        let t: { sales: number; gross: number } | undefined;
        for (const p of parents) {
          if (!filter(p.asin)) continue;
          const x = sumOf(p.asin, m);
          if (x) s = add(s ?? zero(), x);
          const y = tgOf.get(`${p.asin}|${m}`);
          if (y) t = { sales: (t?.sales ?? 0) + y.sales, gross: (t?.gross ?? 0) + y.gross };
        }
        if (s) byMonth.set(m, s);
        if (t) tByMonth.set(m, t);
      }
      return { byMonth, tByMonth };
    };
    const bus = [...new Set(parents.map((p) => p.buUnit).filter((u): u is string => !!u))].sort();
    const unitRows = [];
    for (const bu of bus) {
      if (!scope.all && !scope.units.includes(bu)) continue;
      const { byMonth, tByMonth } = unitSums((a) => parentInfo.get(a)?.buUnit === bu);
      const s = byMonth.get(period);
      if (!s) continue;
      unitRows.push({ unitCode: bu, name: unitNames.get(bu)?.name ?? bu, ...ratioBlock(s), ...rolling((m) => byMonth.get(m)), ...achievement(s, tByMonth.get(period) ?? null) });
    }
    const parentUnit = bus.length ? unitNames.get(bus[0])?.parentCode : null;
    if (parentUnit && (scope.all || scope.units.includes(parentUnit))) {
      const { byMonth, tByMonth } = unitSums((a) => bus.includes(parentInfo.get(a)?.buUnit ?? ''));
      const s = byMonth.get(period);
      if (s) {
        unitRows.push({
          unitCode: parentUnit,
          name: unitNames.get(parentUnit)?.name ?? parentUnit,
          ...ratioBlock(s),
          ...rolling((m) => byMonth.get(m)),
          ...achievement(s, tByMonth.get(period) ?? null),
        });
      }
    }

    // ⑥ 运营人员：负责范围 = 当月担任运营角色的父 ASIN；滚动口径逐月取当月负责范围
    const names = await this.org.employeeNames([...new Set(people.map((p) => p.employeeId))]);
    const personScopeSums = (p: PersonMonthFacts | undefined, m: string): Sums | undefined => {
      if (!p || !p.scope.length) return undefined;
      let s: Sums | undefined;
      for (const a of p.scope) {
        const x = sumOf(a, m);
        if (x) s = add(s ?? zero(), x);
      }
      return s;
    };
    const pmIndex = new Map(people.map((p) => [`${p.employeeId}|${p.period}`, p]));
    const personRows = people
      .filter((p) => p.period === period && p.scope.length)
      .filter((p) => !visibleEmployees || visibleEmployees.has(p.employeeId))
      .map((p) => {
        const s = personScopeSums(p, period) ?? zero();
        const n = names.get(p.employeeId);
        return {
          empNo: n?.empNo ?? null,
          name: n?.name ?? p.employeeId,
          scope: p.scope,
          scopeNames: p.scope.map((a) => parentInfo.get(a)?.name ?? a),
          scopeSales: round2(s.sales),
          scopeGross: round2(s.gross),
          grossMargin: div(s.gross, s.sales),
          salesActual: round2(p.salesActual),
          salesTarget: round2(p.salesTarget),
          salesAch: div(p.salesActual, p.salesTarget),
          attrGross: Object.fromEntries(Object.entries(p.attrGross).map(([k, v]) => [k, round2(v)])),
          opsGross: round2(p.opsGross),
          opsGrossTarget: round2(p.opsGrossTarget),
          grossAch: div(p.opsGross, p.opsGrossTarget),
          paybackRate: div(s.payback - s.invest, s.sales),
          roi: div(s.payback, s.invest),
          ...rolling((m) => personScopeSums(pmIndex.get(`${p.employeeId}|${m}`), m)),
        };
      })
      .sort((a, b) => String(a.empNo).localeCompare(String(b.empNo)));

    return {
      period,
      caliber,
      caliberName: caliberLabel(caliber),
      window: months,
      targetVersion,
      targetVersions: versions,
      ruleSet,
      warnings,
      scope: scope.all ? 'all' : 'limited',
      parents: parentRows,
      units: unitRows,
      people: personRows,
    };
  }
}
