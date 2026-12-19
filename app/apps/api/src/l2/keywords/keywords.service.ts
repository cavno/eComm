import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { AuditService } from '../../platform/audit/audit.service';
import { ConfigRegistry } from '../../platform/config/config.registry';
import { ConfigService } from '../../platform/config/config.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser, hasPermission } from '../../platform/identity/permissions';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { MdmService } from '../../platform/mdm/mdm.service';
import { dlPrior, Prior } from '../../platform/stats/shrinkage';
import { AdsService } from '../ads/ads.service';
import { CABINS, DEFAULT_AD_STRATEGY } from '../ads/strategy.config';
import { AdStrategyService } from '../ads/strategy.service';
import { adsSearchTermImporter } from './keywords.api.importer';
import { searchTermImporter } from './keywords.importer';
import { abaImporter } from './aba.importer';
import {
  Action,
  ACTIONS,
  aggregate,
  classify,
  decide,
  DEFAULT_RULE_PACK,
  diff,
  DiffRow,
  INTENTS,
  Intent,
  KEYWORD_RULE_PACK,
  matchOf,
  normalizeTerm,
  pickPack,
  roots,
  RootStat,
  RulePack,
  SourceRow,
  tagsOf,
  TermAgg,
  validateRulePack,
} from './keywords.logic';

const PERIOD_RE = /^\d{4}-\d{2}$/;
const SYSTEM: AuthUser = { id: '00000000-0000-0000-0000-000000000000', username: 'system', displayName: '系统', roles: [], permissions: ['*'] };
const ymAdd = (ym: string, k: number) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + k, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const lastDay = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
const r4 = (x: number | null) => (x == null ? null : Math.round(x * 1e4) / 1e4);
const pct = (x: number | null | undefined) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);

export interface IntentPrior extends Prior {
  intent: string;
  name: string;
  terms: number;
  clicks: number;
  spend: number;
  sales: number;
  orders: number;
  source: string;
}
export interface ParentSummary {
  terms: number;
  clicks: number;
  spend: number;
  sales: number;
  orders: number;
  acos: number | null;
  nonBrandAcos: number | null;
  actions: Partial<Record<Action, number>>;
  pending: number;
}
interface PRow extends SourceRow {
  parentAsin: string;
}

/**
 * L2 流量与关键词（PRD v2.0 D3）：搜索词报告导入器；规则包配置（keyword_rule_pack，按父 ASIN / 品类选用）；
 * 批处理作业逐父 ASIN 聚合去重 → 意图路由 → 按意图做收缩估计（平台统计服务）→ 逐词决策（出价阻尼与护栏沿用广告策略包，目标 ACOS 取组合角色）
 * → N-Gram 词根 → 跨期 Diff；可执行建议由广告 / 运营审核，通过的导出亚马逊 Bulk 表（含否定实体）。
 */
