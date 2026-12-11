import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { round2 } from '../../platform/ingest/normalize';
import { MetricsService } from '../../platform/metrics/metrics.service';
import { OrgService } from '../../platform/org/org.service';
import { SalesService } from '../../l2/sales/sales.service';
import { AdsService } from '../../l2/ads/ads.service';
import { AuthUser } from '../../platform/identity/permissions';
import { CaliberDiffService } from '../attribution/caliber-diff.service';
import { INCENTIVE_SETTINGS } from './incentive.config';

const PERIOD_RE = /^\d{4}-\d{2}$/;
const prevMonth = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

/** 健康度阈值（PRD §6.4）。阈值即假设（§6.6）：可在提成通用设置的 health 中覆盖，未设时用以下默认值。 */
export const HEALTH_DEFAULTS = {
  cost_rate_limit: 0.12,
  zero_ratio_alert: 0.5,
  cap_rate_alert: 0.3,
  appeal_change_alert: 0.3,
  month_end_drop_alert: 0.4,
  /** 口径差异：连续同向月数（整数）与每月差异率下限 */
  caliber_diff_streak: 3,
  caliber_diff_ratio: 0.015,
};
type Thresholds = typeof HEALTH_DEFAULTS;

interface ResultRow {
  schemeCode: string;
  scheme: string;
  empNo: string;
  name: string;
  unitCode: string | null;
  final: number;
  gate: string;
  note: string;
}
export interface Alert {
  level: 'red' | 'amber';
  topic: string;
  text: string;
}

/**
 * 激励健康度（PRD v2.0 §6.4）：提成成本率、分布与零发放、封顶触发率、月末异常动作、口径差异、申诉率与改判率。
 * 只读当期有效核算结果；结论是“需要复盘的信号”，不是自动改方案。
 */
