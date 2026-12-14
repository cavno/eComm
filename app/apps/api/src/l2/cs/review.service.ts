import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../platform/db/db.service';
import { AuthUser } from '../../platform/identity/permissions';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { MdmService } from '../../platform/mdm/mdm.service';
import { CsService } from './cs.service';
import { reviewTopicsImporter, reviewTrendsImporter } from './review.importers';

const ASIN_RE = /^[A-Z0-9]{10}$/;

export interface TopicChild {
  asin: string;
  mentions: number | null;
  occurrence: number | null;
  starImpact: number | null;
}
export interface ParentTopic {
  polarity: 'positive' | 'negative';
  topic: string;
  /** 父 ASIN 口径（亚马逊给的父体指标；数据不足时为子体提及数之和、占比为空） */
  mentions: number | null;
  occurrence: number | null;
  starImpact: number | null;
  nodeOccurrence: number | null;
  nodeStarImpact: number | null;
  children: TopicChild[];
  snippets: string[];
  subtopics: { subtopic: string; mentions: number | null; occurrence: number | null; snippets: string[] }[];
  /** 近 6 个月父体提及占比（月 → %） */
  trend: { month: string; occurrence: number | null }[];
  /** 最近一个月比上月升高的百分点（负面主题上升预警） */
  rise: number | null;
  rising: boolean;
}

interface TopicRow {
  asin: string;
  marketplace: string;
  snapDate: string;
  rangeStart: string | null;
  itemName: string;
  parentAsin: string | null;
  parentName: string | null;
  polarity: 'positive' | 'negative';
  rank: number;
  topic: string;
  mentions: number | null;
  occurrence: number | null;
  starImpact: number | null;
  parentMentions: number | null;
  parentOccurrence: number | null;
  parentStarImpact: number | null;
  nodeOccurrence: number | null;
  nodeStarImpact: number | null;
  snippets: string;
  subtopics: ParentTopic['subtopics'];
}

/**
 * Review 主题（SP-API Customer Feedback API，阶段 3 ③ 第二批）：按父 ASIN × 站点汇总各子 ASIN 最近一次快照的正 / 负面主题，
 * 父体指标取亚马逊给的 parentAsinMetrics；趋势取 getItemReviewTrends 的父体月度占比，负面主题最近一个月比上月升高超过
 * cs_settings.review_rise_pts 个百分点记为“上升”，进入待办与客服看板。子 ASIN 经主数据 Listing 对到父 ASIN。
 */
