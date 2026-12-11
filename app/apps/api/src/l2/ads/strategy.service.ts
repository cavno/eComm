import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { AuditService } from '../../platform/audit/audit.service';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser } from '../../platform/identity/permissions';
import { round2 } from '../../platform/ingest/normalize';
import { MdmService } from '../../platform/mdm/mdm.service';
import { MetricsService } from '../../platform/metrics/metrics.service';
import { SalesService } from '../sales/sales.service';
import { AdsService, PARENT_SQL } from './ads.service';
import { AdPolicyRegistry } from './policy.registry';
import { AD_STRATEGY, AdStrategyParams, BOOKS, Book, CABINS, DEFAULT_AD_STRATEGY, Pack, PackCode, PACK_NAMES, bidMultiplier, cabinOf, targetAcos } from './strategy.config';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD_RE = /^\d{4}-\d{2}$/;
const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const prevMonth = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};
const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`;
/** 周成交单位数少于此值的周不参与改价判断（均价噪声太大） */
const MIN_WEEK_UNITS = 20;

/**
 * 改价检测（数据准入）：同一 MSKU 全部广告活动按 7 天一段（自窗口末日向前）汇总成交均价，
 * 最高周比最低周高出阈值视为窗口内改过价。按日判断会把件数少的日子的随机波动误判为改价。
 */
export function priceShift(rows: { day: string; sales: number; units: number }[], to: string, threshold: number) {
  const end = Date.parse(`${to}T00:00:00Z`);
  const weeks = new Map<number, { sales: number; units: number }>();
  for (const r of rows) {
    const w = Math.floor((end - Date.parse(`${r.day}T00:00:00Z`)) / (7 * 86_400_000));
    const x = weeks.get(w) ?? { sales: 0, units: 0 };
    x.sales += r.sales;
    x.units += r.units;
    weeks.set(w, x);
  }
  const ws = [...weeks.entries()].filter(([, x]) => x.units >= MIN_WEEK_UNITS).sort((a, b) => b[0] - a[0]).map(([w, x]) => ({ week: w, asp: x.sales / x.units }));
  if (ws.length < 2) return null;
  const hi = Math.max(...ws.map((w) => w.asp));
  const lo = Math.min(...ws.map((w) => w.asp));
  const change = hi / lo - 1;
  return change > threshold ? { change, weeks: ws } : null;
}

export type DiagStatus = 'iid_fail' | 'insufficient' | 'breaker' | 'wait' | 'no_target' | 'adjust' | 'hold';
export const DIAG_STATUS_NAMES: Record<DiagStatus, string> = {
  iid_fail: '数据不可用',
  insufficient: '样本不足',
  breaker: '熔断',
  wait: '未到优化周期',
  no_target: '缺目标 ACOS',
  adjust: '建议调价',
  hold: '保持',
};

interface DayRow {
  shop: string;
  campaign: string;
  msku: string;
  parentAsin: string;
  day: string;
  clicks: number;
  orders: number;
  spend: number;
  sales: number;
  units: number;
}

export interface Stage {
  stage: string;
  level: 'ok' | 'warn' | 'bad';
  text: string;
}

export interface Diagnosis {
  subjectKey: string;
  campaign: string;
  msku: string;
  cabin: string | null;
  parentAsin: string;
  parentName: string;
  role: string | null;
  pack: PackCode;
  packName: string;
  window: { from: string; to: string };
  clicks: number;
  orders: number;
  spend: number;
  sales: number;
  cvr: number | null;
  parentCvr: number | null;
  cpc: number | null;
  acos: number | null;
  targetAcos: number | null;
  breakEvenAcos: number | null;
  status: DiagStatus;
  statusName: string;
  stages: Stage[];
  action: string | null;
  multiplier: number | null;
  newCpc: number | null;
  lastOptimization: { asOf: string; action: string; status: string } | null;
}

/**
 * 广告策略包与诊断（D4）：按组合角色选用保守 / 敏捷策略包，按课程优先级诊断每个 广告活动 × MSKU：
 * ① 数据准入（排除近 N 天、跨大促、改价）→ ② 大数定律（含零订单 3/n 法则）→ ③ 熔断器 → ④ 优化节奏 →
 * ⑤ 财务判定（实际 vs 目标 / 盈亏平衡 ACOS）→ ⑥ 批量阻尼调价（护栏夹住）。前三步任一不过，不给调价建议。
 */
@Injectable()
export class AdStrategyService {
  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService,
    private readonly ads: AdsService,
    private readonly sales: SalesService,
    private readonly metrics: MetricsService,
    private readonly mdm: MdmService,
    private readonly policy: AdPolicyRegistry,
    private readonly audit: AuditService,
  ) {}

  async spec(on: string): Promise<{ params: AdStrategyParams; versionId: number | null; source: string }> {
    const [v] = await this.config.resolveAll<AdStrategyParams>(AD_STRATEGY, on);
    return v ? { params: v.params, versionId: v.versionId, source: `${v.schemeCode} v${v.versionNo}` } : { params: DEFAULT_AD_STRATEGY, versionId: null, source: '内置默认' };
  }

  async maxDay(): Promise<string | null> {
    return (await this.db.query<{ d: string | null }>(`SELECT max(day)::text AS d FROM l2_ads.ad_daily WHERE active`))[0]?.d ?? null;
  }

  private async resolveAsOf(asOf?: string) {
    const max = await this.maxDay();
    if (!max) throw new BadRequestException('尚未导入广告日报');
    const d = asOf && DATE_RE.test(asOf) ? asOf : max;
    if (d > max) throw new BadRequestException(`广告日报只到 ${max}`);
    return d;
  }

  /**
   * 广告前毛利率 m（父 ASIN）：取诊断月之前最近一个有销售明细的完整月，m = (毛利 + 广告费) ÷ 销售额。
   * 目标 ACOS 区间 [m·b, m] 由它决定；没有销售明细时无法给目标。
   */
  private async margins(asOf: string): Promise<{ period: string | null; m: Map<string, number> }> {
    const periods = (await this.sales.periods()).filter((p) => p < asOf.slice(0, 7)).sort();
    const p = periods.pop() ?? null;
    if (!p) return { period: null, m: new Map() };
    const cal = await this.metrics.factCaliber();
    const facts = await this.sales.parentMonth([p], [cal.sales, cal.gross, cal.ad]);
    const m = new Map<string, number>();
    for (const f of facts) {
      const s = f.values[cal.sales];
      if (s > 0) m.set(f.parentAsin, (f.values[cal.gross] + Math.abs(f.values[cal.ad])) / s);
    }
    return { period: p, m };
  }

  /** 各父 ASIN 当前适用的策略包、目标 ACOS 区间与三本账配比。 */
  async packs(user: AuthUser, asOf?: string) {
    const day = await this.resolveAsOf(asOf);
    const period = day.slice(0, 7);
    const { params, source } = await this.spec(day);
    const [roles, budgets, margins, parents, visible] = await Promise.all([
      this.policy.roles(period),
      this.policy.budgets(period),
      this.margins(day),
      this.mdm.parentList(),
      this.ads.visibleParents(user, period),
    ]);
    const rows = parents
      .filter((p) => !visible || visible.has(p.asin))
      .map((p) => {
        const role = roles.get(p.asin) ?? null;
        const pack = (role && params.role_pack[role]) || 'conservative';
        const m = margins.m.get(p.asin);
        const band = m != null && m > 0 && role ? targetAcos(m, params.target_acos.elasticity, params.target_acos.anchors[role] ?? 0.4) : null;
        return {
          parentAsin: p.asin,
          name: p.name,
          category: p.category,
          role,
          pack,
          packName: PACK_NAMES[pack],
          margin: m ?? null,
          band,
          books: role === '发射' ? null : (role && params.book_ratios[role]) || null,
          budget: budgets.get(p.asin) ?? null,
        };
      });
    return { asOf: day, source, marginPeriod: margins.period, params, cabins: CABINS, rows };
  }

  private async dayRows(from: string, to: string): Promise<DayRow[]> {
    return this.db.query<DayRow>(
      `SELECT a.shop, a.campaign, a.msku, ${PARENT_SQL} AS "parentAsin", a.day::text AS day,
              a.clicks::float8 AS clicks, a.ad_orders::float8 AS orders, a.spend::float8 AS spend, a.ad_sales::float8 AS sales, a.ad_units::float8 AS units
         FROM l2_ads.ad_daily a WHERE a.active AND a.day BETWEEN $1 AND $2 ORDER BY a.day`,
      [from, to],
    );
  }

  /** 诊断全部可见的 广告活动 × MSKU。 */
  async diagnose(user: AuthUser, asOf?: string): Promise<{ asOf: string; source: string; dataTo: string; marginPeriod: string | null; rows: Diagnosis[]; counts: Record<string, number> }> {
    const day = await this.resolveAsOf(asOf);
    const period = day.slice(0, 7);
    const { params, source } = await this.spec(day);
    const dataTo = addDays(day, -params.iid.exclude_recent_days);
    const maxWindow = Math.max(...Object.values(params.packs).map((p) => p.window_days));
    const [rows, roles, margins, parents, visible] = await Promise.all([
      this.dayRows(addDays(dataTo, 1 - maxWindow), dataTo),
      this.policy.roles(period),
      this.margins(day),
      this.mdm.parentList(),
      this.ads.visibleParents(user, period),
    ]);
    const names = new Map(parents.map((p) => [p.asin, p.name]));
    const last = new Map(
      (
        await this.db.query<{ subjectKey: string; asOf: string; action: string; status: string }>(
          `SELECT DISTINCT ON (subject_key) subject_key AS "subjectKey", as_of::text AS "asOf", action, status FROM l2_ads.optimizations
            WHERE as_of <= $1 ORDER BY subject_key, as_of DESC, id DESC`,
          [day],
        )
      ).map((r) => [r.subjectKey, r]),
    );
    const lastExecuted = new Map(
      (
        await this.db.query<{ subjectKey: string; asOf: string }>(
          `SELECT subject_key AS "subjectKey", max(as_of)::text AS "asOf" FROM l2_ads.optimizations WHERE status = 'executed' AND as_of <= $1 GROUP BY 1`,
          [day],
        )
      ).map((r) => [r.subjectKey, r.asOf]),
    );
    const packOf = (asin: string) => {
      const role = roles.get(asin) ?? null;
      const code: PackCode = (role && params.role_pack[role]) || 'conservative';
      return { role, code, pack: params.packs[code] };
    };
    // 按对象分组；每个父 ASIN 的窗口由其策略包决定，父 ASIN 基准 CVR 在同一窗口内计算
    const bySubject = new Map<string, DayRow[]>();
    const byMsku = new Map<string, DayRow[]>();
    const parentAgg = new Map<string, { clicks: number; orders: number }>();
    for (const r of rows) {
      if (!r.parentAsin || (visible && !visible.has(r.parentAsin))) continue;
      const { pack } = packOf(r.parentAsin);
      if (r.day < addDays(dataTo, 1 - pack.window_days)) continue;
      const k = `${r.shop}|${r.campaign}|${r.msku}`;
      bySubject.set(k, [...(bySubject.get(k) ?? []), r]);
      byMsku.set(`${r.shop}|${r.msku}`, [...(byMsku.get(`${r.shop}|${r.msku}`) ?? []), r]);
      const p = parentAgg.get(r.parentAsin) ?? { clicks: 0, orders: 0 };
      p.clicks += r.clicks;
      p.orders += r.orders;
      parentAgg.set(r.parentAsin, p);
    }
    const season = params.season[String(Number(day.slice(5, 7)))] ?? 1;
    const out: Diagnosis[] = [];
    for (const [key, ds] of bySubject) {
      const f = ds[0];
      const { role, code, pack } = packOf(f.parentAsin);
      const from = addDays(dataTo, 1 - pack.window_days);
      const sum = (k: 'clicks' | 'orders' | 'spend' | 'sales' | 'units') => ds.reduce((s, d) => s + d[k], 0);
      const [clicks, orders, spend, sales] = [sum('clicks'), sum('orders'), sum('spend'), sum('sales')];
      const pa = parentAgg.get(f.parentAsin)!;
      const cvr = clicks ? orders / clicks : null;
      const parentCvr = pa.clicks ? pa.orders / pa.clicks : null;
      const cpc = clicks ? spend / clicks : null;
      const acos = sales ? spend / sales : null;
      const m = margins.m.get(f.parentAsin);
      const band = m != null && m > 0 && role ? targetAcos(m, params.target_acos.elasticity, params.target_acos.anchors[role] ?? 0.4) : null;
      const d: Diagnosis = {
        subjectKey: key,
        campaign: f.campaign,
        msku: f.msku,
        cabin: cabinOf(f.campaign),
        parentAsin: f.parentAsin,
        parentName: names.get(f.parentAsin) ?? f.parentAsin,
        role,
        pack: code,
        packName: PACK_NAMES[code],
        window: { from, to: dataTo },
        clicks,
        orders,
        spend: round2(spend),
        sales: round2(sales),
        cvr,
        parentCvr,
        cpc,
        acos,
        targetAcos: band?.target ?? null,
        breakEvenAcos: m ?? null,
        status: 'hold',
        statusName: '',
        stages: [],
        action: null,
        multiplier: null,
        newCpc: null,
        lastOptimization: last.get(key) ?? null,
      };
      this.evaluate(d, ds, byMsku.get(`${f.shop}|${f.msku}`) ?? ds, pack, params, season, lastExecuted.get(key) ?? null, day);
      d.statusName = DIAG_STATUS_NAMES[d.status];
      out.push(d);
    }
    out.sort((a, b) => a.parentAsin.localeCompare(b.parentAsin) || a.campaign.localeCompare(b.campaign) || a.msku.localeCompare(b.msku));
    const counts: Record<string, number> = {};
    for (const d of out) counts[d.status] = (counts[d.status] ?? 0) + 1;
    return { asOf: day, source, dataTo, marginPeriod: margins.period, rows: out, counts };
  }

  /** 按优先级逐步诊断；任一前置步骤不过即停止。 */
  private evaluate(d: Diagnosis, ds: DayRow[], mskuRows: DayRow[], pack: Pack, params: AdStrategyParams, season: number, lastExec: string | null, asOf: string) {
    const st = d.stages;
    // ① 数据准入
    const promos = params.promo_periods.filter((p) => p.from <= d.window.to && p.to >= d.window.from);
    const iidBad: string[] = [];
    if (promos.length) iidBad.push(`窗口跨大促（${promos.map((p) => `${p.name} ${p.from}~${p.to}`).join('、')}），大促期点击与平日不是同一个分布`);
    const shift = priceShift(mskuRows.filter((x) => x.day >= d.window.from), d.window.to, params.iid.price_change);
    if (shift) iidBad.push(`窗口内售价变动：MSKU 周成交均价 ${shift.weeks.map((w) => w.asp.toFixed(2)).join(' / ')}，最高比最低高 ${pct(shift.change)}（> ${pct(params.iid.price_change, 0)}）`);
    if (iidBad.length) {
      st.push({ stage: '① 数据准入', level: 'bad', text: `${iidBad.join('；')}。剔除相应区段或换窗口后再诊断。` });
      d.status = 'iid_fail';
      return;
    }
    st.push({ stage: '① 数据准入', level: 'ok', text: `窗口 ${d.window.from} ~ ${d.window.to}（已排除近 ${params.iid.exclude_recent_days} 天），同价、未跨大促。` });
    // ② 大数定律
    if (d.clicks < pack.min_clicks) {
      let text = `点击 ${d.clicks} < ${pack.min_clicks}（${d.packName}策略包），现在的 CVR 是噪声，不按它调价；要降方差只能加流量。`;
      if (d.orders === 0 && d.clicks > 0 && d.cpc != null && d.targetAcos != null) {
        const ub = Math.min(1, 3 / d.clicks);
        const aov = this.aov(ds);
        if (aov) {
          const maxCpc = d.targetAcos * aov * ub;
          text += ` 零订单 3/n 法则：CVR 95% 上界约 ${pct(ub)}，按目标 ACOS 可承受 CPC ≤ ${maxCpc.toFixed(2)}${d.cpc > maxCpc ? `，已低于当前 CPC ${d.cpc.toFixed(2)} → 降价（单次 ≤ ${pct(pack.step, 0)}）或否定` : '，暂可观察'}。`;
          if (d.cpc > maxCpc) {
            d.action = '降价';
            d.multiplier = 1 - pack.step;
            d.newCpc = d.cpc * d.multiplier;
          }
        }
      }
      st.push({ stage: '② 大数定律', level: d.action ? 'bad' : 'warn', text });
      d.status = 'insufficient';
      return;
    }
    st.push({ stage: '② 大数定律', level: 'ok', text: `点击 ${d.clicks} ≥ ${pack.min_clicks}。` });
    // ③ 熔断器
    if (d.clicks >= params.breaker.min_clicks && d.cvr != null && d.parentCvr != null && d.cvr < d.parentCvr * params.breaker.cvr_ratio) {
      st.push({
        stage: '③ 熔断器',
        level: 'bad',
        text: `点击已充足（${d.clicks} ≥ ${params.breaker.min_clicks}）而 CVR ${pct(d.cvr)} 只有父 ASIN 基准 ${pct(d.parentCvr)} 的 ${pct(d.cvr / d.parentCvr, 0)}（< ${pct(params.breaker.cvr_ratio, 0)}）：广告救不了它。停止加价，去改主图 / 价格 / 评价，或换词换品。`,
      });
      d.status = 'breaker';
      d.action = '暂停加价，转 Listing 诊断';
      return;
    }
    st.push({ stage: '③ 熔断器', level: 'ok', text: d.parentCvr != null && d.cvr != null ? `CVR ${pct(d.cvr)}，父 ASIN 基准 ${pct(d.parentCvr)}。` : '无基准 CVR。' });
    // ④ 节奏
    if (lastExec) {
      const days = Math.round((Date.parse(asOf) - Date.parse(lastExec)) / 86_400_000);
      if (days < pack.cadence_days) {
        st.push({ stage: '④ 优化节奏', level: 'warn', text: `距上次已执行的优化（${lastExec}）${days} 天 < ${pack.cadence_days} 天：常规优化是重新校准 CVR，高频调整只是在对噪声反应。` });
        d.status = 'wait';
        return;
      }
    }
    st.push({ stage: '④ 优化节奏', level: 'ok', text: lastExec ? `上次已执行的优化 ${lastExec}。` : '无优化记录。' });
    // ⑤ 财务判定
    if (d.targetAcos == null || d.breakEvenAcos == null) {
      st.push({ stage: '⑤ 财务判定', level: 'warn', text: d.role ? '缺少上月销售明细，无法计算广告前毛利率与目标 ACOS。' : '父 ASIN 尚无组合角色，无法取目标 ACOS 锚点（先在组合评审中确定角色）。' });
      d.status = 'no_target';
      return;
    }
    const band = `目标 ACOS ${pct(d.targetAcos)}（${d.role}，区间 ${pct(d.breakEvenAcos * params.target_acos.elasticity)} ~ ${pct(d.breakEvenAcos)}），盈亏平衡 ${pct(d.breakEvenAcos)}`;
    if (d.orders === 0 || d.acos == null) {
      st.push({ stage: '⑤ 财务判定', level: 'bad', text: `点击 ${d.clicks} 仍零订单。${band}。` });
      d.status = 'adjust';
      d.action = '降价';
      d.multiplier = 1 - pack.step;
      d.newCpc = d.cpc! * d.multiplier;
      st.push({ stage: '⑥ 调价', level: 'bad', text: `按护栏下调 ${pct(pack.step, 0)}；下个周期仍零订单则否定该投放。` });
      return;
    }
    const lv = d.acos <= d.targetAcos ? 'ok' : d.acos <= d.breakEvenAcos ? 'warn' : 'bad';
    st.push({
      stage: '⑤ 财务判定',
      level: lv,
      text: `实际 ACOS ${pct(d.acos)}，${band}：${lv === 'ok' ? '达标，可小步加价换量' : lv === 'warn' ? '吃利润但未亏，按 CVR 校准拉回目标' : '每单在亏，除非处于冲量 / 清库存阶段，否则必须降'}。`,
    });
    // ⑥ 批量阻尼调价
    const b = bidMultiplier(d.targetAcos, d.acos, d.clicks, pack, season);
    d.multiplier = b.multiplier;
    d.newCpc = d.cpc! * b.multiplier;
    const chg = b.multiplier - 1;
    if (Math.abs(chg) < 0.02) {
      d.status = 'hold';
      d.action = null;
      st.push({ stage: '⑥ 调价', level: 'ok', text: `调幅 ${pct(chg)}（< 2%），保持当前出价。` });
      return;
    }
    d.status = 'adjust';
    d.action = chg > 0 ? '加价' : '降价';
    st.push({
      stage: '⑥ 调价',
      level: chg > 0 ? 'ok' : 'warn',
      text: `调幅 = clamp(1 + (目标 ÷ 实际 − 1) × 置信 ${b.conf.toFixed(2)}, ${pack.multiplier.join(' ~ ')})${season !== 1 ? ` × 季节 ${season}` : ''} = ${b.raw.toFixed(3)}${b.clamped ? `，超出 ±${pct(pack.step, 0)} 护栏，本次按 ${pct(chg, 0)}` : ''}；CPC ${d.cpc!.toFixed(2)} → ${d.newCpc.toFixed(2)}。同一轮完成拓词、否定、调价。`,
    });
  }

  private aov(ds: DayRow[]) {
    const o = ds.reduce((s, d) => s + d.orders, 0);
    const s = ds.reduce((t, d) => t + d.sales, 0);
    if (o) return s / o;
    return null;
  }

  /** 记录优化动作（采纳 / 不采纳）：服务端按同一日期重算诊断，只能对有建议动作的对象记录。 */
  async record(user: AuthUser, b: { asOf: string; items: { subjectKey: string; executed: boolean; note?: string }[] }) {
    if (!b?.asOf || !DATE_RE.test(b.asOf)) throw new BadRequestException('asOf 应为 YYYY-MM-DD');
    if (!Array.isArray(b.items) || !b.items.length) throw new BadRequestException('请选择对象');
    const diag = await this.diagnose(user, b.asOf);
    const by = new Map(diag.rows.map((d) => [d.subjectKey, d]));
    const name = user.displayName || user.username;
    for (const it of b.items) {
      const d = by.get(it.subjectKey);
      if (!d) throw new ForbiddenException(`对象 ${it.subjectKey} 不存在或不在本人数据范围内`);
      if (!d.action) throw new BadRequestException(`${d.campaign} · ${d.msku} 当前为“${d.statusName}”，没有可执行的建议`);
      if (!it.executed && !it.note?.trim()) throw new BadRequestException('不执行需说明原因');
    }
    await this.db.tx(async (c) => {
      for (const it of b.items) {
        const d = by.get(it.subjectKey)!;
        await c.query(
          `INSERT INTO l2_ads.optimizations(subject_key, campaign, msku, parent_asin, as_of, pack, verdict, action, multiplier, cpc_before, cpc_after, diagnosis, status, note, decided_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
          [d.subjectKey, d.campaign, d.msku, d.parentAsin, diag.asOf, d.pack, d.status, d.action, d.multiplier, d.cpc, d.newCpc, JSON.stringify(d.stages), it.executed ? 'executed' : 'dismissed', it.note?.trim() || null, name],
        );
      }
    });
    await this.audit.record({ action: 'ads.optimization_recorded', actorId: user.id, actorName: user.username, objectType: 'ad_subject', objectId: b.items.map((i) => i.subjectKey).join(','), detail: { asOf: diag.asOf, n: b.items.length } });
    return { recorded: b.items.length };
  }

  async optimizations(user: AuthUser, limit = 200) {
    const day = (await this.maxDay()) ?? new Date().toISOString().slice(0, 10);
    const visible = await this.ads.visibleParents(user, day.slice(0, 7));
    const rows = await this.db.query<{ parentAsin: string | null } & Record<string, unknown>>(
      `SELECT id::int, subject_key AS "subjectKey", campaign, msku, parent_asin AS "parentAsin", as_of::text AS "asOf", pack, verdict, action, multiplier::float8,
              cpc_before::float8 AS "cpcBefore", cpc_after::float8 AS "cpcAfter", status, note, decided_by AS "decidedBy", decided_at AS "decidedAt"
         FROM l2_ads.optimizations ORDER BY decided_at DESC, id DESC LIMIT $1`,
      [limit],
    );
    return rows.filter((r) => !visible || (r.parentAsin && visible.has(r.parentAsin)));
  }

  /**
   * 老品三本账：本月广告预算（资源额度）× 角色配比 = 各账额度；按广告活动名中的舱位（C1–C6）归账统计花费。
   * 实际防御账占比偏离配比超过阈值、总花费超预算时告警。发射角色走新品三本账（信息 / 评论 / 排名）。
   */
  async books(user: AuthUser, period?: string) {
    const periods = await this.ads.periods();
    const p = period && PERIOD_RE.test(period) ? period : periods[0];
    if (!p) throw new BadRequestException('尚未导入广告日报');
    const { params, source } = await this.spec(`${p}-01`);
    const [roles, budgets, parents, visible] = await Promise.all([this.policy.roles(p), this.policy.budgets(p), this.mdm.parentList(), this.ads.visibleParents(user, p)]);
    const spend = await this.db.query<{ parentAsin: string; campaign: string; spend: number }>(
      `SELECT x.parent AS "parentAsin", x.campaign, sum(x.spend)::float8 AS spend
         FROM (SELECT ${PARENT_SQL} AS parent, a.campaign, a.spend FROM l2_ads.ad_daily a WHERE a.active AND a.period = $1) x
        WHERE x.parent <> '' GROUP BY 1, 2`,
      [p],
    );
    const rows = parents
      .filter((par) => !visible || visible.has(par.asin))
      .map((par) => {
        const role = roles.get(par.asin) ?? null;
        const budget = budgets.get(par.asin) ?? null;
        const camp = spend.filter((s) => s.parentAsin === par.asin);
        const total = camp.reduce((t, s) => t + s.spend, 0);
        const byBook: Record<string, number> = Object.fromEntries(BOOKS.map((b) => [b, 0]));
        let unclassified = 0;
        const campaigns = camp.map((s) => {
          const cabin = cabinOf(s.campaign);
          const book: Book | null = cabin ? params.cabin_book[cabin] ?? null : null;
          if (book) byBook[book] += s.spend;
          else unclassified += s.spend;
          return { campaign: s.campaign, cabin, book, spend: round2(s.spend) };
        });
        const ratios = role && role !== '发射' ? params.book_ratios[role] ?? null : null;
        const alerts: string[] = [];
        if (budget != null && total > budget) alerts.push(`花费 ${round2(total)} 超出本月广告预算 ${budget}（${pct(total / budget - 1)}）`);
        if (ratios && total > 0) {
          const share = byBook['防御'] / total;
          if (Math.abs(share - ratios['防御']) > params.book_deviation)
            alerts.push(`防御账占比 ${pct(share)}，配比 ${pct(ratios['防御'], 0)}，偏离超过 ${pct(params.book_deviation, 0)}${share < ratios['防御'] ? '（品牌词防守不足，C1 未投或投入过少）' : '（防御过度，可能在给自然流量付费）'}`);
        }
        if (unclassified > 0) alerts.push(`${round2(unclassified)} 元花费的广告活动名称中没有舱位（C1–C6），未能归账`);
        return {
          parentAsin: par.asin,
          name: par.name,
          role,
          budget,
          spend: round2(total),
          launch: role === '发射',
          books: BOOKS.map((b) => ({ book: b, ratio: ratios?.[b] ?? null, quota: ratios && budget != null ? round2(budget * ratios[b]) : null, spend: round2(byBook[b]), share: total ? byBook[b] / total : null })),
          unclassified: round2(unclassified),
          campaigns,
          alerts,
        };
      });
    return { period: p, periods, source, cabins: CABINS, cabinBook: params.cabin_book, rows };
  }

  /** 熔断待办：最新数据日的熔断对象（按父 ASIN 汇总）。 */
  async breakerTrips(user: AuthUser) {
    const max = await this.maxDay();
    if (!max) return { asOf: null, trips: [] as Diagnosis[] };
    const d = await this.diagnose(user, max);
    return { asOf: d.asOf, trips: d.rows.filter((r) => r.status === 'breaker') };
  }
}
