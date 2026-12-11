import { BadRequestException, Injectable } from '@nestjs/common';
import { AuthUser, hasPermission } from '../../platform/identity/permissions';
import { round2 } from '../../platform/ingest/normalize';
import { MdmService } from '../../platform/mdm/mdm.service';
import { Caliber, DEFAULT_CALIBER } from '../../platform/metrics/caliber';
import { MetricsRegistry } from '../../platform/metrics/metrics.registry';
import { MetricsService } from '../../platform/metrics/metrics.service';
import { IncentiveHealthService } from '../incentive/health.service';
import { StrategyService } from '../strategy/strategy.service';

/**
 * 经营驾驶舱（PRD v2.0 §4.6 复盘回路的看板形态）：经营结果（目标达成、毛利、资金效率）
 * → 战略边界与假设检验 → 角色执行偏差 → 激励健康度信号。数据全部来自指标中心与各模块，驾驶舱不自算口径。
 */
@Injectable()
export class ReviewService {
  constructor(
    private readonly metricsService: MetricsService,
    private readonly metrics: MetricsRegistry,
    private readonly mdm: MdmService,
    private readonly strategy: StrategyService,
    private readonly health: IncentiveHealthService,
  ) {}

  board(user: AuthUser, period: string) {
    return this.metricsService.board(user, period);
  }

  async cockpit(user: AuthUser, period?: string, caliber: Caliber = DEFAULT_CALIBER) {
    const periods = ((await this.metrics.facts?.periods(caliber)) ?? []).sort();
    const p = period ?? periods[periods.length - 1];
    if (!p || !periods.includes(p)) throw new BadRequestException(`${p ?? '期间'} 没有${caliber === DEFAULT_CALIBER ? '' : '发货口径的'}经营数据`);
    const board = await this.metricsService.board(user, p, undefined, caliber);

    // 趋势：各月 × 事业部（随所选口径）
    const cal = await this.metricsService.factCaliber();
    const parents = await this.mdm.parentList();
    const bu = new Map(parents.map((x) => [x.asin, x.buUnit ?? '未分配']));
    const trendMap = new Map<string, { period: string; unit: string; sales: number; gross: number; ad: number }>();
    for (const f of (await this.metrics.facts?.parentMonth(periods.filter((m) => m <= p).slice(-6), [cal.sales, cal.gross, cal.ad], caliber)) ?? []) {
      for (const unit of [bu.get(f.parentAsin) ?? '未分配', '合计']) {
        const k = `${f.period}|${unit}`;
        const t = trendMap.get(k) ?? { period: f.period, unit, sales: 0, gross: 0, ad: 0 };
        t.sales += f.values[cal.sales] ?? 0;
        t.gross += f.values[cal.gross] ?? 0;
        t.ad += Math.abs(f.values[cal.ad] ?? 0);
        trendMap.set(k, t);
      }
    }
    const trend = [...trendMap.values()].map((t) => ({ ...t, sales: round2(t.sales), gross: round2(t.gross), ad: round2(t.ad) })).sort((a, b) => a.period.localeCompare(b.period) || a.unit.localeCompare(b.unit));

    // 战略边界与假设
    const intent = await this.strategy.intent(p);
    const total = trendMap.get(`${p}|合计`);
    const bounds = intent
      ? [
          {
            name: '广告花费占比',
            actual: total && total.sales ? total.ad / total.sales : null,
            limit: intent.params.bounds.max_ad_ratio,
            ok: !total || !total.sales || total.ad / total.sales <= intent.params.bounds.max_ad_ratio,
            note: '全部父 ASIN 当月广告费 ÷ 销售额',
          },
        ]
      : [];
    const hypotheses = await this.strategy.hypotheses(p);
    const deviations = await this.strategy.deviations(p);

    // 激励健康度信号（无权限或未核算时只给提示）
    let incentive: { available: boolean; note?: string; alerts?: unknown[]; costRate?: unknown[] } = { available: false, note: '' };
    if (!hasPermission(user.permissions, 'l3.review.incentive_health')) incentive = { available: false, note: '激励健康度仅对财务、HR 与总经理开放' };
    else
      try {
        const h = await this.health.health(p);
        incentive = { available: true, alerts: h.alerts, costRate: h.costRate };
      } catch (e) {
        incentive = { available: false, note: (e as Error).message };
      }

    return {
      period: p,
      periods,
      caliber,
      caliberName: board.caliberName,
      warnings: board.warnings,
      targetVersion: board.targetVersion,
      units: board.units,
      parents: [...board.parents].sort((a, b) => b.gross - a.gross),
      trend,
      intent: intent ? { schemeCode: intent.schemeCode, versionNo: intent.versionNo, themes: intent.params.themes } : null,
      bounds,
      hypotheses,
      deviations,
      incentive,
    };
  }
}
