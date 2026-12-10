/**
 * 业绩归属计算核心（v1.0 §17.2、配置基线 V1.1 DEMO-ATTR-01，PRD v2.0 §3.4 L3 attribution）。
 *
 * 纯函数实现，与金标准 calc_demo.py 的 shares_on / sales_share_on / target_shares 逐条对应：
 *   · 生命周期按“上架月序”划分阶段，阶段决定各归属角色的毛利份额模板；
 *   · 无开发人归属时，开发人份额并入指定角色（默认主运营）；
 *   · 设有副运营时，主运营份额按主 : 副拆分；
 *   · 销售额考核份额单独配置（副运营只考核不计提）；
 *   · 交接按日拆分：明细行按起始日取当日归属，目标按当月每日份额平均分摊。
 * 所有比例、阶段、角色均来自规则参数，无硬编码业务常量。
 */
export interface AttributionParams {
  stage_by_month: [number, number, string][];
  template: Record<string, Record<string, number>>;
  main_vice_split: [number, number];
  no_developer_goes_to: string;
  sales_share_for_appraisal: Record<string, number>;
  handover_policy?: string;
  /** 角色字典编码（默认取 platform_mdm.ownership_roles 的标准编码） */
  roles?: { main?: string; vice?: string; developer?: string };
  /** 运营角色：决定“负责范围”与毛利达成率的分子分母；默认 = 销售额考核份额中的角色 */
  ops_roles?: string[];
}

export interface OwnershipSpan {
  parentAsin: string;
  role: string;
  employeeId: string;
  ratio: number;
  validFrom: string;
  validTo: string | null;
}

export interface AttrRow {
  parentAsin: string;
  period: string;
  dateFrom: string;
  sales: number;
  gross: number;
}

export interface AttrTarget {
  parentAsin: string | null;
  period: string;
  sales: number;
  gross: number;
}

export interface PersonMonth {
  employeeId: string;
  period: string;
  /** 归属毛利（按角色） */
  attrGross: Record<string, number>;
  /** 运营角色归属毛利合计（毛利达成率分子） */
  opsGross: number;
  /** 运营角色归属目标毛利（毛利达成率分母） */
  opsGrossTarget: number;
  /** 考核销售额与销售目标（按销售额考核份额） */
  salesActual: number;
  salesTarget: number;
  /** 负责范围：当月担任运营角色的父 ASIN */
  scope: string[];
}

const pad2 = (n: number) => String(n).padStart(2, '0');

