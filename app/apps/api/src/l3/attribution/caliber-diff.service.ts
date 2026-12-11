import { BadRequestException, Injectable } from '@nestjs/common';
import { AuthUser } from '../../platform/identity/permissions';
import { round2 } from '../../platform/ingest/normalize';
import { MdmService } from '../../platform/mdm/mdm.service';
import { Caliber, CALIBERS } from '../../platform/metrics/caliber';
import { MetricsService } from '../../platform/metrics/metrics.service';
import { OrgService } from '../../platform/org/org.service';
import { SalesService } from '../../l2/sales/sales.service';
import { AttributionService } from './attribution.service';

const PERIOD_RE = /^\d{4}-\d{2}$/;

/**
 * 差异原因（PRD v1.0 §17.3.4）。月度 42 列明细只能按列组分解；“在途未结算”与“延迟释放”的进一步拆分
 * 需要订单级的发货日期与释放日期（领星订单 / Settlement 明细），接入后在同一结构上细化。
 */
export const DIFF_REASONS = [
  { code: 'order_timing', name: '订单收支时间差（在途未结算 / 延迟释放）', columns: ['销售额', '买家运费', '促销折扣', '其它收入', '平台费', 'FBA发货费', '其他订单费用'] },
  { code: 'refund_timing', name: '退款时间差', columns: ['退款金额'] },
  {
    code: 'fee_period',
    name: '费用跨期',
    columns: ['FBA库存赔偿', '月仓储', '长期仓储', 'FBA销毁费', 'FBA移除费', '其他仓储费', '广告费', '推广费', '调整费', '平台其他费', '入库配置费', '站外测评'],
  },
  { code: 'cost_match', name: '成本匹配', columns: ['采购成本', '头程成本', 'FBA国际物流运费'] },
] as const;
const OTHER = { code: 'other', name: '其他' };

export const CALIBER_DIFF_DEFAULTS = { streak: 3, ratio: 0.015 };

type Bucket = Record<string, number>; // 组名 → 金额
interface Acc {
  roles: Set<string>;
  parents: Set<string>;
  by: Record<Caliber, Bucket>;
}

const addInto = (b: Bucket, v: Record<string, number>, k: number) => {
  for (const [g, x] of Object.entries(v)) b[g] = (b[g] ?? 0) + x * k;
};
const prevMonth = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

/**
 * 口径差异对账表（PRD v1.0 §17.3.4、v2.0 §6.4）：同一期间、同一员工，结算口径与发货口径的个人业绩差异，
 * 按原因分解；差异连续多月偏向同一方向时告警。个人业绩 = 按归属规则分到个人的毛利（各角色合计）。
 */
@Injectable()
export class CaliberDiffService {
  constructor(
    private readonly sales: SalesService,
    private readonly attribution: AttributionService,
    private readonly metrics: MetricsService,
    private readonly org: OrgService,
    private readonly mdm: MdmService,
  ) {}

  private groups(salesCol: string, grossCol: string): Record<string, readonly string[]> {
    return { _sales: [salesCol], _gross: [grossCol], ...Object.fromEntries(DIFF_REASONS.map((r) => [r.code, r.columns])) };
  }

  /** 一个期间：员工 / 父 ASIN × 口径 × 列组。两种口径任一缺数据时返回 null。 */
  private async month(period: string) {
    const [salesCol, grossCol] = [await this.metrics.measureColumn('SALES'), await this.metrics.measureColumn('GROSS')];
    const groups = this.groups(salesCol, grossCol);
    const rows = { settlement: await this.sales.rowGroups(period, groups, 'settlement'), shipping: await this.sales.rowGroups(period, groups, 'shipping') };
    if (!rows.settlement.length || !rows.shipping.length) return null;
    const { engine, rule } = await this.attribution.engineFor(period);
    const people = new Map<string, Acc>();
    const parents = new Map<string, Record<Caliber, Bucket>>();
    for (const c of ['settlement', 'shipping'] as Caliber[]) {
      for (const r of rows[c]) {
        const pa = parents.get(r.parentAsin) ?? { settlement: {}, shipping: {} };
        addInto(pa[c], r.values, 1);
        parents.set(r.parentAsin, pa);
        for (const [emp, roles] of engine.sharesOn(r.parentAsin, r.dateFrom)) {
          const acc = people.get(emp) ?? { roles: new Set(), parents: new Set(), by: { settlement: {}, shipping: {} } };
          for (const [role, share] of roles) {
            acc.roles.add(role);
            addInto(acc.by[c], r.values, share);
          }
          acc.parents.add(r.parentAsin);
          people.set(emp, acc);
        }
      }
    }
    return { rule: `${rule.schemeCode} v${rule.versionNo}`, people, parents };
  }