@Injectable()
export class KeywordsService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly configTypes: ConfigRegistry,
    private readonly config: ConfigService,
    private readonly mdm: MdmService,
    private readonly ads: AdsService,
    private readonly strategy: AdStrategyService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.ingest.register(searchTermImporter);
    this.ingest.register(adsSearchTermImporter);
    this.ingest.register(abaImporter);
    this.configTypes.register({
      code: KEYWORD_RULE_PACK,
      name: '关键词规则包',
      module: 'l2.keywords',
      description: '按父 ASIN / 品类适用的类目词库：品牌 / 竞品 / 礼物 / 适龄 / 属性词、前置否定库、多标签打标正则、阈值（晋升、零单止损、词根否定、成熟点击）、季节模式与日历、Bulk 币种汇率',
      lockByPeriod: false,
      validate: validateRulePack,
    });
  }

  async periods(): Promise<string[]> {
    return (await this.db.query<{ period: string }>(`SELECT DISTINCT period FROM l2_keywords.search_terms WHERE active ORDER BY period DESC`)).map((r) => r.period);
  }

  /** 当日生效的规则包（含引用名）。 */
  async packs(on: string) {
    const vs = await this.config.resolveAll<RulePack>(KEYWORD_RULE_PACK, on);
    return vs.map((v) => ({ ref: `${v.schemeCode} v${v.versionNo}`, versionId: v.versionId, params: v.params }));
  }

  /** 各父 ASIN 当前选用的规则包（查看用）。 */
  async packAssignments(user: AuthUser) {
    const [period] = await this.periods();
    const on = period ? lastDay(period) : new Date().toISOString().slice(0, 10);
    const [packs, parents, visible] = await Promise.all([this.packs(on), this.mdm.parentList(), period ? this.ads.visibleParents(user, period) : Promise.resolve(null)]);
    return {
      on,
      packs: packs.map((p) => ({ ref: p.ref, name: p.params.name, scope: p.params.scope, counts: { brand: p.params.brand_words.length, competitor: p.params.competitor_words.length, preNeg: Object.values(p.params.pre_negatives).reduce((s, g) => s + g.words.length, 0), taxonomy: p.params.taxonomy.length } })),
      parents: parents
        .filter((p) => !visible || visible.has(p.asin))
        .map((p) => {
          const k = pickPack(packs, p.asin, p.category);
          return { parentAsin: p.asin, name: p.name, category: p.category, packRef: k?.ref ?? '内置缺省', packName: k?.params.name ?? DEFAULT_RULE_PACK.name };
        }),
    };
  }

  private async rows(period: string): Promise<PRow[]> {
    return this.db.query<PRow>(
      `SELECT coalesce(nullif(a.parent_asin, ''),
                (SELECT l.parent_asin FROM platform_mdm.listings l WHERE a.msku <> '' AND l.msku = a.msku ORDER BY (l.shop_code = a.shop) DESC LIMIT 1), '') AS "parentAsin",
              a.campaign, a.ad_group AS "adGroup", a.targeting, a.match_type AS "matchType", a.search_term AS "searchTerm",
              a.impressions::float8 AS impressions, a.clicks::float8 AS clicks, a.spend::float8 AS spend, a.sales::float8 AS sales, a.orders::float8 AS orders
         FROM l2_keywords.search_terms a WHERE a.active AND a.period = $1`,
      [period],
    );
  }

  /** 运行批处理作业：一个自然月的搜索词报告，全部父 ASIN。 */
  async run(user: AuthUser, params: { period?: string } = {}) {
    const started = Date.now();
    const periods = await this.periods();
    if (!periods.length) throw new BadRequestException('尚未导入搜索词报告');
    const period = params.period ?? periods[0];
    if (!PERIOD_RE.test(period) || !periods.includes(period)) throw new BadRequestException(`没有 ${period} 的搜索词报告`);
    const on = lastDay(period);
    const prevPeriod = ymAdd(period, -1);
    const [packs, parents, cur, prev] = await Promise.all([this.packs(on), this.mdm.parentList(), this.rows(period), periods.includes(prevPeriod) ? this.rows(prevPeriod) : Promise.resolve([])]);

    // 目标 ACOS 与策略包：广告策略（组合角色 → 目标区间 / 保守或敏捷）
    let strat: Awaited<ReturnType<AdStrategyService['packs']>> | null = null;
    const notesAll: string[] = [];
    try {
      const max = await this.strategy.maxDay();
      if (max) strat = await this.strategy.packs(SYSTEM, max < on ? max : on);
    } catch (e) {
      notesAll.push(`广告策略不可用：${(e as Error).message}`);
    }
    const stratParams = strat?.params ?? DEFAULT_AD_STRATEGY;
    const stratRow = new Map((strat?.rows ?? []).map((r) => [r.parentAsin, r]));

    const byParent = new Map<string, PRow[]>();
    let unmatched = 0;
    for (const r of cur) {
      if (!r.parentAsin) {
        unmatched++;
        continue;
      }
      (byParent.get(r.parentAsin) ?? byParent.set(r.parentAsin, []).get(r.parentAsin)!).push(r);
    }
    if (unmatched) notesAll.push(`${unmatched} 行搜索词无法归到父 ASIN（MSKU 未在 Listing 主数据中），未参与`);
    const prevBy = new Map<string, PRow[]>();
    for (const r of prev) if (r.parentAsin) (prevBy.get(r.parentAsin) ?? prevBy.set(r.parentAsin, []).get(r.parentAsin)!).push(r);

    const month = String(Number(period.slice(5)));
    const parentRows: unknown[] = [];
    const termRows: Record<string, unknown>[] = [];
    const stats = { parents: 0, terms: 0, pending: 0, actions: {} as Partial<Record<Action, number>>, rows: cur.length, unmatched };

    for (const p of parents) {
      const rows = byParent.get(p.asin);
      if (!rows?.length) continue;
      const picked = pickPack(packs, p.asin, p.category);
      const pack = picked?.params ?? DEFAULT_RULE_PACK;
      const packRef = picked?.ref ?? '内置缺省';
      const th = pack.thresholds;
      const modeCode = pack.season_calendar[month] ?? 'off';
      const mode = pack.season_modes[modeCode];
      const sr = stratRow.get(p.asin);
      const notes: string[] = [];
      let base: number;
      let targetSource: string;
      if (th.target_acos != null) {
        base = th.target_acos;
        targetSource = `规则包固定 ${pct(base)}`;
      } else if (sr?.band) {
        base = sr.band.target;
        targetSource = `广告策略：${sr.role} 角色目标 ${pct(base)}（区间 ${pct(sr.band.lo)}–${pct(sr.band.hi)}）`;
      } else {
        base = 0.25;
        targetSource = '内置 25%（无组合角色或广告前毛利率）';
        notes.push('没有组合角色或广告前毛利率，目标 ACOS 用内置 25%');
      }
      const T = base * mode.acos;
      const adPackCode = sr?.pack ?? 'conservative';
      const adPack = stratParams.packs[adPackCode];
      if (!picked) notes.push('没有适用的规则包，按内置通用规则（只有通用前置否定，其余按核心泛词）');

      const agg = aggregate(rows, pack);
      const cls = new Map(agg.map((t) => [t.term, classify(t.term, pack)]));
      const parentPrior = dlPrior(agg.map((t) => ({ x: t.orders, n: t.clicks })), { minN: th.prior_min_clicks, minK: th.prior_min_terms });
      const priors = new Map<string, IntentPrior>();
      for (const intent of Object.keys(INTENTS) as Intent[]) {
        if (intent === 'root') continue;
        const ts = agg.filter((t) => cls.get(t.term)!.intent === intent);
        if (!ts.length) continue;
        const pr = dlPrior(ts.map((t) => ({ x: t.orders, n: t.clicks })), { minN: th.prior_min_clicks, minK: th.prior_min_terms });
        const use: Prior = pr.method === 'dl' ? pr : { ...pr, mu: parentPrior.mu, nu: 40 };
        priors.set(intent, {
          ...use,
          intent,
          name: INTENTS[intent],
          terms: ts.length,
          clicks: ts.reduce((s, t) => s + t.clicks, 0),
          spend: ts.reduce((s, t) => s + t.spend, 0),
          sales: ts.reduce((s, t) => s + t.sales, 0),
          orders: ts.reduce((s, t) => s + t.orders, 0),
          source: pr.method === 'dl' ? `DL 估计（${pr.k} 个词）` : `词数不足（${pr.k} < ${th.prior_min_terms}），借用父 ASIN 合并 CVR`,
        });
      }
      const aov = agg.reduce((s, t) => s + t.sales, 0) / Math.max(1, agg.reduce((s, t) => s + t.orders, 0));
      const compiled = pack.taxonomy.map((t) => new RegExp(t.pattern, 'i'));
      const actions: Partial<Record<Action, number>> = {};
      let pending = 0;
      for (const t of agg) {
        const pr = priors.get(cls.get(t.term)!.intent)!;
        const d = decide(t, { pack, prior: pr, target: T, mode, adPack, aov });
        actions[d.action] = (actions[d.action] ?? 0) + 1;
        if (d.action !== 'HOLD') pending++;
        termRows.push(this.termRow(p.asin, t, d.intent, tagsOf(t.term, pack, compiled), d));
      }
      const rs = roots(agg, pack, T, mode, parentPrior.mu);
      for (const r of rs.filter((x) => x.verdict === 'neg')) {
        actions.ROOT_NEG = (actions.ROOT_NEG ?? 0) + 1;
        pending++;
        termRows.push(this.rootRow(p.asin, r, rows));
      }
      const prevRows = prevBy.get(p.asin);
      const df: DiffRow[] = prevRows?.length ? diff(agg, aggregate(prevRows, pack), th.degrade_spend) : [];
      if (!prevRows?.length) notes.push(`${prevPeriod} 没有搜索词报告，跳过跨期 Diff`);
      const brandTerms = agg.filter((t) => cls.get(t.term)!.intent === 'brand');
      const sum = (ts: TermAgg[], k: 'spend' | 'sales') => ts.reduce((s, t) => s + t[k], 0);
      const nb = agg.filter((t) => cls.get(t.term)!.intent !== 'brand');
      const summary: ParentSummary = {
        terms: agg.length,
        clicks: agg.reduce((s, t) => s + t.clicks, 0),
        spend: sum(agg, 'spend'),
        sales: sum(agg, 'sales'),
        orders: agg.reduce((s, t) => s + t.orders, 0),
        acos: sum(agg, 'sales') > 0 ? sum(agg, 'spend') / sum(agg, 'sales') : null,
        nonBrandAcos: sum(nb, 'sales') > 0 ? sum(nb, 'spend') / sum(nb, 'sales') : null,
        actions,
        pending,
      };
      if (brandTerms.length === 0 && pack.brand_words.length) notes.push('本期没有品牌词流量');
      parentRows.push({
        parent_asin: p.asin,
        pack_ref: packRef,
        pack,
        target_acos: T,
        target_source: `${targetSource}${mode.acos !== 1 ? ` × ${mode.name} ${mode.acos}` : ''}`,
        season_mode: modeCode,
        ad_pack: adPackCode,
        priors: [...priors.values()],
        summary,
        roots: rs.slice(0, 60),
        diff: df,
        notes,
      });
      stats.parents++;
      stats.terms += agg.length;
      stats.pending += pending;
      for (const [k, v] of Object.entries(actions)) stats.actions[k as Action] = (stats.actions[k as Action] ?? 0) + v;
    }
    if (!stats.parents) throw new BadRequestException(`${period} 的搜索词都无法归到父 ASIN`);

    const runId = await this.db.tx(async (c) => {
      const {
        rows: [r],
      } = await c.query<{ id: string }>(`INSERT INTO l2_keywords.runs(period, stats, created_by, duration_ms) VALUES ($1, $2, $3, $4) RETURNING id`, [
        period,
        JSON.stringify({ ...stats, notes: notesAll }),
        user.displayName,
        0,
      ]);
      const id = Number(r.id);
      await c.query(
        `INSERT INTO l2_keywords.run_parents(run_id, parent_asin, pack_ref, pack, target_acos, target_source, season_mode, ad_pack, priors, summary, roots, diff, notes)
         SELECT $1, x.parent_asin, x.pack_ref, x.pack, x.target_acos, x.target_source, x.season_mode, x.ad_pack, x.priors, x.summary, x.roots, x.diff, x.notes
           FROM jsonb_to_recordset($2::jsonb) AS x(parent_asin text, pack_ref text, pack jsonb, target_acos numeric, target_source text, season_mode text, ad_pack text,
                                                 priors jsonb, summary jsonb, roots jsonb, diff jsonb, notes text[])`,
        [id, JSON.stringify(parentRows)],
      );
      for (let i = 0; i < termRows.length; i += 2000) {
        await c.query(
          `INSERT INTO l2_keywords.run_terms(run_id, parent_asin, term, display, intent, tags, impressions, clicks, spend, sales, orders, scvr, wlo, whi, acos_s, cpc,
                                            action, cabin, match_type, neg_text, bid, multiplier, reasons, flags, sources, isolate, status)
           SELECT $1, x.parent_asin, x.term, x.display, x.intent, x.tags, x.impressions, x.clicks, x.spend, x.sales, x.orders, x.scvr, x.wlo, x.whi, x.acos_s, x.cpc,
                  x.action, x.cabin, x.match_type, x.neg_text, x.bid, x.multiplier, x.reasons, x.flags, x.sources, x.isolate, x.status
             FROM jsonb_to_recordset($2::jsonb) AS x(parent_asin text, term text, display text, intent text, tags jsonb, impressions numeric, clicks numeric, spend numeric,
                  sales numeric, orders numeric, scvr numeric, wlo numeric, whi numeric, acos_s numeric, cpc numeric, action text, cabin text, match_type text, neg_text text, bid numeric,
                  multiplier numeric, reasons text[], flags text[], sources jsonb, isolate jsonb, status text)`,
          [id, JSON.stringify(termRows.slice(i, i + 2000))],
        );
      }
      const parentsDone = (parentRows as { parent_asin: string }[]).map((x) => x.parent_asin);
      const sup = await c.query(`UPDATE l2_keywords.run_terms SET status = 'superseded' WHERE status = 'pending' AND run_id < $1 AND parent_asin = ANY($2)`, [id, parentsDone]);
      await c.query(`UPDATE l2_keywords.runs SET duration_ms = $2, stats = stats || $3::jsonb WHERE id = $1`, [id, Date.now() - started, JSON.stringify({ superseded: sup.rowCount ?? 0 })]);
      return id;
    });
    await this.audit.record({ action: 'keywords.run', actorId: user.id, actorName: user.displayName, objectType: 'keyword_run', objectId: String(runId), detail: { period, ...stats } });
    return this.runDetail(user, runId);
  }

  private termRow(parent: string, t: TermAgg, intent: string, tags: unknown, d: ReturnType<typeof decide>) {
    return {
      parent_asin: parent,
      term: t.term,
      display: t.display,
      intent,
      tags,
      impressions: t.impressions,
      clicks: t.clicks,
      spend: t.spend,
      sales: t.sales,
      orders: t.orders,
      scvr: r4(d.scvr),
      wlo: r4(d.wlo),
      whi: r4(d.whi),
      acos_s: r4(d.acosS),
      cpc: r4(d.cpc),
      action: d.action,
      cabin: d.cabin,
      match_type: d.match,
      neg_text: d.preNeg?.word ?? null,
      bid: r4(d.bid),
      multiplier: r4(d.multiplier),
      reasons: d.reasons,
      flags: d.flags,
      sources: t.sources,
      isolate: d.isolate,
      status: d.action === 'HOLD' ? 'info' : 'pending',
    };
  }

  private rootRow(parent: string, r: RootStat, rows: PRow[]) {
    const campaigns = [...new Set(rows.map((x) => x.campaign))];
    return {
      parent_asin: parent,
      term: r.root,
      display: r.root,
      intent: 'root',
      tags: [],
      impressions: 0,
      clicks: r.clicks,
      spend: r.spend,
      sales: r.sales,
      orders: r.orders,
      scvr: null,
      wlo: null,
      whi: null,
      acos_s: null,
      cpc: r.clicks > 0 ? r4(r.spend / r.clicks) : null,
      action: 'ROOT_NEG',
      cabin: null,
      match_type: 'PHRASE',
      neg_text: r.root,
      bid: null,
      multiplier: null,
      reasons: [r.reason ?? ''],
      flags: [`${r.n}-Gram`, `${r.terms} 个词`],
      sources: campaigns.map((c) => ({ campaign: c, adGroup: '', targeting: '', matchType: '' })),
      isolate: [],
      status: 'pending',
    };
  }

  async runs() {
    return this.db.query(
      `SELECT id::int, period, stats, created_by AS "createdBy", created_at AS "createdAt", duration_ms AS "durationMs" FROM l2_keywords.runs ORDER BY id DESC LIMIT 50`,
    );
  }

  private async run0(id?: number) {
    const [r] = await this.db.query<{ id: number; period: string; stats: Record<string, unknown>; createdBy: string; createdAt: string; durationMs: number }>(
      `SELECT id::int, period, stats, created_by AS "createdBy", created_at AS "createdAt", duration_ms AS "durationMs" FROM l2_keywords.runs
        WHERE ($1::bigint IS NULL OR id = $1) ORDER BY id DESC LIMIT 1`,
      [id ?? null],
    );
    if (!r && id != null) throw new NotFoundException('批处理作业不存在');
    return r ?? null;
  }

  /** 作业详情：可见父 ASIN 的规则包、目标、季节、意图先验、汇总、词根与 Diff，以及待审 / 已审计数。 */
  async runDetail(user: AuthUser, id?: number) {
    const run = await this.run0(id);
    if (!run) return { run: null, parents: [], periods: await this.periods() };
    const visible = await this.ads.visibleParents(user, run.period);
    const ps = await this.db.query<{ parentAsin: string; name: string; category: string | null; buUnit: string | null; packRef: string; targetAcos: number; targetSource: string; seasonMode: string; adPack: string; priors: IntentPrior[]; summary: ParentSummary; roots: RootStat[]; diff: DiffRow[]; notes: string[]; status: Record<string, number> }>(
      `SELECT rp.parent_asin AS "parentAsin", p.name, p.category, p.bu_unit AS "buUnit", rp.pack_ref AS "packRef", rp.target_acos::float8 AS "targetAcos", rp.target_source AS "targetSource",
              rp.season_mode AS "seasonMode", rp.ad_pack AS "adPack", rp.priors, rp.summary, rp.roots, rp.diff, rp.notes,
              (SELECT coalesce(jsonb_object_agg(s.status, s.n), '{}') FROM (SELECT status, count(*)::int AS n FROM l2_keywords.run_terms t
                 WHERE t.run_id = rp.run_id AND t.parent_asin = rp.parent_asin GROUP BY status) s) AS status
         FROM l2_keywords.run_parents rp JOIN platform_mdm.parent_asins p ON p.asin = rp.parent_asin
        WHERE rp.run_id = $1 ORDER BY rp.parent_asin`,
      [run.id],
    );
    const season = Object.fromEntries(Object.entries(DEFAULT_RULE_PACK.season_modes).map(([k, v]) => [k, v.name]));
    return { run, periods: await this.periods(), seasonNames: season, cabins: CABINS, actions: ACTIONS, intents: INTENTS, parents: ps.filter((p) => !visible || visible.has(p.parentAsin)) };
  }

  private async assertVisible(user: AuthUser, period: string, parent: string) {
    const visible = await this.ads.visibleParents(user, period);
    if (visible && !visible.has(parent)) throw new ForbiddenException('该父 ASIN 不在你的数据范围内');
  }

  /** 逐词结果（分页 + 筛选）。 */
  async terms(user: AuthUser, id: number, q: { parent: string; action?: string; intent?: string; status?: string; q?: string; limit?: number; offset?: number }) {
    const run = await this.run0(id);
    if (!q.parent) throw new BadRequestException('需要指定父 ASIN');
    await this.assertVisible(user, run!.period, q.parent);
    const where = [`run_id = $1`, `parent_asin = $2`];
    const args: unknown[] = [id, q.parent];
    if (q.action) where.push(`action = $${args.push(q.action)}`);
    if (q.intent) where.push(`intent = $${args.push(q.intent)}`);
    if (q.status) where.push(`status = $${args.push(q.status)}`);
    if (q.q) where.push(`term ILIKE $${args.push(`%${q.q.toLowerCase()}%`)}`);
    const limit = Math.min(500, Math.max(1, q.limit ?? 100));
    const offset = Math.max(0, q.offset ?? 0);
    const [{ n }] = await this.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM l2_keywords.run_terms WHERE ${where.join(' AND ')}`, args);
    const rows = await this.db.query(
      `SELECT id::int, term, display, intent, tags, impressions::float8, clicks::float8, spend::float8, sales::float8, orders::float8, scvr::float8, wlo::float8, whi::float8,
              acos_s::float8 AS "acosS", cpc::float8, action, cabin, match_type AS "matchType", neg_text AS "negText", bid::float8, multiplier::float8, reasons, flags, sources, isolate, status, note,
              decided_by AS "decidedBy", decided_at AS "decidedAt", exported_at AS "exportedAt"
         FROM l2_keywords.run_terms WHERE ${where.join(' AND ')}
        ORDER BY (status = 'pending') DESC, spend DESC, id LIMIT ${limit} OFFSET ${offset}`,
      args,
    );
    return { total: n, rows };
  }

  /** 多标签透视（搜索词分组台）：按 L1 / L2 / L3 汇总，一个词计入它命中的每个标签。 */
  async tagPivot(user: AuthUser, id: number, parent: string) {
    const run = await this.run0(id);
    await this.assertVisible(user, run!.period, parent);
    return this.db.query(
      `SELECT g->>'l1' AS l1, g->>'l2' AS l2, g->>'l3' AS l3, count(*)::int AS terms, sum(clicks)::float8 AS clicks, sum(spend)::float8 AS spend,
              sum(sales)::float8 AS sales, sum(orders)::float8 AS orders
         FROM l2_keywords.run_terms t, jsonb_array_elements(t.tags) g
        WHERE t.run_id = $1 AND t.parent_asin = $2 AND t.intent <> 'root'
        GROUP BY 1, 2, 3 ORDER BY 1, sum(spend) DESC`,
      [id, parent],
    );
  }

  /** 待审建议（按作业 × 父 ASIN 汇总，按数据范围过滤）——待办中心用。 */
  async pendingGroups(user: AuthUser) {
    const rows = await this.db.query<{ runId: number; period: string; parentAsin: string; name: string; n: number; createdAt: string }>(
      `SELECT t.run_id::int AS "runId", r.period, t.parent_asin AS "parentAsin", p.name, count(*)::int AS n, r.created_at AS "createdAt"
         FROM l2_keywords.run_terms t JOIN l2_keywords.runs r ON r.id = t.run_id JOIN platform_mdm.parent_asins p ON p.asin = t.parent_asin
        WHERE t.status = 'pending' GROUP BY 1, 2, 3, 4, 6 ORDER BY 1 DESC, 3`,
    );
    const out = [];
    const cache = new Map<string, Set<string> | null>();
    for (const r of rows) {
      if (!cache.has(r.period)) cache.set(r.period, await this.ads.visibleParents(user, r.period));
      const v = cache.get(r.period);
      if (!v || v.has(r.parentAsin)) out.push(r);
    }
    return out;
  }

  /** 审核：通过 / 驳回（驳回必须写理由，供规则复盘）。只处理待审且在数据范围内的建议。 */
  async decide(user: AuthUser, b: { ids?: number[]; decision?: string; note?: string }) {
    const ids = (b.ids ?? []).filter((x) => Number.isInteger(x));
    if (!ids.length) throw new BadRequestException('没有选择建议');
    if (b.decision !== 'accept' && b.decision !== 'reject') throw new BadRequestException('decision 应为 accept 或 reject');
    const note = (b.note ?? '').trim();
    if (b.decision === 'reject' && !note) throw new BadRequestException('驳回必须写理由（用于规则包复盘）');
    const rows = await this.db.query<{ id: number; parentAsin: string; status: string; period: string; action: string; term: string }>(
      `SELECT t.id::int, t.parent_asin AS "parentAsin", t.status, r.period, t.action, t.term FROM l2_keywords.run_terms t JOIN l2_keywords.runs r ON r.id = t.run_id WHERE t.id = ANY($1)`,
      [ids],
    );
    if (rows.length !== ids.length) throw new NotFoundException('部分建议不存在');
    const bad = rows.filter((r) => r.status !== 'pending');
    if (bad.length) throw new BadRequestException(`${bad.length} 条建议不是待审状态（可能已被新作业替代）`);
    for (const p of new Set(rows.map((r) => `${r.period}|${r.parentAsin}`))) {
      const [period, parent] = p.split('|');
      await this.assertVisible(user, period, parent);
    }
    const status = b.decision === 'accept' ? 'accepted' : 'rejected';
    await this.db.query(`UPDATE l2_keywords.run_terms SET status = $2, note = $3, decided_by = $4, decided_at = now() WHERE id = ANY($1) AND status = 'pending'`, [
      ids,
      status,
      note || null,
      user.displayName,
    ]);
    await this.audit.record({ action: `keywords.${b.decision}`, actorId: user.id, actorName: user.displayName, objectType: 'keyword_action', objectId: ids.join(','), detail: { count: ids.length, note: note || null } });
    return { updated: ids.length, status };
  }

  /**
   * 亚马逊 Bulk 表（已通过的建议）：收割 → 新建关键词 / 商品定位 + 原来源广告组精准否定（隔离）；出价 → 更新；
   * 精准否定 → 广告组否定；前置 / 词根否定 → 父 ASIN 全部活动的活动级词组否定；否定 ASIN → 否定商品定位。出价按规则包汇率折成站点币种。
   */
  async bulk(user: AuthUser, id: number, parent?: string) {
    const run = await this.run0(id);
    const visible = await this.ads.visibleParents(user, run!.period);
    if (parent) await this.assertVisible(user, run!.period, parent);
    const rows = await this.db.query<{ id: number; parentAsin: string; name: string; term: string; display: string; intent: string; action: Action; cabin: string | null; matchType: string | null; negText: string | null; bid: number | null; sources: { campaign: string; adGroup: string; targeting: string; matchType: string }[]; isolate: { campaign: string; adGroup: string }[]; reasons: string[]; decidedBy: string; note: string | null; pack: RulePack }>(
      `SELECT t.id::int, t.parent_asin AS "parentAsin", p.name, t.term, t.display, t.intent, t.action, t.cabin, t.match_type AS "matchType", t.neg_text AS "negText", t.bid::float8, t.sources, t.isolate,
              t.reasons, t.decided_by AS "decidedBy", t.note, rp.pack
         FROM l2_keywords.run_terms t JOIN platform_mdm.parent_asins p ON p.asin = t.parent_asin
         JOIN l2_keywords.run_parents rp ON rp.run_id = t.run_id AND rp.parent_asin = t.parent_asin
        WHERE t.run_id = $1 AND t.status = 'accepted' AND ($2::text IS NULL OR t.parent_asin = $2) ORDER BY t.parent_asin, t.action, t.spend DESC`,
      [id, parent ?? null],
    );
    const list = rows.filter((r) => !visible || visible.has(r.parentAsin));
    if (!list.length) throw new BadRequestException('没有已通过的建议可导出');
    const allCamps = await this.db.query<{ parentAsin: string; campaign: string; adGroup: string }>(
      `SELECT DISTINCT coalesce(nullif(a.parent_asin, ''), (SELECT l.parent_asin FROM platform_mdm.listings l WHERE l.msku = a.msku LIMIT 1), '') AS "parentAsin", a.campaign, a.ad_group AS "adGroup"
         FROM l2_keywords.search_terms a WHERE a.active AND a.period = $1`,
      [run!.period],
    );
    const campsBy = new Map<string, { campaign: string; adGroup: string }[]>();
    for (const c of allCamps) {
      const m = campsBy.get(c.parentAsin) ?? [];
      if (!m.some((x) => x.campaign === c.campaign)) m.push(c);
      campsBy.set(c.parentAsin, m);
    }
    const fx = (r: (typeof list)[number], cny: number | null) => (cny == null ? null : Math.round((cny / r.pack.bulk.cny_per_unit) * 100) / 100);
    const cabinCampaign = (r: (typeof list)[number], cabin: string) => {
      const ex = (campsBy.get(r.parentAsin) ?? []).find((c) => new RegExp(`(?:^|[^A-Za-z0-9])${cabin}(?![0-9])`).test(c.campaign));
      return ex ?? { campaign: `SP-${r.name}-${cabin} ${CABINS[cabin] ?? ''}`.trim(), adGroup: `${cabin}-${r.matchType ?? ''}` };
    };
    type B = { product: string; entity: string; op: string; campaign: string; adGroup: string; state: string; bid: number | null; text: string; match: string; expr: string; ref: string };
    const out: B[] = [];
    const add = (b: Omit<B, 'product' | 'state'> & { state?: string }) => out.push({ product: 'Sponsored Products', state: 'enabled', ...b });
    for (const r of list) {
      const ref = `#${r.id} ${ACTIONS[r.action]}`;
      const asinExpr = `asin="${r.term.toUpperCase()}"`;
      switch (r.action) {
        case 'HARVEST': {
          const c = cabinCampaign(r, r.cabin!);
          if (r.matchType === 'ASIN') add({ entity: 'Product Targeting', op: 'Create', campaign: c.campaign, adGroup: c.adGroup, bid: fx(r, r.bid), text: '', match: '', expr: asinExpr, ref });
          else add({ entity: 'Keyword', op: 'Create', campaign: c.campaign, adGroup: c.adGroup, bid: fx(r, r.bid), text: r.display, match: (r.matchType ?? 'exact').toLowerCase(), expr: '', ref });
          if (r.matchType !== 'BROAD')
            for (const s of r.isolate)
              if (r.matchType === 'ASIN') add({ entity: 'Negative Product Targeting', op: 'Create', campaign: s.campaign, adGroup: s.adGroup, bid: null, text: '', match: '', expr: asinExpr, ref: `${ref}（隔离）` });
              else add({ entity: 'Negative Keyword', op: 'Create', campaign: s.campaign, adGroup: s.adGroup, bid: null, text: r.display, match: 'negativeExact', expr: '', ref: `${ref}（隔离）` });
          break;
        }
        case 'BID':
          // 只更新该词作为精准投放词所在的广告组
          for (const s of r.sources.filter((x) => matchOf(x.matchType) === 'EXACT' && normalizeTerm(x.targeting, r.pack) === r.term))
            add({ entity: 'Keyword', op: 'Update', campaign: s.campaign, adGroup: s.adGroup, bid: fx(r, r.bid), text: s.targeting, match: 'exact', expr: '', ref });
          break;
        case 'NEG_EXACT':
          for (const s of r.sources) add({ entity: 'Negative Keyword', op: 'Create', campaign: s.campaign, adGroup: s.adGroup, bid: null, text: r.display, match: 'negativeExact', expr: '', ref });
          break;
        case 'NEG_PRODUCT':
          for (const s of r.sources) add({ entity: 'Negative Product Targeting', op: 'Create', campaign: s.campaign, adGroup: s.adGroup, bid: null, text: '', match: '', expr: asinExpr, ref });
          break;
        case 'NEG_PHRASE':
        case 'ROOT_NEG': {
          const word = r.negText ?? r.term;
          for (const c of campsBy.get(r.parentAsin) ?? []) add({ entity: 'Campaign Negative Keyword', op: 'Create', campaign: c.campaign, adGroup: '', bid: null, text: word, match: 'negativePhrase', expr: '', ref });
          break;
        }
      }
    }
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sponsored Products Campaigns');
    ws.addRow(['Product', 'Entity', 'Operation', 'Campaign ID', 'Ad Group ID', 'Campaign Name', 'Ad Group Name', 'State', 'Bid', 'Keyword Text', 'Match Type', 'Product Targeting Expression', '来源建议']);
    for (const b of out) ws.addRow([b.product, b.entity, b.op, '', '', b.campaign, b.adGroup, b.state, b.bid, b.text, b.match, b.expr, b.ref]);
    ws.getRow(1).font = { bold: true };
    ws.columns.forEach((c, i) => (c.width = [20, 26, 10, 12, 12, 34, 22, 9, 8, 34, 15, 28, 22][i]));
    const ws2 = wb.addWorksheet('建议明细');
    ws2.addRow(['建议 ID', '父 ASIN', '产品', '搜索词 / 词根', '意图', '动作', '舱位', '匹配', `出价（${list[0].pack.bulk.currency}）`, '依据', '审核人', '备注']);
    for (const r of list) ws2.addRow([r.id, r.parentAsin, r.name, r.display, r.intent === 'root' ? '词根' : INTENTS[r.intent as Intent], ACTIONS[r.action], r.cabin, r.matchType, fx(r, r.bid), r.reasons.join('；'), r.decidedBy, r.note]);
    ws2.getRow(1).font = { bold: true };
    const ws3 = wb.addWorksheet('说明');
    ws3.addRow([`关键词批处理作业 #${id}（${run!.period}）已通过建议 ${list.length} 条，生成 Bulk 行 ${out.length} 条。`]);
    ws3.addRow(['Campaign ID / Ad Group ID 留空：上传前请用领星或广告后台导出的 ID 补齐，或在后台按名称匹配。出价已按规则包汇率折算为站点币种。']);
    ws3.addRow(['直接写回 Amazon Ads API 在阶段 3（执行域替换）。']);
    await this.db.query(`UPDATE l2_keywords.run_terms SET exported_at = now() WHERE id = ANY($1)`, [list.map((r) => r.id)]);
    await this.audit.record({ action: 'keywords.export', actorId: user.id, actorName: user.displayName, objectType: 'keyword_run', objectId: String(id), detail: { parent: parent ?? null, actions: list.length, bulkRows: out.length } });
    return { fileName: `关键词Bulk_${run!.period}_作业${id}${parent ? '_' + parent : ''}.xlsx`, buffer: Buffer.from(await wb.xlsx.writeBuffer()), bulkRows: out.length };
  }

  async runDue(): Promise<{ period: string; lastRunPeriod: string | null } | null> {
    const [p] = await this.periods();
    if (!p) return null;
    const [r] = await this.db.query<{ period: string | null }>(`SELECT max(period) AS period FROM l2_keywords.runs`);
    return !r?.period || r.period < p ? { period: p, lastRunPeriod: r?.period ?? null } : null;
  }

  canDecide(user: AuthUser) {
    return hasPermission(user.permissions, 'l2.keywords.decide');
  }
}
