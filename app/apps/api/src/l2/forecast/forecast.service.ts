import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../platform/audit/audit.service';
import { ConfigRegistry } from '../../platform/config/config.registry';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser } from '../../platform/identity/permissions';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { round2 } from '../../platform/ingest/normalize';
import { MdmService } from '../../platform/mdm/mdm.service';
import { OrgService } from '../../platform/org/org.service';
import { AdsService } from '../ads/ads.service';
import { AdPolicyRegistry } from '../ads/policy.registry';
import { ComplianceService } from '../compliance/compliance.service';
import { LifecycleService } from '../lifecycle/lifecycle.service';
import { SalesService } from '../sales/sales.service';
import { demandMonthlyImporter, inventorySnapshotImporter } from './forecast.importer';
import {
  assemble,
  backtest,
  Backtest,
  DEFAULT_FORECAST_SETTINGS,
  FORECAST_SETTINGS,
  ForecastMonth,
  forecastMonths,
  ForecastSettings,
  legB,
  legC,
  MonthInput,
  newsvendor,
  Newsvendor,
  PlanMonth,
  validateForecastSettings,
  wape,
  ymAdd,
} from './forecast.logic';

const PERIOD_RE = /^\d{4}-\d{2}$/;
const SYSTEM: AuthUser = { id: '00000000-0000-0000-0000-000000000000', username: 'system', displayName: '系统', roles: [], permissions: ['*'] };
const r0 = (x: number | null | undefined) => (x == null ? null : Math.round(x));

export interface RunParams {
  asOf?: string;
  horizon?: number;
  /** 父 ASIN → 腿 C 份额调整（pp） */
  sharePp?: Record<string, number>;
  /** 父 ASIN → 月 → 计划花费 / 促销增量（覆盖缺省） */
  spend?: Record<string, Record<string, number>>;
  promo?: Record<string, Record<string, number>>;
}
interface ResultRow {
  runId: number;
  parentAsin: string;
  status: 'ok' | 'insufficient' | 'no_model';
  months: number;
  backtest: (Omit<Backtest, 'origins'> & { origins: Backtest['origins'] }) | null;
  history: { ym: string; units: number; refill: number; promoInc: number; unitsModel: number; sessions: number; spend: number | null; cpc: number | null; share: number | null; k: number | null }[];
  forecast: (ForecastMonth & { spendSource: string; promoSource: string })[];
  notes: string[];
}
interface ReplRow {
  id: number;
  runId: number;
  parentAsin: string;
  snapDate: string | null;
  calc: Newsvendor & { price: number; landed: number; contribution: number; rankDamage: number; peak: boolean; onhand: number; inbound: number; econPeriod: string };
  suggestedQty: number;
  status: 'pending' | 'confirmed' | 'dismissed' | 'superseded';
  finalQty: number | null;
  note: string | null;
  gate: unknown;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
}

/**
 * L2 计划与预测（PRD v2.0 D6）：月度需求与库存快照两个导入器；预测作业按父 ASIN 批量运行三腿回测与合成
 * （花费计划缺省取资源额度的广告预算，促销计划缺省取去年同月促销增量），结果按作业留档；
 * 报童模型给出补货建议，运营确认（确认前过认证阻断）。预测偏差按人登记为考核专项指标（l3/performance/forecast.kpi.ts）。
 */