  /** 两口径对比 + 原因分解（差额 = 发货口径 − 结算口径）。 */
  private compare(by: Record<Caliber, Bucket>) {
    const s = by.settlement;
    const h = by.shipping;
    const g = (b: Bucket, k: string) => b[k] ?? 0;
    const diff = g(h, '_gross') - g(s, '_gross');
    const reasons: { code: string; name: string; amount: number }[] = DIFF_REASONS.map((r) => ({ code: r.code, name: r.name, amount: round2(g(h, r.code) - g(s, r.code)) }));
    const explained = reasons.reduce((t, r) => t + r.amount, 0);
    reasons.push({ code: OTHER.code, name: OTHER.name, amount: round2(diff - explained) });
    return {
      settlementSales: round2(g(s, '_sales')),
      shippingSales: round2(g(h, '_sales')),
      settlementGross: round2(g(s, '_gross')),
      shippingGross: round2(g(h, '_gross')),
      diff: round2(diff),
      diffRate: g(s, '_gross') ? diff / Math.abs(g(s, '_gross')) : null,
      reasons,
    };
  }

  /**
   * 期间 period 的口径差异对账表。thresholds：连续同向月数与差异率下限（来自激励健康度阈值）。
   * user 为空时不按数据范围过滤（系统调用）。
   */
  async diff(period: string, user: AuthUser | null, thresholds: { streak: number; ratio: number } = CALIBER_DIFF_DEFAULTS) {
    if (!PERIOD_RE.test(period ?? '')) throw new BadRequestException('期间格式应为 YYYY-MM');
    const cur = await this.month(period);
    const base = { period, calibers: CALIBERS, thresholds, reasons: [...DIFF_REASONS.map((r) => ({ code: r.code, name: r.name })), OTHER] };
    if (!cur) {
      const [s, h] = [await this.sales.periods('settlement'), await this.sales.periods('shipping')];
      const missing = [!s.includes(period) && CALIBERS.settlement, !h.includes(period) && CALIBERS.shipping].filter(Boolean).join('、');
      return { ...base, available: false, note: `${period} 缺少${missing}销售明细，无法对账（发货口径请在导入中心选择“销售明细·发货口径”导入）`, people: [], parents: [], alerts: [] };
    }

    // 往前取连续有两口径数据的月份，判断差异方向是否持续
    const history = new Map<string, { period: string; diff: number; diffRate: number | null }[]>();
    const push = (emp: string, p: string, by: Record<Caliber, Bucket>) => {
      const c = this.compare(by);
      history.set(emp, [...(history.get(emp) ?? []), { period: p, diff: c.diff, diffRate: c.diffRate }]);
    };
    for (const [emp, acc] of cur.people) push(emp, period, acc.by);
    let p = period;
    for (let i = 1; i < Math.max(thresholds.streak, 1) + 2; i++) {
      p = prevMonth(p);
      const m = await this.month(p);
      if (!m) break;
      for (const [emp, acc] of m.people) if (history.has(emp)) push(emp, p, acc.by);
    }
    const streakOf = (h: { period: string; diff: number; diffRate: number | null }[]) => {
      const sign = Math.sign(h[0]?.diff ?? 0);
      if (!sign) return 0;
      let n = 0;
      let expect = period;
      for (const x of h) {
        if (x.period !== expect || Math.sign(x.diff) !== sign || x.diffRate == null || Math.abs(x.diffRate) < thresholds.ratio) break;
        n++;
        expect = prevMonth(expect);
      }
      return n * sign;
    };

    // 数据范围
    let visible: Set<string> | null = null;
    if (user) {
      const scope = await this.mdm.scopeFor(user, 'platform.metrics.view_all');
      if (!scope.all) {
        visible = await this.org.employeeIdsInUnits(scope.units);
        if (scope.employeeId) visible.add(scope.employeeId);
      }
    }
    const names = await this.org.employeeNames([...cur.people.keys()]);
    const parentInfo = new Map((await this.mdm.parentList()).map((x) => [x.asin, x]));
    const alerts: { level: 'amber'; topic: string; text: string }[] = [];
    const people = [...cur.people.entries()]
      .filter(([emp]) => !visible || visible.has(emp))
      .map(([emp, acc]) => {
        const n = names.get(emp);
        const h = history.get(emp) ?? [];
        const streak = streakOf(h);
        const row = {
          empNo: n?.empNo ?? null,
          name: n?.name ?? emp,
          roles: [...acc.roles],
          parents: [...acc.parents].map((a) => parentInfo.get(a)?.name ?? a),
          ...this.compare(acc.by),
          history: h,
          streak,
          persistent: Math.abs(streak) >= thresholds.streak,
        };
        if (row.persistent)
          alerts.push({
            level: 'amber',
            topic: '口径差异',
            text: `${row.name} 连续 ${Math.abs(streak)} 个月发货口径业绩${streak > 0 ? '高于' : '低于'}结算口径（本期 ${row.diffRate == null ? '—' : (row.diffRate * 100).toFixed(1) + '%'}），核实是否存在跨期确认或延迟结算`,
          });
        return row;
      })
      .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff) || String(a.empNo).localeCompare(String(b.empNo)));
    const visibleAsins = new Set([...cur.people.entries()].filter(([emp]) => !visible || visible.has(emp)).flatMap(([, acc]) => [...acc.parents]));
    const parents = [...cur.parents.entries()]
      .filter(([a]) => !visible || visibleAsins.has(a))
      .map(([a, by]) => ({ parentAsin: a, name: parentInfo.get(a)?.name ?? a, ...this.compare(by) }))
      .sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff));
    return { ...base, available: true, rule: cur.rule, note: '差额 = 发货口径 − 结算口径；个人业绩为按归属规则分到个人的毛利（各角色合计）', people, parents, alerts };
  }
}