@Injectable()
export class IncentiveHealthService {
  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService,
    private readonly org: OrgService,
    private readonly sales: SalesService,
    private readonly metricsService: MetricsService,
    private readonly ads: AdsService,
    private readonly caliberDiff: CaliberDiffService,
  ) {}

  async thresholds(period: string): Promise<{ t: Thresholds; source: string }> {
    const [s] = await this.config.resolveAll<{ health?: Partial<Thresholds> }>(INCENTIVE_SETTINGS, `${period}-01`);
    const h = s?.params.health;
    return { t: { ...HEALTH_DEFAULTS, ...(h ?? {}) }, source: h ? `${s.schemeCode} v${s.versionNo}` : '默认阈值（提成通用设置未配置 health）' };
  }

  private async run(period: string) {
    const [r] = await this.db.query<{ id: number; status: string; stats: { final: number; deptContrib: number | null; buContrib: Record<string, number> } }>(
      `SELECT id::int, status, stats FROM l3_incentive.runs WHERE period = $1 AND status <> 'superseded'`,
      [period],
    );
    if (!r) return null;
    const rows = await this.db.query<ResultRow>(
      `SELECT scheme_code AS "schemeCode", scheme_label AS scheme, emp_no AS "empNo", emp_name AS name, unit_code AS "unitCode", final::float8, gate, note
         FROM l3_incentive.results WHERE run_id = $1 ORDER BY seq`,
      [r.id],
    );
    return { ...r, rows };
  }

  private zeroReason(r: ResultRow) {
    if (/一票否决/.test(r.note)) return '一票否决';
    if (r.gate.includes('✗')) return '门槛未达';
    return '基数或系数为 0';
  }

  private byScheme(rows: ResultRow[]) {
    const m = new Map<string, ResultRow[]>();
    for (const r of rows) m.set(r.schemeCode, [...(m.get(r.schemeCode) ?? []), r]);
    return m;
  }

  /** 口径差异对账表（按健康度阈值判断持续同向）。user 为空时不按数据范围过滤。 */
  async caliberDiffFor(period: string, user: AuthUser | null) {
    const { t } = await this.thresholds(period);
    return this.caliberDiff.diff(period, user, { streak: t.caliber_diff_streak, ratio: t.caliber_diff_ratio });
  }

  async health(period: string) {
    if (!PERIOD_RE.test(period ?? '')) throw new BadRequestException('期间格式应为 YYYY-MM');
    const cur = await this.run(period);
    if (!cur) throw new BadRequestException(`${period} 尚未核算提成`);
    const prev = await this.run(prevMonth(period));
    const { t, source } = await this.thresholds(period);
    const alerts: Alert[] = [];

    // ① 提成成本率：应发提成 ÷ 贡献利润（运营部、各事业部）
    const parents = await this.org.unitParents();
    const underUnit = (u: string | null, anc: string) => {
      for (let x = u; x; x = parents.get(x) ?? null) if (x === anc) return true;
      return false;
    };
    const total = round2(cur.rows.reduce((s, r) => s + r.final, 0));
    const cost = [
      { scope: '运营部（全部方案）', incentive: total, profit: cur.stats.deptContrib ?? null },
      ...Object.entries(cur.stats.buContrib ?? {}).map(([bu, profit]) => ({
        scope: bu,
        incentive: round2(cur.rows.filter((r) => underUnit(r.unitCode, bu)).reduce((s, r) => s + r.final, 0)),
        profit,
      })),
    ].map((c) => ({ ...c, rate: c.profit ? c.incentive / c.profit : null, limit: t.cost_rate_limit }));
    for (const c of cost) if (c.rate != null && c.rate > t.cost_rate_limit) alerts.push({ level: 'red', topic: '提成成本率', text: `${c.scope} 提成成本率 ${(c.rate * 100).toFixed(1)}% 高于上限 ${(t.cost_rate_limit * 100).toFixed(0)}%` });

    // ② 分布与零发放 ③ 封顶触发率（按方案）
    const prevBy = prev ? this.byScheme(prev.rows) : new Map<string, ResultRow[]>();
    const schemes = [...this.byScheme(cur.rows).entries()].map(([code, rs]) => {
      const amounts = rs.map((r) => r.final).sort((a, b) => a - b);
      const zeros = rs.filter((r) => r.final === 0);
      const reasons: Record<string, string[]> = {};
      for (const z of zeros) (reasons[this.zeroReason(z)] ??= []).push(`${z.name} ${z.empNo}`);
      const caps = rs.filter((r) => /触发封顶/.test(r.note)).length;
      const pr = prevBy.get(code);
      const prevZeroRatio = pr?.length ? pr.filter((r) => r.final === 0).length / pr.length : null;
      const zeroRatio = zeros.length / rs.length;
      const capRate = caps / rs.length;
      if (zeroRatio > t.zero_ratio_alert && prevZeroRatio != null && prevZeroRatio > t.zero_ratio_alert)
        alerts.push({ level: 'red', topic: '方案失效', text: `${rs[0].scheme} 连续 2 个月过半人员零发放（${prevMonth(period)} ${(prevZeroRatio * 100).toFixed(0)}%，${period} ${(zeroRatio * 100).toFixed(0)}%）` });
      else if (zeroRatio >= t.zero_ratio_alert && rs.length > 1)
        alerts.push({ level: 'amber', topic: '零发放', text: `${rs[0].scheme} ${zeros.length}/${rs.length} 人零发放：${Object.entries(reasons).map(([k, v]) => `${k}（${v.join('、')}）`).join('；')}` });
      if (capRate > t.cap_rate_alert) alerts.push({ level: 'amber', topic: '封顶触发', text: `${rs[0].scheme} 封顶触发率 ${(capRate * 100).toFixed(0)}%，目标可能偏低或比例偏高` });
      return {
        schemeCode: code,
        scheme: rs[0].scheme,
        people: rs.length,
        total: round2(amounts.reduce((s, v) => s + v, 0)),
        min: amounts[0],
        median: amounts[Math.floor((amounts.length - 1) / 2)],
        max: amounts[amounts.length - 1],
        zero: zeros.length,
        zeroRatio,
        prevZeroRatio,
        zeroReasons: reasons,
        capHits: caps,
        capRate,
      };
    });

    // ④ 月末异常动作：月末 5 天日均广告费 vs 前期日均。优先用广告日报（日粒度），没有时退回销售明细中的单日行
    let monthEnd: { available: boolean; source: string; note: string; rows: { parentAsin: string; headAvg: number; tailAvg: number; change: number }[] };
    const adDays = await this.ads.dailySpend(period);
    let days = adDays;
    let daySource = '广告日报';
    if (!adDays.length) {
      const cal = await this.metricsService.factCaliber();
      const daily = await this.sales.dailyAd(period, cal.ad);
      days = daily.days;
      daySource = '销售明细（单日行）';
      if (!days.length)
        monthEnd = { available: false, source: '', note: `尚未导入 ${period} 的广告日报，销售明细为区间汇总（${daily.totalRows} 行均跨多日），无法判断月末动作；请在导入中心导入“广告日报（日粒度）”`, rows: [] };
    }
    if (days.length) {
      const rows = this.ads.monthEndChange(period, days).map(({ parentAsin, headAvg, tailAvg, change }) => ({ parentAsin, headAvg, tailAvg, change }));
      for (const r of rows) if (r.change < -t.month_end_drop_alert) alerts.push({ level: 'amber', topic: '月末异常动作', text: `${r.parentAsin} 月末 5 天日均广告费较前期下降 ${(-r.change * 100).toFixed(0)}%，核实是否在“挪业绩”` });
      monthEnd = { available: true, source: daySource, note: `数据来源：${daySource}，${days.length} 个父 ASIN × 日`, rows };
    }

    // ⑤ 口径差异：结算口径 vs 发货口径的个人业绩差异（系统视角，不按数据范围过滤；本页只对财务 / HR / 总经理开放）
    const cd = await this.caliberDiff.diff(period, null, { streak: t.caliber_diff_streak, ratio: t.caliber_diff_ratio });
    alerts.push(...cd.alerts);
    const caliberDiff = cd.available
      ? {
          available: true,
          note: cd.note,
          rows: cd.people.map((p) => ({ empNo: p.empNo, name: p.name, settlementGross: p.settlementGross, shippingGross: p.shippingGross, diff: p.diff, diffRate: p.diffRate, streak: p.streak, persistent: p.persistent })),
        }
      : { available: false, note: cd.note, rows: [] };

    // ⑥ 申诉率与改判率
    const [ap] = await this.db.query<{ total: number; accepted: number; rejected: number; open: number }>(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'accepted')::int AS accepted, count(*) FILTER (WHERE status = 'rejected')::int AS rejected,
              count(*) FILTER (WHERE status = 'open')::int AS open
         FROM l3_incentive.appeals WHERE period = $1`,
      [period],
    );
    const people = new Set(cur.rows.map((r) => r.empNo)).size;
    const decided = ap.accepted + ap.rejected;
    const appeals = { ...ap, people, appealRate: people ? ap.total / people : 0, changeRate: decided ? ap.accepted / decided : null };
    if (appeals.changeRate != null && decided >= 2 && appeals.changeRate > t.appeal_change_alert)
      alerts.push({ level: 'red', topic: '改判率', text: `改判率 ${(appeals.changeRate * 100).toFixed(0)}%，规则或数据可能有问题` });

    return {
      period,
      runStatus: cur.status,
      thresholds: t,
      thresholdSource: source,
      costRate: cost,
      schemes,
      monthEnd: monthEnd!,
      caliberDiff,
      appeals,
      alerts: alerts.sort((a, b) => (a.level === b.level ? 0 : a.level === 'red' ? -1 : 1)),
    };
  }
}
