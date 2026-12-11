import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../platform/audit/audit.service';
import { DbService } from '../../platform/db/db.service';
import { AuthUser, hasPermission } from '../../platform/identity/permissions';
import { IngestRegistry } from '../../platform/ingest/ingest.registry';
import { MdmService } from '../../platform/mdm/mdm.service';
import { OrgService } from '../../platform/org/org.service';
import { attributionImporter, edmSendsImporter, memberMonthlyImporter } from './marketing.importer';

const TZ = 'Asia/Shanghai';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD_RE = /^\d{4}-\d{2}$/;
/** 归因窗口：活动结束后仍计入的天数（Amazon Attribution 14 天口径） */
export const ATTRIBUTION_WINDOW_DAYS = 14;
export const CHANNELS: Record<string, string> = { edm: '邮件营销', community: '社区 / 社群', influencer: '红人合作', deal: '站外 Deal', social: '社媒投放' };
export const STATUS_NAME: Record<string, string> = { draft: '草稿', submitted: '待审批', approved: '已批准', rejected: '已驳回', closed: '已结案' };
const r4 = (x: number | null) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
const r2 = (x: number) => Math.round(x * 100) / 100;
const div = (a: number, b: number) => (b > 0 ? a / b : null);
const lastDay = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
const idents = (xs: unknown) =>
  [...new Set((Array.isArray(xs) ? xs : typeof xs === 'string' ? xs.split(/[,，\s]+/) : []).map((x) => String(x).trim().toUpperCase()).filter(Boolean))];

export interface CampaignInput {
  code?: string;
  name?: string;
  channel?: string;
  parentAsins?: string[];
  ownerEmpNo?: string;
  budget?: number;
  startDate?: string;
  endDate?: string;
  tags?: string[] | string;
  promoCodes?: string[] | string;
  targetSales?: number | null;
  planNote?: string;
}

interface CampaignRow {
  id: number;
  code: string;
  name: string;
  channel: string;
  parentAsins: string[];
  ownerId: string;
  ownerEmpNo: string;
  ownerName: string;
  budget: number;
  startDate: string;
  endDate: string;
  tags: string[];
  promoCodes: string[];
  targetSales: number | null;
  planNote: string | null;
  status: string;
  actualCost: number | null;
  reviewNote: string | null;
  createdBy: string | null;
  submittedAt: string | null;
  decidedName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  closedAt: string | null;
}

interface Attr {
  campaignId: number;
  orders: number;
  units: number;
  sales: number;
  clicks: number;
  dpv: number;
  atc: number;
}

const CAMPAIGN_SELECT = `
  SELECT c.id::int, c.code, c.name, c.channel, c.parent_asins AS "parentAsins", c.owner_id AS "ownerId", e.emp_no AS "ownerEmpNo", e.name AS "ownerName",
         c.budget::float8 AS budget, c.start_date::text AS "startDate", c.end_date::text AS "endDate", c.tags, c.promo_codes AS "promoCodes",
         c.target_sales::float8 AS "targetSales", c.plan_note AS "planNote", c.status, c.actual_cost::float8 AS "actualCost", c.review_note AS "reviewNote",
         c.created_by AS "createdBy", c.submitted_at AS "submittedAt", c.decided_name AS "decidedName", c.decided_at AS "decidedAt",
         c.decision_note AS "decisionNote", c.closed_at AS "closedAt"
    FROM l2_marketing.campaigns c JOIN platform_org.employees e ON e.id = c.owner_id`;

/**
 * L2 站外营销与品牌（PRD v2.0 D13）：营销活动（计划 → 审批 → 执行 → 结案复盘）、
 * 归因（Amazon Attribution 标签 / 专属优惠码 / 落地链接，按活动登记的标识与日期窗口归到活动）、
 * 邮件发送与会员 / 私域（只存汇总）；按人计算 EDM / 社区岗位的专项考核指标（经绩效模块的 KpiInputRegistry 取数）。
 */