@Injectable()
export class ReviewService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly cs: CsService,
    private readonly mdm: MdmService,
  ) {}

  onModuleInit() {
    this.ingest.register(reviewTopicsImporter);
    this.ingest.register(reviewTrendsImporter);
  }

  /** 每个子 ASIN × 站点最近一次快照（主题与趋势分别取）。 */
  private latest(table: 'review_topics' | 'review_trends') {
    return `(SELECT DISTINCT ON (asin, marketplace) asin, marketplace, snap_date FROM l2_cs.${table} WHERE active ORDER BY asin, marketplace, snap_date DESC)`;
  }

  private readonly PARENT = `LEFT JOIN LATERAL (SELECT parent_asin FROM platform_mdm.listings x WHERE x.asin = t.asin AND x.parent_asin IS NOT NULL ORDER BY x.parent_asin LIMIT 1) l ON true
       LEFT JOIN platform_mdm.parent_asins p ON p.asin = l.parent_asin`;

  async marketplaces(): Promise<string[]> {
    return (await this.db.query<{ m: string }>(`SELECT DISTINCT marketplace AS m FROM l2_cs.review_topics WHERE active ORDER BY 1`)).map((r) => r.m);
  }

  /** 数据范围内的父 ASIN（null = 全部）：与指标看板同一口径（全量 / 部门子树 / 本人归属）。 */
  async visibleParents(user: AuthUser): Promise<Set<string> | null> {
    const scope = await this.mdm.scopeFor(user, 'platform.metrics.view_all');
    if (scope.all) return null;
    const rows = await this.db.query<{ asin: string }>(
      `SELECT p.asin FROM platform_mdm.parent_asins p
        WHERE p.bu_unit = ANY($1)
           OR EXISTS (SELECT 1 FROM platform_mdm.ownerships o WHERE o.object_type = 'parent_asin' AND o.object_id = p.asin AND o.employee_id = $2
                       AND o.valid_from <= current_date AND (o.valid_to IS NULL OR o.valid_to >= current_date))`,
      [scope.units, scope.employeeId],
    );
    return new Set(rows.map((r) => r.asin));
  }

  /**
   * 按父 ASIN × 站点的主题清单（含趋势与上升标记）。parent 指定父 ASIN（或未对上父体的子 ASIN）；marketplace 站点代码（US / UK…）。
   */
  async byParent(q: { parent?: string; marketplace?: string } = {}) {
    if (q.parent && !ASIN_RE.test(q.parent)) throw new BadRequestException('parent 应为 10 位 ASIN');
    const { params } = await this.cs.settings();
    const risePts = params.review_rise_pts ?? 5;
    const rows = await this.db.query<TopicRow>(
      `SELECT t.asin, t.marketplace, t.snap_date::text AS "snapDate", t.range_start::text AS "rangeStart", t.item_name AS "itemName",
              l.parent_asin AS "parentAsin", p.name AS "parentName", t.polarity, t.rank, t.topic,
              t.mentions, t.occurrence::float8 AS occurrence, t.star_impact::float8 AS "starImpact",
              t.parent_mentions AS "parentMentions", t.parent_occurrence::float8 AS "parentOccurrence", t.parent_star_impact::float8 AS "parentStarImpact",
              t.node_occurrence::float8 AS "nodeOccurrence", t.node_star_impact::float8 AS "nodeStarImpact", t.snippets, t.subtopics
         FROM l2_cs.review_topics t
         JOIN ${this.latest('review_topics')} z ON z.asin = t.asin AND z.marketplace = t.marketplace AND z.snap_date = t.snap_date
         ${this.PARENT}
        WHERE t.active AND ($1::text IS NULL OR t.marketplace = $1) AND ($2::text IS NULL OR coalesce(l.parent_asin, t.asin) = $2)
        ORDER BY t.asin, t.polarity, t.rank`,
      [q.marketplace ?? null, q.parent ?? null],
    );
    const trends = await this.db.query<{ parentAsin: string | null; asin: string; marketplace: string; polarity: string; topic: string; month: string; parentOccurrence: number | null; occurrence: number | null }>(
      `SELECT l.parent_asin AS "parentAsin", t.asin, t.marketplace, t.polarity, t.topic, t.month,
              t.parent_occurrence::float8 AS "parentOccurrence", t.occurrence::float8 AS occurrence
         FROM l2_cs.review_trends t
         JOIN ${this.latest('review_trends')} z ON z.asin = t.asin AND z.marketplace = t.marketplace AND z.snap_date = t.snap_date
         ${this.PARENT}
        WHERE t.active AND ($1::text IS NULL OR t.marketplace = $1) AND ($2::text IS NULL OR coalesce(l.parent_asin, t.asin) = $2)`,
      [q.marketplace ?? null, q.parent ?? null],
    );
    // 趋势：父 ASIN × 站点 × 正负 × 主题 × 月 → 父体占比（同一父体各子体给的父体值相同，取最大；父体值缺失时取子体平均）
    const trendMap = new Map<string, Map<string, { parent: number | null; child: number[] }>>();
    for (const t of trends) {
      const k = `${t.parentAsin ?? t.asin}|${t.marketplace}|${t.polarity}|${t.topic}`;
      const m = trendMap.get(k) ?? new Map();
      const x = m.get(t.month) ?? { parent: null, child: [] };
      if (t.parentOccurrence != null) x.parent = Math.max(x.parent ?? -Infinity, t.parentOccurrence);
      if (t.occurrence != null) x.child.push(t.occurrence);
      m.set(t.month, x);
      trendMap.set(k, m);
    }
    const groups = new Map<string, { parentAsin: string; parentName: string; mapped: boolean; marketplace: string; snapDate: string; rangeStart: string | null; children: Map<string, string>; topics: Map<string, TopicRow[]> }>();
    for (const r of rows) {
      const key = `${r.parentAsin ?? r.asin}|${r.marketplace}`;
      const g = groups.get(key) ?? {
        parentAsin: r.parentAsin ?? r.asin,
        parentName: r.parentName ?? r.itemName,
        mapped: !!r.parentAsin,
        marketplace: r.marketplace,
        snapDate: r.snapDate,
        rangeStart: r.rangeStart,
        children: new Map(),
        topics: new Map(),
      };
      if (r.snapDate > g.snapDate) g.snapDate = r.snapDate;
      g.children.set(r.asin, r.itemName);
      const tk = `${r.polarity}|${r.topic}`;
      g.topics.set(tk, [...(g.topics.get(tk) ?? []), r]);
      groups.set(key, g);
    }
    const r2 = (n: number | null) => (n == null ? null : Math.round(n * 100) / 100);
    const out = [...groups.values()].map((g) => {
      const topics: ParentTopic[] = [...g.topics.values()].map((list) => {
        const top = [...list].sort((a, b) => (b.mentions ?? 0) - (a.mentions ?? 0))[0];
        const pick = (f: (x: TopicRow) => number | null) => list.reduce<number | null>((m, x) => (f(x) == null ? m : m == null ? f(x) : Math.max(m, f(x)!)), null);
        const parentMentions = pick((x) => x.parentMentions);
        const sumChild = list.reduce((t, x) => t + (x.mentions ?? 0), 0);
        const series = trendMap.get(`${g.parentAsin}|${g.marketplace}|${top.polarity}|${top.topic}`);
        const trend = series
          ? [...series.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, v]) => ({ month, occurrence: r2(v.parent ?? (v.child.length ? v.child.reduce((t, x) => t + x, 0) / v.child.length : null)) }))
          : [];
        const last = trend[trend.length - 1]?.occurrence;
        const prev = trend[trend.length - 2]?.occurrence;
        const rise = last != null && prev != null ? r2(last - prev) : null;
        return {
          polarity: top.polarity,
          topic: top.topic,
          mentions: parentMentions ?? sumChild,
          occurrence: pick((x) => x.parentOccurrence),
          starImpact: pick((x) => x.parentStarImpact),
          nodeOccurrence: pick((x) => x.nodeOccurrence),
          nodeStarImpact: pick((x) => x.nodeStarImpact),
          children: list.map((x) => ({ asin: x.asin, mentions: x.mentions, occurrence: x.occurrence, starImpact: x.starImpact })).sort((a, b) => (b.mentions ?? 0) - (a.mentions ?? 0)),
          snippets: top.snippets ? top.snippets.split('\n') : [],
          subtopics: Array.isArray(top.subtopics) ? top.subtopics : [],
          trend,
          rise,
          rising: top.polarity === 'negative' && rise != null && rise >= risePts,
        };
      });
      const sortBy = (a: ParentTopic, b: ParentTopic) => (b.mentions ?? 0) - (a.mentions ?? 0) || a.topic.localeCompare(b.topic);
      const negative = topics.filter((t) => t.polarity === 'negative').sort(sortBy);
      const positive = topics.filter((t) => t.polarity === 'positive').sort(sortBy);
      return {
        parentAsin: g.parentAsin,
        parentName: g.parentName,
        mapped: g.mapped,
        marketplace: g.marketplace,
        snapDate: g.snapDate,
        rangeStart: g.rangeStart,
        children: [...g.children.entries()].map(([asin, name]) => ({ asin, name })),
        negative,
        positive,
        rising: negative.filter((t) => t.rising).map((t) => ({ topic: t.topic, rise: t.rise, occurrence: t.trend[t.trend.length - 1]?.occurrence ?? null, month: t.trend[t.trend.length - 1]?.month ?? null })),
        topNegative: negative[0]?.topic ?? null,
      };
    });
    out.sort((a, b) => b.rising.length - a.rising.length || (b.negative[0]?.mentions ?? 0) - (a.negative[0]?.mentions ?? 0) || a.parentAsin.localeCompare(b.parentAsin));
    return { risePts, rows: out };
  }

  /** 按数据范围过滤后的父 ASIN 清单。 */
  async list(user: AuthUser, q: { parent?: string; marketplace?: string }) {
    const [res, visible, marketplaces] = await Promise.all([this.byParent(q), this.visibleParents(user), this.marketplaces()]);
    const rows = visible ? res.rows.filter((r) => r.mapped && visible.has(r.parentAsin)) : res.rows;
    return { risePts: res.risePts, marketplaces, rows };
  }

  /** 负面主题上升的父 ASIN × 站点（待办、看板用）。 */
  async rising() {
    const [{ n }] = await this.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM l2_cs.review_trends WHERE active`);
    if (!n) return [];
    return (await this.byParent()).rows.filter((r) => r.rising.length).map((r) => ({ parentAsin: r.parentAsin, parentName: r.parentName, mapped: r.mapped, marketplace: r.marketplace, snapDate: r.snapDate, rising: r.rising }));
  }
}