export function monthDays(ym: string): string[] {
  const [y, m] = ym.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${ym}-${pad2(i + 1)}`);
}

export function monthsSince(launchYm: string, ym: string): number {
  const [ly, lm] = launchYm.split('-').map(Number);
  const [y, m] = ym.split('-').map(Number);
  return (y - ly) * 12 + (m - lm) + 1;
}

export class AttributionEngine {
  readonly main: string;
  readonly vice: string;
  readonly developer: string;
  readonly opsRoles: Set<string>;
  private readonly byParent = new Map<string, OwnershipSpan[]>();

  constructor(
    readonly params: AttributionParams,
    private readonly launchMonth: Map<string, string>,
    ownerships: OwnershipSpan[],
  ) {
    this.main = params.roles?.main ?? '主运营';
    this.vice = params.roles?.vice ?? '副运营';
    this.developer = params.roles?.developer ?? '开发人';
    this.opsRoles = new Set(params.ops_roles ?? Object.keys(params.sales_share_for_appraisal));
    for (const o of ownerships) {
      const list = this.byParent.get(o.parentAsin) ?? [];
      list.push(o);
      this.byParent.set(o.parentAsin, list);
    }
  }

  /** 生命周期阶段；超出所有区间时取最后一个阶段。 */
  stageOf(parentAsin: string, ym: string): { stage: string; month: number } {
    const launch = this.launchMonth.get(parentAsin);
    const brackets = this.params.stage_by_month;
    if (!launch) return { stage: brackets[brackets.length - 1][2], month: 0 };
    const n = monthsSince(launch, ym);
    for (const [lo, hi, s] of brackets) if (lo <= n && n <= hi) return { stage: s, month: n };
    return { stage: brackets[brackets.length - 1][2], month: n };
  }

  ownersOn(parentAsin: string, day: string): Map<string, { employeeId: string; ratio: number }[]> {
    const res = new Map<string, { employeeId: string; ratio: number }[]>();
    for (const o of this.byParent.get(parentAsin) ?? []) {
      if (o.validFrom <= day && (o.validTo == null || day <= o.validTo)) {
        const list = res.get(o.role) ?? [];
        list.push({ employeeId: o.employeeId, ratio: o.ratio });
        res.set(o.role, list);
      }
    }
    return res;
  }

  /** 当日毛利份额：{员工: {角色: 份额}}。 */
  sharesOn(parentAsin: string, day: string): Map<string, Map<string, number>> {
    const { stage } = this.stageOf(parentAsin, day.slice(0, 7));
    const tpl: Record<string, number> = { ...(this.params.template[stage] ?? {}) };
    const own = this.ownersOn(parentAsin, day);
    if (!own.has(this.developer) && (tpl[this.developer] ?? 0) > 0) {
      const to = this.params.no_developer_goes_to;
      tpl[to] = (tpl[to] ?? 0) + tpl[this.developer];
      tpl[this.developer] = 0;
    }
    if (own.has(this.vice)) {
      const total = tpl[this.main] ?? 0;
      tpl[this.main] = total * this.params.main_vice_split[0];
      tpl[this.vice] = total * this.params.main_vice_split[1];
    }
    const out = new Map<string, Map<string, number>>();
    for (const [role, share] of Object.entries(tpl)) {
      if (share <= 0 || !own.has(role)) continue;
      for (const { employeeId, ratio } of own.get(role)!) {
        const m = out.get(employeeId) ?? new Map<string, number>();
        m.set(role, (m.get(role) ?? 0) + share * ratio);
        out.set(employeeId, m);
      }
    }
    return out;
  }

  /** 当日销售额考核份额：{员工: 份额}。 */
  salesShareOn(parentAsin: string, day: string): Map<string, number> {
    const own = this.ownersOn(parentAsin, day);
    const out = new Map<string, number>();
    for (const [role, s] of Object.entries(this.params.sales_share_for_appraisal)) {
      for (const { employeeId, ratio } of own.get(role) ?? []) out.set(employeeId, (out.get(employeeId) ?? 0) + s * ratio);
    }
    return out;
  }

  /** 目标按日分摊：当月每日份额的平均值。 */
  targetShares(parentAsin: string, ym: string) {
    const days = monthDays(ym);
    const gross = new Map<string, Map<string, number>>();
    const sales = new Map<string, number>();
    for (const d of days) {
      for (const [emp, roles] of this.sharesOn(parentAsin, d)) {
        const m = gross.get(emp) ?? new Map<string, number>();
        for (const [role, s] of roles) m.set(role, (m.get(role) ?? 0) + s / days.length);
        gross.set(emp, m);
      }
      for (const [emp, s] of this.salesShareOn(parentAsin, d)) sales.set(emp, (sales.get(emp) ?? 0) + s / days.length);
    }
    return { gross, sales };
  }

  /** 运营角色在父 ASIN 上的当月扣减分摊比例：按日在运营角色之间按份额分摊后取月平均（calc_demo.ops_fraction）。 */
  opsFraction(parentAsin: string, ym: string): Map<string, number> {
    const days = monthDays(ym);
    const acc = new Map<string, number>();
    for (const d of days) {
      const sh = this.sharesOn(parentAsin, d);
      let tot = 0;
      const per = new Map<string, number>();
      for (const [emp, roles] of sh) {
        let v = 0;
        for (const [role, x] of roles) if (this.opsRoles.has(role)) v += x;
        per.set(emp, v);
        tot += v;
      }
      for (const [emp, v] of per) if (v > 0 && tot > 0) acc.set(emp, (acc.get(emp) ?? 0) + v / tot / days.length);
    }
    return acc;
  }

  /** 个人 × 月业绩事实。rows / targets 只需包含要计算的月份。 */
  personMonths(rows: AttrRow[], targets: AttrTarget[]): PersonMonth[] {
    const people = new Map<string, PersonMonth & { scopeSet: Set<string> }>();
    const P = (employeeId: string, period: string) => {
      const k = `${employeeId}|${period}`;
      let p = people.get(k);
      if (!p) {
        p = { employeeId, period, attrGross: {}, opsGross: 0, opsGrossTarget: 0, salesActual: 0, salesTarget: 0, scope: [], scopeSet: new Set() };
        people.set(k, p);
      }
      return p;
    };
    for (const r of rows) {
      for (const [emp, roles] of this.sharesOn(r.parentAsin, r.dateFrom)) {
        const p = P(emp, r.period);
        for (const [role, s] of roles) {
          const g = r.gross * s;
          p.attrGross[role] = (p.attrGross[role] ?? 0) + g;
          if (this.opsRoles.has(role)) {
            p.opsGross += g;
            p.scopeSet.add(r.parentAsin);
          }
        }
      }
      for (const [emp, s] of this.salesShareOn(r.parentAsin, r.dateFrom)) P(emp, r.period).salesActual += r.sales * s;
    }
    for (const t of targets) {
      if (!t.parentAsin) continue;
      const { gross, sales } = this.targetShares(t.parentAsin, t.period);
      for (const [emp, roles] of gross) {
        for (const [role, s] of roles) if (this.opsRoles.has(role)) P(emp, t.period).opsGrossTarget += t.gross * s;
      }
      for (const [emp, s] of sales) P(emp, t.period).salesTarget += t.sales * s;
    }
    return [...people.values()].map(({ scopeSet, ...p }) => ({ ...p, scope: [...scopeSet].sort() }));
  }
}