@Injectable()
export class MarketingService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly mdm: MdmService,
    private readonly org: OrgService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.ingest.register(attributionImporter);
    this.ingest.register(edmSendsImporter);
    this.ingest.register(memberMonthlyImporter);
  }

  async today() {
    return (await this.db.query<{ d: string }>(`SELECT (now() AT TIME ZONE '${TZ}')::date::text AS d`))[0].d;
  }

  /** 有数据的月份（归因 / 邮件 / 会员任一）。 */
  async periods(): Promise<string[]> {
    return (
      await this.db.query<{ period: string }>(
        `SELECT period FROM l2_marketing.attribution WHERE active
         UNION SELECT period FROM l2_marketing.edm_sends WHERE active
         UNION SELECT period FROM l2_marketing.member_monthly WHERE active
         ORDER BY 1 DESC`,
      )
    ).map((r) => r.period);
  }

  // ───────── 营销活动 ─────────

  private async employeeOf(user: AuthUser) {
    return this.org.contextForUser(user.id);
  }

  /** 审批人的数据范围是否覆盖活动的全部父 ASIN；未指定父 ASIN（全店 / 品牌级）的活动需覆盖全部父 ASIN。 */
  async covers(user: AuthUser, parents: string[], on: string): Promise<boolean> {
    const scope = await this.mdm.scopeFor(user);
    if (scope.all) return true;
    const rows = await this.db.query<{ asin: string; inScope: boolean }>(
      `SELECT p.asin, (p.bu_unit = ANY($1)
              OR EXISTS (SELECT 1 FROM platform_mdm.ownerships o WHERE o.object_type = 'parent_asin' AND o.object_id = p.asin AND o.employee_id = $2
                          AND o.valid_from <= $3::date AND (o.valid_to IS NULL OR o.valid_to >= $3::date))) AS "inScope"
         FROM platform_mdm.parent_asins p`,
      [scope.units, scope.employeeId, on],
    );
    const ok = new Set(rows.filter((r) => r.inScope).map((r) => r.asin));
    const need = parents.length ? parents : rows.map((r) => r.asin);
    return need.length > 0 && need.every((a) => ok.has(a));
  }

  private async validate(input: CampaignInput, selfId: number | null) {
    const name = String(input.name ?? '').trim();
    if (!name) throw new BadRequestException('请填写活动名称');
    if (!input.channel || !CHANNELS[input.channel]) throw new BadRequestException(`渠道应为 ${Object.keys(CHANNELS).join(' / ')}`);
    if (!DATE_RE.test(input.startDate ?? '') || !DATE_RE.test(input.endDate ?? '')) throw new BadRequestException('请填写开始与结束日期（YYYY-MM-DD）');
    if (input.endDate! < input.startDate!) throw new BadRequestException('结束日期不能早于开始日期');
    const budget = Number(input.budget ?? 0);
    if (!Number.isFinite(budget) || budget < 0) throw new BadRequestException('预算应为非负数');
    const target = input.targetSales == null || input.targetSales === ('' as unknown) ? null : Number(input.targetSales);
    if (target != null && (!Number.isFinite(target) || target < 0)) throw new BadRequestException('目标销售额应为非负数');
    const parents = idents(input.parentAsins);
    if (parents.length) {
      const known = new Set((await this.mdm.parentList()).map((p) => p.asin));
      const bad = parents.filter((p) => !known.has(p));
      if (bad.length) throw new BadRequestException(`父 ASIN 不存在：${bad.join('、')}`);
    }
    const tags = idents(input.tags);
    const codes = idents(input.promoCodes);
    if (!tags.length && !codes.length) throw new BadRequestException('请至少登记一个归因标识（Amazon Attribution 标签或专属优惠码），否则活动效果无法归因');
    // 同一标识在重叠的归因窗口内只能属于一个活动，否则归因会重复计数
    const clash = await this.db.query<{ code: string; ident: string }>(
      `SELECT c.code, i AS ident FROM l2_marketing.campaigns c, unnest(c.tags || c.promo_codes) i
        WHERE c.status <> 'rejected' AND ($1::bigint IS NULL OR c.id <> $1) AND i = ANY($2)
          AND c.start_date <= $4::date + ${ATTRIBUTION_WINDOW_DAYS} AND c.end_date + ${ATTRIBUTION_WINDOW_DAYS} >= $3::date`,
      [selfId, [...tags, ...codes], input.startDate, input.endDate],
    );
    if (clash.length) throw new BadRequestException(`归因标识与其他活动的归因窗口重叠：${clash.map((c) => `${c.ident}（${c.code}）`).join('、')}`);
    return { name, channel: input.channel, startDate: input.startDate!, endDate: input.endDate!, budget, target, parents, tags, codes, planNote: input.planNote?.trim() || null };
  }

  async create(user: AuthUser, input: CampaignInput) {
    const me = await this.employeeOf(user);
    let ownerId = me?.employeeId ?? null;
    if (input.ownerEmpNo && input.ownerEmpNo !== me?.empNo) {
      if (!hasPermission(user.permissions, 'l2.marketing.approve')) throw new ForbiddenException('只能创建本人负责的活动');
      const e = await this.org.employeeByNo(input.ownerEmpNo);
      if (!e || e.status !== 'active') throw new BadRequestException(`负责人 ${input.ownerEmpNo} 不存在或已离职`);
      ownerId = e.id;
    }
    if (!ownerId) throw new BadRequestException('当前账号未关联员工，请指定负责人工号');
    const v = await this.validate(input, null);
    const code = String(input.code ?? '').trim().toUpperCase() || `MKT-${v.startDate.slice(0, 7).replace('-', '')}-${Date.now().toString(36).slice(-4).toUpperCase()}`;
    const [dup] = await this.db.query(`SELECT 1 FROM l2_marketing.campaigns WHERE code = $1`, [code]);
    if (dup) throw new BadRequestException(`活动编码 ${code} 已存在`);
    const [row] = await this.db.query<{ id: number }>(
      `INSERT INTO l2_marketing.campaigns(code, name, channel, parent_asins, owner_id, budget, start_date, end_date, tags, promo_codes, target_sales, plan_note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id::int`,
      [code, v.name, v.channel, v.parents, ownerId, v.budget, v.startDate, v.endDate, v.tags, v.codes, v.target, v.planNote, user.id],
    );
    await this.audit.record({ action: 'marketing.campaign.create', actorId: user.id, actorName: user.displayName, objectType: 'mkt_campaign', objectId: code, detail: { name: v.name, channel: v.channel, budget: v.budget } });
    return this.campaign(user, row.id);
  }

  private async load(id: number): Promise<CampaignRow> {
    const [c] = await this.db.query<CampaignRow>(`${CAMPAIGN_SELECT} WHERE c.id = $1`, [id]);
    if (!c) throw new NotFoundException('营销活动不存在');
    return c;
  }

  private async isMine(user: AuthUser, c: CampaignRow) {
    if (c.createdBy === user.id) return true;
    const me = await this.employeeOf(user);
    return !!me && me.employeeId === c.ownerId;
  }

  async update(user: AuthUser, id: number, input: CampaignInput) {
    const c = await this.load(id);
    if (!(await this.isMine(user, c))) throw new ForbiddenException('只有创建人或负责人可以修改');
    if (!['draft', 'rejected'].includes(c.status)) throw new BadRequestException(`活动${STATUS_NAME[c.status]}，不能修改`);
    const v = await this.validate({ ...this.asInput(c), ...input }, id);
    await this.db.query(
      `UPDATE l2_marketing.campaigns SET name=$2, channel=$3, parent_asins=$4, budget=$5, start_date=$6, end_date=$7, tags=$8, promo_codes=$9, target_sales=$10, plan_note=$11, status='draft'
        WHERE id = $1`,
      [id, v.name, v.channel, v.parents, v.budget, v.startDate, v.endDate, v.tags, v.codes, v.target, v.planNote],
    );
    await this.audit.record({ action: 'marketing.campaign.update', actorId: user.id, actorName: user.displayName, objectType: 'mkt_campaign', objectId: c.code });
    return this.campaign(user, id);
  }

  private asInput(c: CampaignRow): CampaignInput {
    return { name: c.name, channel: c.channel, parentAsins: c.parentAsins, budget: c.budget, startDate: c.startDate, endDate: c.endDate, tags: c.tags, promoCodes: c.promoCodes, targetSales: c.targetSales, planNote: c.planNote ?? undefined };
  }

  async submit(user: AuthUser, id: number) {
    const c = await this.load(id);
    if (!(await this.isMine(user, c))) throw new ForbiddenException('只有创建人或负责人可以提交');
    if (!['draft', 'rejected'].includes(c.status)) throw new BadRequestException(`活动${STATUS_NAME[c.status]}，不能提交`);
    await this.validate(this.asInput(c), id);
    await this.db.query(`UPDATE l2_marketing.campaigns SET status = 'submitted', submitted_at = now(), decided_by = NULL, decided_name = NULL, decided_at = NULL, decision_note = NULL WHERE id = $1`, [id]);
    await this.audit.record({ action: 'marketing.campaign.submit', actorId: user.id, actorName: user.displayName, objectType: 'mkt_campaign', objectId: c.code, detail: { budget: c.budget } });
    return this.campaign(user, id);
  }

  /** 能否审批：有审批权限、不是创建人 / 负责人本人、数据范围覆盖活动父 ASIN。 */
  async canDecide(user: AuthUser, c: CampaignRow): Promise<string | null> {
    if (!hasPermission(user.permissions, 'l2.marketing.approve')) return '无营销活动审批权限';
    if (await this.isMine(user, c)) return '不能审批本人创建或负责的活动';
    if (!(await this.covers(user, c.parentAsins, await this.today()))) return c.parentAsins.length ? '活动涉及的父 ASIN 不在你的数据范围内' : '全店 / 品牌级活动需由数据范围覆盖全部父 ASIN 的审批人审批';
    return null;
  }

  async decide(user: AuthUser, id: number, body: { approve?: boolean; note?: string }) {
    const c = await this.load(id);
    if (c.status !== 'submitted') throw new BadRequestException('活动不在待审批状态');
    const why = await this.canDecide(user, c);
    if (why) throw new ForbiddenException(why);
    const note = body.note?.trim() || null;
    if (!body.approve && !note) throw new BadRequestException('驳回需填写原因');
    await this.db.query(
      `UPDATE l2_marketing.campaigns SET status = $2, decided_by = $3, decided_name = $4, decided_at = now(), decision_note = $5 WHERE id = $1`,
      [id, body.approve ? 'approved' : 'rejected', user.id, user.displayName, note],
    );
    await this.audit.record({ action: body.approve ? 'marketing.campaign.approve' : 'marketing.campaign.reject', actorId: user.id, actorName: user.displayName, objectType: 'mkt_campaign', objectId: c.code, detail: { note } });
    return this.campaign(user, id);
  }

  /** 结案复盘：活动结束后由负责人填写实际成本与复盘结论；归因窗口内的数据仍会继续计入。 */
  async close(user: AuthUser, id: number, body: { actualCost?: number; reviewNote?: string }) {
    const c = await this.load(id);
    if (!(await this.isMine(user, c))) throw new ForbiddenException('只有创建人或负责人可以结案');
    if (c.status !== 'approved') throw new BadRequestException('只有已批准的活动可以结案');
    if (c.endDate >= (await this.today())) throw new BadRequestException(`活动 ${c.endDate} 结束后才能结案`);
    const cost = Number(body.actualCost);
    if (body.actualCost == null || !Number.isFinite(cost) || cost < 0) throw new BadRequestException('请填写实际成本（非负数）');
    const note = body.reviewNote?.trim();
    if (!note) throw new BadRequestException('请填写复盘结论（做得好的、要改进的、下次怎么做）');
    await this.db.query(`UPDATE l2_marketing.campaigns SET status = 'closed', actual_cost = $2, review_note = $3, closed_at = now() WHERE id = $1`, [id, cost, note]);
    await this.audit.record({ action: 'marketing.campaign.close', actorId: user.id, actorName: user.displayName, objectType: 'mkt_campaign', objectId: c.code, detail: { actualCost: cost, budget: c.budget } });
    return this.campaign(user, id);
  }

  /** 每个活动在归因窗口内的归因汇总（标识 ∈ 标签 ∪ 优惠码，日期 ∈ [开始, 结束 + 14 天]）。 */
  private async attrByCampaign(ids: number[], to?: string): Promise<Map<number, Attr>> {
    if (!ids.length) return new Map();
    const rows = await this.db.query<Attr>(
      `SELECT c.id::int AS "campaignId", sum(a.orders)::float8 AS orders, sum(a.units)::float8 AS units, sum(a.sales)::float8 AS sales,
              sum(a.clicks)::float8 AS clicks, sum(a.dpv)::float8 AS dpv, sum(a.atc)::float8 AS atc
         FROM l2_marketing.campaigns c
         JOIN l2_marketing.attribution a ON a.active AND a.ident = ANY(c.tags || c.promo_codes)
          AND a.day BETWEEN c.start_date AND c.end_date + ${ATTRIBUTION_WINDOW_DAYS} AND ($2::date IS NULL OR a.day <= $2::date)
        WHERE c.id = ANY($1) GROUP BY c.id`,
      [ids, to ?? null],
    );
    return new Map(rows.map((r) => [r.campaignId, r]));
  }

  private phase(c: CampaignRow, today: string) {
    if (c.status !== 'approved') return STATUS_NAME[c.status];
    if (today < c.startDate) return '待开始';
    if (today <= c.endDate) return '进行中';
    return '待结案';
  }

  private summarize(c: CampaignRow, a: Attr | undefined, today: string) {
    const sales = a?.sales ?? 0;
    const orders = a?.orders ?? 0;
    const cost = c.actualCost ?? c.budget;
    return {
      ...c,
      channelName: CHANNELS[c.channel],
      statusName: STATUS_NAME[c.status],
      phase: this.phase(c, today),
      attr: { clicks: a?.clicks ?? 0, dpv: a?.dpv ?? 0, atc: a?.atc ?? 0, orders, units: a?.units ?? 0, sales: r2(sales) },
      /** 未结案时按预算估算 */
      costBasis: c.actualCost != null ? '实际成本' : '预算',
      roas: r4(div(sales, cost)),
      cpa: r4(div(cost, orders)),
      achievement: c.targetSales ? r4(sales / c.targetSales) : null,
    };
  }

  async campaigns(user: AuthUser, q: { status?: string; channel?: string; owner?: string } = {}) {
    const rows = await this.db.query<CampaignRow>(
      `${CAMPAIGN_SELECT}
        WHERE ($1::text IS NULL OR c.status = $1) AND ($2::text IS NULL OR c.channel = $2) AND ($3::text IS NULL OR e.emp_no = $3)
        ORDER BY c.start_date DESC, c.id DESC`,
      [q.status || null, q.channel || null, q.owner || null],
    );
    const [attr, today] = await Promise.all([this.attrByCampaign(rows.map((r) => r.id)), this.today()]);
    const me = await this.employeeOf(user);
    return {
      channels: CHANNELS,
      me: me ? { empNo: me.empNo, name: me.name } : null,
      canManage: hasPermission(user.permissions, 'l2.marketing.manage'),
      canApprove: hasPermission(user.permissions, 'l2.marketing.approve'),
      windowDays: ATTRIBUTION_WINDOW_DAYS,
      rows: rows.map((c) => this.summarize(c, attr.get(c.id), today)),
    };
  }

  /** 活动详情：归因汇总、逐日、按标识 / 发布商、关联邮件发送、可执行操作。 */
  async campaign(user: AuthUser, id: number) {
    const c = await this.load(id);
    const today = await this.today();
    const [attr] = [(await this.attrByCampaign([id])).get(id)];
    const winEnd = new Date(Date.parse(c.endDate) + ATTRIBUTION_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
    const daily = await this.db.query<{ day: string; clicks: number; orders: number; sales: number }>(
      `SELECT day::text, sum(clicks)::float8 AS clicks, sum(orders)::float8 AS orders, sum(sales)::float8 AS sales
         FROM l2_marketing.attribution WHERE active AND ident = ANY($1) AND day BETWEEN $2 AND $3 GROUP BY day ORDER BY day`,
      [[...c.tags, ...c.promoCodes], c.startDate, winEnd],
    );
    const byIdent = await this.db.query<{ ident: string; method: string; publisher: string; clicks: number; dpv: number; atc: number; orders: number; sales: number }>(
      `SELECT ident, method, publisher, sum(clicks)::float8 AS clicks, sum(dpv)::float8 AS dpv, sum(atc)::float8 AS atc, sum(orders)::float8 AS orders, sum(sales)::float8 AS sales
         FROM l2_marketing.attribution WHERE active AND ident = ANY($1) AND day BETWEEN $2 AND $3 GROUP BY 1, 2, 3 ORDER BY sales DESC`,
      [[...c.tags, ...c.promoCodes], c.startDate, winEnd],
    );
    const sends = await this.db.query<{ sendDate: string; subject: string; delivered: number; opens: number; clicks: number; unsubs: number }>(
      `SELECT send_date::text AS "sendDate", subject, delivered::float8 AS delivered, opens::float8 AS opens, clicks::float8 AS clicks, unsubs::float8 AS unsubs
         FROM l2_marketing.edm_sends WHERE active AND campaign_code = $1 ORDER BY send_date`,
      [c.code],
    );
    const tot = sends.reduce((s, x) => ({ delivered: s.delivered + x.delivered, opens: s.opens + x.opens, clicks: s.clicks + x.clicks, unsubs: s.unsubs + x.unsubs }), { delivered: 0, opens: 0, clicks: 0, unsubs: 0 });
    const mine = await this.isMine(user, c);
    const decideBlock = c.status === 'submitted' ? await this.canDecide(user, c) : '不在待审批状态';
    const parents = new Map((await this.mdm.parentList()).map((p) => [p.asin, p.name]));
    return {
      ...this.summarize(c, attr, today),
      parentNames: c.parentAsins.map((a) => ({ asin: a, name: parents.get(a) ?? a })),
      windowEnd: winEnd,
      daily,
      byIdent: byIdent.map((r) => ({ ...r, sales: r2(r.sales), cvr: r4(div(r.orders, r.clicks)) })),
      unusedIdents: [...c.tags, ...c.promoCodes].filter((i) => !byIdent.some((r) => r.ident === i)),
      edm: sends.length
        ? { sends, ...tot, openRate: r4(div(tot.opens, tot.delivered)), clickRate: r4(div(tot.clicks, tot.delivered)), unsubRate: r4(div(tot.unsubs, tot.delivered)) }
        : null,
      can: {
        edit: mine && ['draft', 'rejected'].includes(c.status),
        submit: mine && ['draft', 'rejected'].includes(c.status),
        decide: c.status === 'submitted' && !decideBlock,
        decideBlock: c.status === 'submitted' ? decideBlock : null,
        close: mine && c.status === 'approved' && c.endDate < today,
      },
    };
  }

  // ───────── 月度指标（按人）─────────

  /** 当月归因明细中没有对应活动的标识（标签 / 优惠码没登记到活动，或超出活动归因窗口）。 */
  async unlinked(period: string) {
    return this.db.query<{ ident: string; method: string; publisher: string; days: number; clicks: number; orders: number; sales: number; firstDay: string; lastDay: string }>(
      `SELECT a.ident, a.method, a.publisher, count(DISTINCT a.day)::int AS days, sum(a.clicks)::float8 AS clicks, sum(a.orders)::float8 AS orders, round(sum(a.sales), 2)::float8 AS sales,
              min(a.day)::text AS "firstDay", max(a.day)::text AS "lastDay"
         FROM l2_marketing.attribution a
        WHERE a.active AND a.period = $1
          AND NOT EXISTS (SELECT 1 FROM l2_marketing.campaigns c WHERE c.status <> 'rejected' AND a.ident = ANY(c.tags || c.promo_codes)
                           AND a.day BETWEEN c.start_date AND c.end_date + ${ATTRIBUTION_WINDOW_DAYS})
        GROUP BY 1, 2, 3 ORDER BY sales DESC`,
      [period],
    );
  }

  /**
   * 按人汇总当月指标：
   * - EDM：负责人当月发送的 Σ 唯一打开 / 点击 / 退订 ÷ Σ 送达（先聚合后相除）；
   * - 会员：负责人名下平台的 Σ(新增 − 流失)、Σ 活跃 ÷ Σ 期末；
   * - 归因销售额：当月落在负责人活动归因窗口内的归因销售额（EDM 活动与其他渠道分列）；
   * - 获客成本：当月结束且已结案活动的 Σ 实际成本 ÷ Σ 归因订单（未结案的不计，促使及时复盘）。
   */
  async personMetrics(period: string) {
    const first = `${period}-01`;
    const last = lastDay(period);
    const edm = await this.db.query<{ emp: string; delivered: number; opens: number; clicks: number; unsubs: number; sends: number }>(
      `SELECT owner_emp_no AS emp, sum(delivered)::float8 AS delivered, sum(opens)::float8 AS opens, sum(clicks)::float8 AS clicks, sum(unsubs)::float8 AS unsubs, count(*)::int AS sends
         FROM l2_marketing.edm_sends WHERE active AND period = $1 GROUP BY 1`,
      [period],
    );
    const members = await this.db.query<{ emp: string; joined: number; left: number; active: number; end: number; platforms: number }>(
      `SELECT owner_emp_no AS emp, sum(joined)::float8 AS joined, sum(left_count)::float8 AS left, sum(active_count)::float8 AS active, sum(members_end)::float8 AS "end", count(*)::int AS platforms
         FROM l2_marketing.member_monthly WHERE active AND month = $1 GROUP BY 1`,
      [period],
    );
    const attr = await this.db.query<{ emp: string; edm: boolean; orders: number; sales: number }>(
      `SELECT e.emp_no AS emp, (c.channel = 'edm') AS edm, sum(a.orders)::float8 AS orders, sum(a.sales)::float8 AS sales
         FROM l2_marketing.campaigns c JOIN platform_org.employees e ON e.id = c.owner_id
         JOIN l2_marketing.attribution a ON a.active AND a.ident = ANY(c.tags || c.promo_codes) AND a.day BETWEEN c.start_date AND c.end_date + ${ATTRIBUTION_WINDOW_DAYS}
        WHERE c.status IN ('approved', 'closed') AND a.day BETWEEN $1::date AND $2::date GROUP BY 1, 2`,
      [first, last],
    );
    const closed = await this.db.query<{ id: number; emp: string; cost: number }>(
      `SELECT c.id::int, e.emp_no AS emp, c.actual_cost::float8 AS cost FROM l2_marketing.campaigns c JOIN platform_org.employees e ON e.id = c.owner_id
        WHERE c.status = 'closed' AND c.end_date BETWEEN $1::date AND $2::date`,
      [first, last],
    );
    const ca = await this.attrByCampaign(closed.map((c) => c.id));
    const emps = [...new Set([...edm.map((r) => r.emp), ...members.map((r) => r.emp), ...attr.map((r) => r.emp), ...closed.map((r) => r.emp)])].sort();
    const names = new Map(
      (await this.db.query<{ empNo: string; name: string }>(`SELECT emp_no AS "empNo", name FROM platform_org.employees WHERE emp_no = ANY($1)`, [emps])).map((r) => [r.empNo, r.name]),
    );
    return emps.map((emp) => {
      const e = edm.find((r) => r.emp === emp);
      const m = members.find((r) => r.emp === emp);
      const cl = closed.filter((r) => r.emp === emp);
      const clOrders = cl.reduce((s, r) => s + (ca.get(r.id)?.orders ?? 0), 0);
      const clCost = cl.reduce((s, r) => s + r.cost, 0);
      const sumA = (isEdm: boolean) => attr.filter((r) => r.emp === emp && r.edm === isEdm).reduce((s, r) => ({ orders: s.orders + r.orders, sales: s.sales + r.sales }), { orders: 0, sales: 0 });
      const ae = sumA(true);
      const ao = sumA(false);
      return {
        empNo: emp,
        name: names.get(emp) ?? emp,
        edm: e ? { sends: e.sends, delivered: e.delivered, openRate: r4(div(e.opens, e.delivered)), clickRate: r4(div(e.clicks, e.delivered)), unsubRate: r4(div(e.unsubs, e.delivered)) } : null,
        members: m ? { platforms: m.platforms, net: m.joined - m.left, joined: m.joined, left: m.left, end: m.end, activeRate: r4(div(m.active, m.end)) } : null,
        edmSales: r2(ae.sales),
        edmOrders: ae.orders,
        campaignSales: r2(ao.sales),
        campaignOrders: ao.orders,
        closed: cl.length ? { campaigns: cl.length, cost: r2(clCost), orders: clOrders, cpa: r4(div(clCost, clOrders)) } : null,
      };
    });
  }

  /** 月度总览：渠道汇总（成本按活动天数摊到当月，未结案按预算）、按人指标、会员平台、未归属标识。 */
  async overview(period?: string) {
    const periods = await this.periods();
    const p = period && PERIOD_RE.test(period) ? period : periods[0];
    if (!p) return { periods, period: null, channels: [], people: [], platforms: [], unlinked: [], trend: [] };
    const first = `${p}-01`;
    const last = lastDay(p);
    const channels = await this.db.query<{ channel: string; campaigns: number; orders: number; sales: number; cost: number }>(
      `SELECT c.channel, count(DISTINCT c.id)::int AS campaigns, coalesce(sum(a.orders), 0)::float8 AS orders, round(coalesce(sum(a.sales), 0), 2)::float8 AS sales,
              (SELECT round(coalesce(sum(coalesce(x.actual_cost, x.budget) * (least(x.end_date, $2::date) - greatest(x.start_date, $1::date) + 1) / (x.end_date - x.start_date + 1)), 0), 2)::float8
                 FROM l2_marketing.campaigns x
                WHERE x.channel = c.channel AND x.status IN ('approved', 'closed') AND x.start_date <= $2::date AND x.end_date >= $1::date) AS cost
         FROM l2_marketing.campaigns c
         LEFT JOIN l2_marketing.attribution a ON a.active AND a.ident = ANY(c.tags || c.promo_codes)
          AND a.day BETWEEN greatest(c.start_date, $1::date) AND least(c.end_date + ${ATTRIBUTION_WINDOW_DAYS}, $2::date)
        WHERE c.status IN ('approved', 'closed') AND c.start_date <= $2::date AND c.end_date + ${ATTRIBUTION_WINDOW_DAYS} >= $1::date
        GROUP BY 1 ORDER BY sales DESC`,
      [first, last],
    );
    const platforms = await this.db.query<{ platform: string; kind: string; ownerEmpNo: string; membersEnd: number; joined: number; left: number; active: number }>(
      `SELECT platform, kind, owner_emp_no AS "ownerEmpNo", members_end::float8 AS "membersEnd", joined::float8 AS joined, left_count::float8 AS left, active_count::float8 AS active
         FROM l2_marketing.member_monthly WHERE active AND month = $1 ORDER BY kind, platform`,
      [p],
    );
    const trend = await this.db.query<{ month: string; membersEnd: number; joined: number; left: number; active: number }>(
      `SELECT month, sum(members_end)::float8 AS "membersEnd", sum(joined)::float8 AS joined, sum(left_count)::float8 AS left, sum(active_count)::float8 AS active
         FROM l2_marketing.member_monthly WHERE active AND month <= $1 GROUP BY 1 ORDER BY 1 DESC LIMIT 6`,
      [p],
    );
    const [people, unlinked] = await Promise.all([this.personMetrics(p), this.unlinked(p)]);
    return {
      periods,
      period: p,
      channels: channels.map((c) => ({ ...c, channelName: CHANNELS[c.channel], roas: r4(div(c.sales, c.cost)) })),
      people,
      platforms: platforms.map((x) => ({ ...x, activeRate: r4(div(x.active, x.membersEnd)), net: x.joined - x.left })),
      trend: trend.reverse(),
      unlinked,
    };
  }

  /** 专项指标（类型“营销”）：供绩效考核取数。 */
  async kpiInputs(period: string) {
    const people = await this.personMetrics(period);
    return people.map((p) => {
      const m: Record<string, number> = {};
      if (p.edm) {
        if (p.edm.openRate != null) m['邮件打开率'] = p.edm.openRate;
        if (p.edm.clickRate != null) m['邮件点击率'] = p.edm.clickRate;
        if (p.edm.unsubRate != null) m['退订率'] = p.edm.unsubRate;
      }
      if (p.edm || p.edmSales) m['EDM归因销售额'] = p.edmSales;
      if (p.members) {
        m['会员净增长'] = p.members.net;
        if (p.members.activeRate != null) m['会员活跃率'] = p.members.activeRate;
      }
      if (p.campaignSales || p.closed) m['活动归因销售额'] = p.campaignSales;
      if (p.closed?.cpa != null) m['获客成本'] = p.closed.cpa;
      return { type: '营销', subject: p.empNo, metrics: m };
    }).filter((x) => Object.keys(x.metrics).length);
  }

  // ───────── 待办数据 ─────────

  async pendingApprovals(user: AuthUser) {
    const rows = await this.db.query<CampaignRow>(`${CAMPAIGN_SELECT} WHERE c.status = 'submitted' ORDER BY c.submitted_at`);
    const out: CampaignRow[] = [];
    for (const c of rows) if (!(await this.canDecide(user, c))) out.push(c);
    return out;
  }

  async allPending() {
    return this.db.query<CampaignRow>(`${CAMPAIGN_SELECT} WHERE c.status = 'submitted' ORDER BY c.submitted_at`);
  }

  /** 已结束未结案（负责人；employeeId 为空 = 全部）。 */
  async dueClose(employeeId: string | null) {
    return this.db.query<CampaignRow>(
      `${CAMPAIGN_SELECT} WHERE c.status = 'approved' AND c.end_date < (now() AT TIME ZONE '${TZ}')::date AND ($1::uuid IS NULL OR c.owner_id = $1) ORDER BY c.end_date`,
      [employeeId],
    );
  }
}