@Injectable()
export class ForecastService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly configTypes: ConfigRegistry,
    private readonly config: ConfigService,
    private readonly mdm: MdmService,
    private readonly org: OrgService,
    private readonly ads: AdsService,
    private readonly policy: AdPolicyRegistry,
    private readonly lifecycle: LifecycleService,
    private readonly sales: SalesService,
    private readonly compliance: ComplianceService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.ingest.register(demandMonthlyImporter);
    this.ingest.register(inventorySnapshotImporter);
    this.configTypes.register({
      code: FORECAST_SETTINGS,
      name: '预测与补货参数',
      module: 'l2.forecast',
      description: '预测期数、最少历史月数、回测起点数；补货提前期（按品类）、月持有费率、缺货排名折损比例与旺季系数、WAPE 告警线',
      lockByPeriod: false,
      validate: validateForecastSettings,
    });
  }

  async settings(on: string) {
    const [v] = await this.config.resolveAll<ForecastSettings>(FORECAST_SETTINGS, on);
    if (v) return { params: v.params, source: `${v.schemeCode} v${v.versionNo}` };
    return { params: DEFAULT_FORECAST_SETTINGS, source: '内置默认' };
  }

  async dataMonths(): Promise<string[]> {
    const rows = await this.db.query<{ month: string }>(`SELECT DISTINCT month FROM l2_forecast.demand_monthly WHERE active ORDER BY month DESC`);
    return rows.map((r) => r.month);
  }

  /** 父 ASIN → 月度输入（需求 + 广告列缺失时补广告日报 + 市场数据）。 */
  async inputs(): Promise<Map<string, MonthInput[]>> {
    const [rows, adMonths, market] = await Promise.all([
      this.db.query<{ parentAsin: string; month: string; units: number; sessions: number; oos: number; promo: number; spend: number | null; clicks: number | null }>(
        `SELECT parent_asin AS "parentAsin", month, units::float8 AS units, sessions::float8 AS sessions, oos_days AS oos, promo_units::float8 AS promo,
                ad_spend::float8 AS spend, ad_clicks::float8 AS clicks
           FROM l2_forecast.demand_monthly WHERE active ORDER BY parent_asin, month`,
      ),
      this.ads.parentMonths(),
      this.lifecycle.marketSeries(),
    ]);
    const ad = new Map(adMonths.map((a) => [`${a.parentAsin}|${a.period}`, a]));
    const out = new Map<string, MonthInput[]>();
    for (const r of rows) {
      const a = ad.get(`${r.parentAsin}|${r.month}`);
      const m = market.get(r.parentAsin)?.find((x) => x.month === r.month);
      out.set(r.parentAsin, [
        ...(out.get(r.parentAsin) ?? []),
        {
          ym: r.month,
          units: r.units,
          sessions: r.sessions,
          oosDays: r.oos,
          promoInc: r.promo,
          spend: r.spend ?? a?.spend ?? null,
          adClicks: r.clicks ?? a?.clicks ?? null,
          mktP: m?.market ?? null,
          myP: m?.own ?? null,
        },
      ]);
    }
    return out;
  }

  /** 单位经济：售价、落地成本、广告前单件贡献（取 period 的销售明细；没有则取最近一个有数据的月）。 */
  private async unitEcon(period: string) {
    const periods = (await this.sales.periods()).filter((p) => p <= period).sort();
    const p = periods[periods.length - 1];
    const out = new Map<string, { price: number; landed: number; contribution: number; period: string }>();
    if (!p) return out;
    for (const f of await this.sales.parentMonth([p], ['销量', '销售额', '毛利', '广告费', '采购成本', '头程成本'])) {
      const u = f.values['销量'];
      if (!u || u <= 0) continue;
      out.set(f.parentAsin, {
        price: f.values['销售额'] / u,
        landed: (Math.abs(f.values['采购成本']) + Math.abs(f.values['头程成本'])) / u,
        contribution: (f.values['毛利'] + Math.abs(f.values['广告费'])) / u,
        period: p,
      });
    }
    return out;
  }

  private async latestInventory(onOrBefore: string) {
    const rows = await this.db.query<{ parentAsin: string; snapDate: string; onhand: number; inbound: number }>(
      `SELECT DISTINCT ON (parent_asin) parent_asin AS "parentAsin", snap_date::text AS "snapDate", onhand::float8 AS onhand, inbound::float8 AS inbound
         FROM l2_forecast.inventory_snapshots WHERE active AND snap_date <= $1::date ORDER BY parent_asin, snap_date DESC`,
      [onOrBefore],
    );
    return new Map(rows.map((r) => [r.parentAsin, r]));
  }

  // ───────── 预测作业 ─────────
  /** 批量运行：所有父 ASIN（预测作业不按数据范围过滤，查看时过滤）。 */
  async run(user: AuthUser, params: RunParams = {}) {
    const t0 = Date.now();
    const months = await this.dataMonths();
    if (!months.length) throw new BadRequestException('尚未导入月度需求与流量（导入中心 → 月度需求与流量（预测输入））');
    if (params.asOf && !PERIOD_RE.test(params.asOf)) throw new BadRequestException('截止月格式应为 YYYY-MM');
    const asOf = params.asOf ? months.find((m) => m <= params.asOf!) : months[0];
    if (!asOf) throw new BadRequestException(`${params.asOf} 及以前没有需求数据`);
    const st = await this.settings(`${ymAdd(asOf, 1)}-01`);
    const S = st.params;
    const H = params.horizon ?? S.horizon;
    if (!Number.isInteger(H) || H < 1 || H > 6) throw new BadRequestException('预测期数应为 1–6');
    const plan = Array.from({ length: H }, (_, i) => ymAdd(asOf, i + 1));
    const [inputs, parents, econ, inv] = await Promise.all([this.inputs(), this.mdm.parentList(), this.unitEcon(asOf), this.latestInventory(`${ymAdd(asOf, 1)}-15`)]);
    const budgets = new Map<string, Map<string, number>>();
    for (const ym of plan) budgets.set(ym, await this.policy.budgets(ym));

    const results: ResultRow[] = [];
    const repl: Omit<ReplRow, 'id' | 'runId' | 'status' | 'finalQty' | 'note' | 'gate' | 'decidedBy' | 'decidedAt' | 'createdAt'>[] = [];
    for (const par of parents) {
      const rows = (inputs.get(par.asin) ?? []).filter((r) => r.ym <= asOf);
      const M = assemble(rows);
      const notes: string[] = [];
      const history = M.map((m) => ({ ym: m.ym, units: m.units, refill: round2(m.refill), promoInc: m.promoInc, unitsModel: round2(m.unitsModel), sessions: m.sessions, spend: m.spend, cpc: m.cpc, share: m.share, k: m.k }));
      const base = { runId: 0, parentAsin: par.asin, months: M.length, history };
      if (M.length < S.min_months) {
        results.push({ ...base, status: 'insufficient', backtest: null, forecast: [], notes: [`仅 ${M.length} 个完整月（至少 ${S.min_months}）：新品按发射作战计划备货，不做统计预测`] });
        continue;
      }
      const bt = backtest(M, S.backtest_origins);
      if (!bt?.weights) {
        results.push({ ...base, status: 'no_model', backtest: bt, forecast: [], notes: ['回测没有任何一条腿积累到 3 个回测点'] });
        continue;
      }
      const last = M[M.length - 1];
      const lastSpend = [...M].reverse().find((m) => m.spend != null)?.spend ?? null;
      const hist = new Map(M.map((m) => [m.ym, m]));
      const pm: (PlanMonth & { spendSource: string; promoSource: string })[] = plan.map((ym) => {
        const so = params.spend?.[par.asin]?.[ym];
        const bud = budgets.get(ym)?.get(par.asin);
        const po = params.promo?.[par.asin]?.[ym];
        const ly = hist.get(ymAdd(ym, -12));
        return {
          ym,
          spend: so ?? bud ?? lastSpend,
          spendSource: so != null ? '手工' : bud != null ? '资源额度' : lastSpend != null ? '上月实际' : '无',
          promo: po ?? (ly ? Math.round(ly.promoInc) : 0),
          promoSource: po != null ? '手工' : ly?.promoInc ? '去年同月' : '无',
        };
      });
      const pp = params.sharePp?.[par.asin] ?? 0;
      const fc = forecastMonths(M, pm, bt, pp).map((f, i) => ({ ...f, spendSource: pm[i].spendSource, promoSource: pm[i].promoSource }));
      const comp = bt.model === 'benchmark' ? bt.wapes.BM : wape(bt.origins.filter((o) => o.comp != null).map((o) => ({ pred: o.comp!, act: o.act })));
      if (bt.fva) notes.push(`FVA 警报：三条腿最优 WAPE 没有打败季节朴素基准（${pct(bt.wapes.BM)}），本次按“去年同月 × 近 3 月同比”报数，误差带也取基准的回测残差；请检查输入数据`);
      if (comp != null && comp > S.wape_alert) notes.push(`合成回测 WAPE ${pct(comp)} 超过告警线 ${pct(S.wape_alert)}`);
      if (bt.bias != null && Math.abs(bt.bias) > 0.05) notes.push(`回测存在系统性偏差 ${bt.bias > 0 ? '+' : ''}${pct(bt.bias)}（正 = 偏乐观）`);
      const lb = legB(M, plan[0], pm[0].spend);
      if (lb && !lb.lever) notes.push('缺广告点击序列，漏斗腿退化为总会话外推，花费计划不影响销量');
      if (!legC(M, plan[0], pp)) notes.push('缺市场购买量（导入「市场与品牌拆分（月）」）：自下而上腿不参与');
      if (last.oosDays > 0) notes.push(`${last.ym} 断货 ${last.oosDays} 天，已按非断货日均回填 ${Math.round(last.refill)} 件`);
      results.push({ ...base, status: 'ok', backtest: bt, forecast: fc, notes });

      // 报童补货
      const e = econ.get(par.asin);
      const stock = inv.get(par.asin);
      if (!bt.sigma) notes.push('回测残差不足 3 个，无法估计误差，不给补货建议');
      else if (!e) notes.push('没有销售明细的单位经济（售价 / 成本），不给补货建议');
      else if (!stock) notes.push('没有库存快照，不给补货建议（导入中心 → 库存快照）');
      else {
        const L = S.lead_months.by_category[par.category ?? ''] ?? S.lead_months.default;
        const window = Array.from({ length: Math.ceil(L) }, (_, i) => Number(ymAdd(asOf, i + 1).slice(5)));
        const peak = window.some((m) => S.peak_months.includes(m));
        const rankDamage = e.price * S.rank_damage_ratio * (peak ? S.peak_multiplier : 1);
        const cu = Math.max(0.01, e.contribution) + rankDamage;
        const co = e.landed * S.holding_rate_month * L;
        const nv = newsvendor(fc, bt.sigma, L, cu, co, stock.onhand + stock.inbound);
        if (nv) {
          repl.push({
            parentAsin: par.asin,
            snapDate: stock.snapDate,
            calc: { ...nv, price: e.price, landed: e.landed, contribution: e.contribution, rankDamage, peak, onhand: stock.onhand, inbound: stock.inbound, econPeriod: e.period },
            suggestedQty: Math.round(nv.order),
          });
        }
      }
    }
    const ok = results.filter((r) => r.status === 'ok');
    const allPairs = ok.flatMap((r) =>
      r.backtest!.origins.map((o) => ({ pred: r.backtest!.model === 'benchmark' ? o.preds.BM : o.comp, act: o.act })).filter((x): x is { pred: number; act: number } => x.pred != null),
    );
    const stats = {
      parents: results.length,
      ok: ok.length,
      insufficient: results.filter((r) => r.status === 'insufficient').length,
      noModel: results.filter((r) => r.status === 'no_model').length,
      replenish: repl.filter((r) => r.suggestedQty > 0).length,
      wape: wape(allPairs),
      fva: ok.filter((r) => r.backtest!.fva).length,
    };
    const runId = await this.db.tx(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO l2_forecast.runs(as_of, horizon, settings, settings_ref, params, stats, created_by, duration_ms) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [asOf, H, JSON.stringify(S), st.source, JSON.stringify(params), JSON.stringify(stats), user.username, Date.now() - t0],
      );
      const id = Number(rows[0].id);
      for (const r of results)
        await c.query(`INSERT INTO l2_forecast.results(run_id, parent_asin, status, months, backtest, history, forecast, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [
          id,
          r.parentAsin,
          r.status,
          r.months,
          r.backtest ? JSON.stringify(r.backtest) : null,
          JSON.stringify(r.history),
          JSON.stringify(r.forecast),
          r.notes,
        ]);
      for (const x of repl) {
        await c.query(`UPDATE l2_forecast.replenishments SET status = 'superseded' WHERE parent_asin = $1 AND status = 'pending'`, [x.parentAsin]);
        await c.query(`INSERT INTO l2_forecast.replenishments(run_id, parent_asin, snap_date, calc, suggested_qty) VALUES ($1,$2,$3,$4,$5)`, [id, x.parentAsin, x.snapDate, JSON.stringify(x.calc), x.suggestedQty]);
      }
      return id;
    });
    await this.audit.record({ action: 'forecast.run', actorId: user.id, actorName: user.username, objectType: 'forecast_run', objectId: String(runId), detail: { asOf, horizon: H, stats } });
    return this.runDetail(user, runId);
  }

  async runs() {
    return this.db.query(
      `SELECT id::int, as_of AS "asOf", horizon, settings_ref AS "settingsRef", stats, created_by AS "createdBy", created_at AS "createdAt", duration_ms AS "durationMs"
         FROM l2_forecast.runs ORDER BY id DESC LIMIT 50`,
    );
  }

  private async latestRunId(): Promise<number | null> {
    const [r] = await this.db.query<{ id: number }>(`SELECT id::int FROM l2_forecast.runs ORDER BY id DESC LIMIT 1`);
    return r?.id ?? null;
  }

  private async replenishments(where: string, params: unknown[]): Promise<ReplRow[]> {
    return this.db.query<ReplRow>(
      `SELECT id::int, run_id::int AS "runId", parent_asin AS "parentAsin", snap_date::text AS "snapDate", calc, suggested_qty AS "suggestedQty", status,
              final_qty AS "finalQty", note, gate, decided_by AS "decidedBy", decided_at AS "decidedAt", created_at AS "createdAt"
         FROM l2_forecast.replenishments WHERE ${where} ORDER BY id`,
      params,
    );
  }

  /** 已确认的补货建议（按确认日所在月，上海时区），供供应链镜像对照采购单算采纳率。 */
  async confirmedReplenishments(from: string | null, to: string | null) {
    return this.db.query<{ id: number; parentAsin: string; finalQty: number; decidedOn: string; decidedBy: string | null }>(
      `SELECT id::int, parent_asin AS "parentAsin", final_qty::int AS "finalQty", (decided_at AT TIME ZONE 'Asia/Shanghai')::date::text AS "decidedOn", decided_by AS "decidedBy"
         FROM l2_forecast.replenishments
        WHERE status = 'confirmed' AND final_qty > 0
          AND ($1::text IS NULL OR to_char(decided_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM') >= $1)
          AND ($2::text IS NULL OR to_char(decided_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM') <= $2)
        ORDER BY decided_at DESC, id`,
      [from, to],
    );
  }

  /** 作业详情（按数据范围过滤父 ASIN）；id 缺省为最新作业。 */
  async runDetail(user: AuthUser, id?: number) {
    const runId = id ?? (await this.latestRunId());
    if (runId == null) return { run: null, results: [], replenishments: [], dataMonths: await this.dataMonths() };
    const [run] = await this.db.query<{ id: number; asOf: string; horizon: number; settingsRef: string; settings: ForecastSettings; params: RunParams; stats: Record<string, number>; createdBy: string; createdAt: string; durationMs: number }>(
      `SELECT id::int, as_of AS "asOf", horizon, settings_ref AS "settingsRef", settings, params, stats, created_by AS "createdBy", created_at AS "createdAt", duration_ms AS "durationMs"
         FROM l2_forecast.runs WHERE id = $1`,
      [runId],
    );
    if (!run) throw new NotFoundException('预测作业不存在');
    const visible = await this.ads.visibleParents(user, run.asOf);
    const names = new Map((await this.mdm.parentList()).map((p) => [p.asin, p]));
    const results = (
      await this.db.query<ResultRow>(
        `SELECT run_id::int AS "runId", parent_asin AS "parentAsin", status, months, backtest, history, forecast, notes FROM l2_forecast.results WHERE run_id = $1 ORDER BY parent_asin`,
        [runId],
      )
    )
      .filter((r) => !visible || visible.has(r.parentAsin))
      .map((r) => ({ ...r, parentName: names.get(r.parentAsin)?.name ?? r.parentAsin, category: names.get(r.parentAsin)?.category ?? null, buUnit: names.get(r.parentAsin)?.buUnit ?? null }));
    const repl = (await this.replenishments('run_id = $1', [runId])).filter((r) => !visible || visible.has(r.parentAsin));
    return { run, results, replenishments: repl.map((r) => ({ ...r, parentName: names.get(r.parentAsin)?.name ?? r.parentAsin })), dataMonths: await this.dataMonths() };
  }

  /** 待确认的补货建议（按数据范围）。 */
  async pending(user: AuthUser) {
    const rows = await this.replenishments(`status = 'pending'`, []);
    if (!rows.length) return [];
    const visible = await this.ads.visibleParents(user, rows[rows.length - 1].createdAt ? new Date(rows[rows.length - 1].createdAt).toISOString().slice(0, 7) : '9999-12');
    const names = new Map((await this.mdm.parentList()).map((p) => [p.asin, p.name]));
    return rows.filter((r) => !visible || visible.has(r.parentAsin)).map((r) => ({ ...r, parentName: names.get(r.parentAsin) ?? r.parentAsin }));
  }

  /**
   * 确认补货建议：采纳或调整数量（偏离建议 > 10% 须写理由），或不补（须写理由）。
   * 数量 > 0 时先过认证阻断（采购计划审批），被阻断则不能确认。
   */
  async decide(user: AuthUser, id: number, b: { qty?: number; note?: string; dismiss?: boolean }) {
    const [r] = await this.replenishments('id = $1', [id]);
    if (!r) throw new NotFoundException('补货建议不存在');
    if (r.status !== 'pending') throw new BadRequestException('该建议已处理或已被新作业替代');
    const [run] = await this.db.query<{ asOf: string }>(`SELECT as_of AS "asOf" FROM l2_forecast.runs WHERE id = $1`, [r.runId]);
    const visible = await this.ads.visibleParents(user, run.asOf);
    if (visible && !visible.has(r.parentAsin)) throw new ForbiddenException('该父 ASIN 不在你的数据范围内');
    const note = b.note?.trim() || null;
    if (b.dismiss) {
      if (!note) throw new BadRequestException('不补货需要写明理由');
      await this.db.query(`UPDATE l2_forecast.replenishments SET status = 'dismissed', final_qty = 0, note = $2, decided_by = $3, decided_at = now() WHERE id = $1`, [id, note, user.username]);
    } else {
      const qty = b.qty ?? r.suggestedQty;
      if (!Number.isInteger(qty) || qty < 0) throw new BadRequestException('数量应为非负整数');
      const dev = Math.abs(qty - r.suggestedQty) / Math.max(1, r.suggestedQty);
      if (dev > 0.1 && !note) throw new BadRequestException(`数量偏离建议 ${Math.round(dev * 100)}%（> 10%），需要写明理由`);
      let gate: unknown = null;
      if (qty > 0) {
        const skus = [...new Set(((await this.mdm.listings(r.parentAsin)) as { sku: string | null }[]).map((l) => l.sku).filter((s): s is string => !!s))];
        if (skus.length) {
          const g = await this.compliance.gate(user.username, { skus, action: 'purchase', ref: `replenishment:${id}` });
          gate = g;
          if (!g.allowed) throw new BadRequestException(`认证阻断：${g.blocked.join('、')} 的必备认证已过期或缺失，续证或申请特批后再确认`);
        }
      }
      await this.db.query(`UPDATE l2_forecast.replenishments SET status = 'confirmed', final_qty = $2, note = $3, gate = $4, decided_by = $5, decided_at = now() WHERE id = $1`, [
        id,
        qty,
        note,
        gate ? JSON.stringify(gate) : null,
        user.username,
      ]);
    }
    await this.audit.record({ action: 'forecast.replenishment_decided', actorId: user.id, actorName: user.username, objectType: 'replenishment', objectId: String(id), detail: { dismiss: !!b.dismiss, qty: b.qty ?? null, suggested: r.suggestedQty, note } });
    const [out] = await this.replenishments('id = $1', [id]);
    return out;
  }

  // ───────── 预测准确度与考核 ─────────
  /**
   * 某月的预测准确度：取截止月 = 上月的最新作业，对该月 P50（基线 + 促销）与当前数据中的实际件数比较。
   * 父 ASIN 误差 = |P50 − 实际| ÷ 实际；偏差 = P50 ÷ 实际 − 1。
   */
  async accuracy(period: string) {
    if (!PERIOD_RE.test(period)) throw new BadRequestException('期间格式应为 YYYY-MM');
    const [run] = await this.db.query<{ id: number }>(`SELECT id::int FROM l2_forecast.runs WHERE as_of = $1 ORDER BY id DESC LIMIT 1`, [ymAdd(period, -1)]);
    if (!run) return { period, runId: null, rows: [], wape: null };
    const results = await this.db.query<{ parentAsin: string; forecast: ForecastMonth[] }>(`SELECT parent_asin AS "parentAsin", forecast FROM l2_forecast.results WHERE run_id = $1 AND status = 'ok'`, [run.id]);
    const actual = new Map(
      (await this.db.query<{ parentAsin: string; units: number }>(`SELECT parent_asin AS "parentAsin", units::float8 AS units FROM l2_forecast.demand_monthly WHERE active AND month = $1`, [period])).map((r) => [r.parentAsin, r.units]),
    );
    const rows = results
      .map((r) => {
        const f = r.forecast.find((x) => x.ym === period);
        const act = actual.get(r.parentAsin);
        if (!f || f.p50 == null || act == null || act <= 0) return null;
        return { parentAsin: r.parentAsin, p50: Math.round(f.p50), p10: r0(f.p10), p90: r0(f.p90), actual: act, error: Math.abs(f.p50 - act) / act, bias: f.p50 / act - 1, inBand: f.p10 != null && f.p90 != null ? act >= f.p10 && act <= f.p90 : null };
      })
      .filter((x): x is NonNullable<typeof x> => !!x);
    return { period, runId: run.id, rows, wape: wape(rows.map((r) => ({ pred: r.p50, act: r.actual }))) };
  }

  /** 考核专项指标「预测」：按当月主运营归属汇总父 ASIN 的预测 WAPE、偏差与补货确认数。 */
  async kpiInputs(period: string) {
    const acc = await this.accuracy(period);
    const first = `${period}-01`;
    const last = `${period}-${String(new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5)), 0)).getUTCDate()).padStart(2, '0')}`;
    const spans = (await this.mdm.parentOwnershipSpans()).filter((s) => s.role === '主运营' && s.validFrom <= last && (!s.validTo || s.validTo >= first));
    const names = await this.org.employeeNames([...new Set(spans.map((s) => s.employeeId))]);
    const confirmed = await this.db.query<{ parentAsin: string; n: number; onTime: number }>(
      `SELECT parent_asin AS "parentAsin", count(*)::int AS n, count(*) FILTER (WHERE decided_at - created_at <= interval '3 days')::int AS "onTime"
         FROM l2_forecast.replenishments WHERE status IN ('confirmed', 'dismissed') AND to_char(decided_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM') = $1 GROUP BY 1`,
      [period],
    );
    const by = new Map<string, { pairs: { pred: number; act: number }[]; bias: number[]; n: number; onTime: number }>();
    for (const s of spans) {
      const emp = names.get(s.employeeId)?.empNo;
      if (!emp) continue;
      const x = by.get(emp) ?? { pairs: [], bias: [], n: 0, onTime: 0 };
      const a = acc.rows.find((r) => r.parentAsin === s.parentAsin);
      if (a) {
        x.pairs.push({ pred: a.p50, act: a.actual });
        x.bias.push(a.bias);
      }
      const c = confirmed.find((r) => r.parentAsin === s.parentAsin);
      if (c) {
        x.n += c.n;
        x.onTime += c.onTime;
      }
      by.set(emp, x);
    }
    return [...by.entries()]
      .filter(([, x]) => x.pairs.length || x.n)
      .map(([subject, x]) => ({
        type: '预测',
        subject,
        metrics: {
          ...(x.pairs.length ? { 预测WAPE: wape(x.pairs) ?? 0, 预测偏差: x.bias.reduce((s, v) => s + v, 0) / x.bias.length } : {}),
          ...(x.n ? { 补货确认数: x.n, 补货确认及时率: x.onTime / x.n } : {}),
        },
      }));
  }

  /** S&OP：最新作业的下月 P50 与补货状态（父 ASIN → 摘要），供组合评审看板。 */
  async summary(): Promise<Map<string, { asOf: string; ym: string | null; p50: number | null; p10: number | null; p90: number | null; status: string; replenish: { qty: number; status: string } | null }>> {
    const id = await this.latestRunId();
    const out = new Map();
    if (id == null) return out;
    const d = await this.runDetail(SYSTEM, id);
    for (const r of d.results) {
      const f = r.forecast[0];
      const rp = d.replenishments.find((x) => x.parentAsin === r.parentAsin);
      out.set(r.parentAsin, {
        asOf: d.run!.asOf,
        ym: f?.ym ?? null,
        p50: r0(f?.p50),
        p10: r0(f?.p10),
        p90: r0(f?.p90),
        status: r.status,
        replenish: rp ? { qty: rp.finalQty ?? rp.suggestedQty, status: rp.status } : null,
      });
    }
    return out;
  }

  /** 是否有比最新作业更新的需求数据（待办“预测作业待运行”）。 */
  async runDue(): Promise<{ month: string; lastRunAsOf: string | null } | null> {
    const [m] = await this.dataMonths();
    if (!m) return null;
    const [r] = await this.db.query<{ asOf: string }>(`SELECT max(as_of) AS "asOf" FROM l2_forecast.runs`);
    return !r?.asOf || r.asOf < m ? { month: m, lastRunAsOf: r?.asOf ?? null } : null;
  }
}

function pct(x: number | null | undefined) {
  return x == null ? '—' : `${(x * 100).toFixed(1)}%`;
}
