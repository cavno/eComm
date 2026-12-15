import { BadRequestException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { DbService } from '../db/db.service';
import { commit, prepare } from '../ingest/engine';
import { IngestRegistry } from '../ingest/ingest.registry';
import { Credentials, SpApiClient, SpApiError, SpApiThrottled } from './spapi.client';
import { ADS_ENDPOINT, economicsQuery, REGION_ENDPOINT, REVIEW_MARKETPLACES, SP_REPORTS, SpReport } from './spapi.reports';

export interface Account {
  id: number;
  shopCode: string;
  region: string;
  marketplaceIds: string[];
  refreshTokenEnv: string;
  reports: string[];
  active: boolean;
  /** Amazon Ads API 广告账户（profile）与广告授权 refresh token 的环境变量名；不填则不拉广告报告 */
  adsProfileId?: string | null;
  adsRefreshTokenEnv?: string | null;
}

interface Job {
  id: number;
  accountId: number;
  reportCode: string;
  reportType: string;
  importer: string;
  dataStart: string | null;
  dataEnd: string | null;
  status: string;
  reportId: string | null;
  documentId: string | null;
  attempts: number;
  /** mode = api 的子任务：{ asin, marketplaceId }；mode = kiosk：{ start, end, page, paginationToken? } */
  params: JobParams | null;
}

interface JobParams {
  asin?: string;
  marketplaceId?: string;
  start?: string;
  end?: string;
  page?: number;
  paginationToken?: string;
}

const MAX_ATTEMPTS = 5;
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const POLL_MS = [30_000, 60_000, 120_000, 300_000, 600_000];

/**
 * 数据连接器（SP-API 接入评估 §4）：登记授权店铺 → 每天按报告清单排任务 → 推进任务（请求报告、轮询、下载、交给导入器）。
 * 推进是分步的（每次 tick 每个任务只走一步），不在请求里等待亚马逊生成报告；限流与失败按 next_at 顺延。
 * 凭据只从环境变量读：SPAPI_CLIENT_ID / SPAPI_CLIENT_SECRET，每个店铺的 refresh token 放在登记的变量名下。
 * SPAPI_ENABLED=1 时每 15 分钟自动排任务并推进一次；否则只能在页面上手动触发。
 */
@Injectable()
export class ConnectorService implements OnModuleInit, OnModuleDestroy {
  env: Record<string, string | undefined> = process.env;
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly db: DbService,
    private readonly ingest: IngestRegistry,
    private readonly audit: AuditService,
    private readonly client: SpApiClient,
  ) {}

  onModuleInit() {
    if (this.env.SPAPI_ENABLED !== '1') return;
    this.timer = setInterval(() => void this.cycle().catch(() => undefined), 15 * 60_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** 定时一轮：排今天的任务，再推进到期任务。 */
  async cycle() {
    if (this.running) return null;
    this.running = true;
    try {
      const planned = await this.plan();
      const ticked = await this.tick();
      return { planned, ...ticked };
    } finally {
      this.running = false;
    }
  }

  credentialsStatus() {
    return {
      clientId: !!this.env.SPAPI_CLIENT_ID,
      clientSecret: !!this.env.SPAPI_CLIENT_SECRET,
      adsClientId: !!this.env.ADS_CLIENT_ID,
      adsClientSecret: !!this.env.ADS_CLIENT_SECRET,
      enabled: this.env.SPAPI_ENABLED === '1',
    };
  }

  /** Ads API 凭据：应用 ADS_CLIENT_ID / ADS_CLIENT_SECRET + 店铺登记的广告 refresh token 变量 */
  private adsCreds(a: Pick<Account, 'adsRefreshTokenEnv'>): Credentials {
    const clientId = this.env.ADS_CLIENT_ID;
    const clientSecret = this.env.ADS_CLIENT_SECRET;
    const refreshToken = a.adsRefreshTokenEnv ? this.env[a.adsRefreshTokenEnv] : undefined;
    const miss = [!clientId && 'ADS_CLIENT_ID', !clientSecret && 'ADS_CLIENT_SECRET', !refreshToken && (a.adsRefreshTokenEnv || '广告 refresh token 变量名（未登记）')].filter(Boolean);
    if (miss.length) throw new SpApiError(`服务器缺少环境变量：${miss.join('、')}`, 0, null);
    return { clientId: clientId!, clientSecret: clientSecret!, refreshToken: refreshToken! };
  }

  /** 列出广告授权下的广告账户（登记店铺时选 profileId 用）。 */
  async adsProfiles(input: { region?: string; refreshTokenEnv?: string }) {
    if (!input.region || !ADS_ENDPOINT[input.region]) throw new BadRequestException('区域应为 na（北美）/ eu（欧洲）/ fe（远东）');
    const env = (input.refreshTokenEnv ?? '').trim();
    if (!/^[A-Z][A-Z0-9_]*$/.test(env)) throw new BadRequestException('请填写广告 refresh token 的环境变量名（如 ADS_REFRESH_TOKEN_NA）');
    let c: Credentials;
    try {
      c = this.adsCreds({ adsRefreshTokenEnv: env });
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    this.client.take('adsProfiles', `ads|${input.region}|${env}`);
    const list = await this.client.adsProfiles(c, input.region);
    return list.map((p) => ({
      profileId: String(p.profileId),
      countryCode: p.countryCode,
      currencyCode: p.currencyCode,
      timezone: p.timezone,
      marketplaceId: p.accountInfo?.marketplaceStringId ?? '',
      type: p.accountInfo?.type ?? '',
      name: p.accountInfo?.name ?? '',
    }));
  }

  private creds(a: Account): Credentials {
    const clientId = this.env.SPAPI_CLIENT_ID;
    const clientSecret = this.env.SPAPI_CLIENT_SECRET;
    const refreshToken = this.env[a.refreshTokenEnv];
    const miss = [!clientId && 'SPAPI_CLIENT_ID', !clientSecret && 'SPAPI_CLIENT_SECRET', !refreshToken && a.refreshTokenEnv].filter(Boolean);
    if (miss.length) throw new SpApiError(`服务器缺少环境变量：${miss.join('、')}`, 0, null);
    return { clientId: clientId!, clientSecret: clientSecret!, refreshToken: refreshToken! };
  }

  // ───────── 店铺授权登记 ─────────

  async accounts(): Promise<Account[]> {
    return this.db.query<Account>(
      `SELECT id, shop_code AS "shopCode", region, marketplace_ids AS "marketplaceIds", refresh_token_env AS "refreshTokenEnv", reports, active,
              ads_profile_id AS "adsProfileId", ads_refresh_token_env AS "adsRefreshTokenEnv"
         FROM platform_connector.accounts ORDER BY shop_code`,
    );
  }

  async saveAccount(input: Partial<Account>, user: { id: string; username: string }) {
    const shop = (input.shopCode ?? '').trim();
    if (!shop) throw new BadRequestException('请填写店铺编码（与导入批次标签一致，如 玩具店-US）');
    if (!input.region || !REGION_ENDPOINT[input.region]) throw new BadRequestException('区域应为 na（北美）/ eu（欧洲）/ fe（远东）');
    const mk = (input.marketplaceIds ?? []).map((x) => String(x).trim()).filter(Boolean);
    if (!mk.length || mk.some((x) => !/^[A-Z0-9]{10,14}$/.test(x))) throw new BadRequestException('请填写站点 marketplaceId（如美国站 ATVPDKIKX0DER）');
    const env = (input.refreshTokenEnv ?? '').trim();
    if (!/^[A-Z][A-Z0-9_]*$/.test(env)) throw new BadRequestException('refresh token 的环境变量名只能是大写字母、数字、下划线（如 SPAPI_REFRESH_TOKEN_TOYS_US）；不要把 token 本身填在这里');
    const reports = (input.reports ?? []).filter((r) => SP_REPORTS.some((x) => x.code === r));
    const profile = String(input.adsProfileId ?? '').trim() || null;
    const adsEnv = String(input.adsRefreshTokenEnv ?? '').trim() || null;
    if (profile && !/^[0-9]{1,20}$/.test(profile)) throw new BadRequestException('广告账户 profileId 应为数字（在“查询广告账户”里选）');
    if (adsEnv && !/^[A-Z][A-Z0-9_]*$/.test(adsEnv)) throw new BadRequestException('广告 refresh token 的环境变量名只能是大写字母、数字、下划线（如 ADS_REFRESH_TOKEN_NA）；不要把 token 本身填在这里');
    if (!!profile !== !!adsEnv) throw new BadRequestException('广告账户 profileId 与广告 refresh token 变量名要一起填（不拉广告报告时都留空）');
    const [row] = await this.db.query<{ id: number }>(
      `INSERT INTO platform_connector.accounts(shop_code, region, marketplace_ids, refresh_token_env, reports, active, ads_profile_id, ads_refresh_token_env)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (shop_code) DO UPDATE SET region = $2, marketplace_ids = $3, refresh_token_env = $4, reports = $5, active = $6,
         ads_profile_id = $7, ads_refresh_token_env = $8, updated_at = now()
       RETURNING id`,
      [shop, input.region, mk, env, reports, input.active !== false, profile, adsEnv],
    );
    await this.audit.record({
      action: 'connector.account_saved',
      actorId: user.id,
      actorName: user.username,
      objectType: 'connector_account',
      objectId: String(row.id),
      detail: { shop, region: input.region, marketplaceIds: mk, refreshTokenEnv: env, reports, adsProfileId: profile, adsRefreshTokenEnv: adsEnv },
    });
    return { id: row.id };
  }

  // ───────── 排任务 ─────────

  private enabled(a: Account): SpReport[] {
    return SP_REPORTS.filter((r) => !a.reports.length || a.reports.includes(r.code));
  }

  /** 为每个启用的店铺排“今天”的报告任务（同一天同一报告只排一次）。 */
  async plan(today = new Date()): Promise<number> {
    const day = today.toISOString().slice(0, 10);
    const end = new Date(`${day}T00:00:00Z`);
    let n = 0;
    for (const a of (await this.accounts()).filter((x) => x.active)) {
      for (const r of this.enabled(a)) {
        if (r.mode === 'ads' && !a.adsProfileId) continue;
        if (r.mode === 'kiosk') {
          // 按自然月：本月 1 日到昨天；月初 refreshPrevDays 天内（且昨天不是上月末）再查一次上月全月
          const y = new Date(end.getTime() - 86400_000);
          const ranges: [string, string][] = [[`${ymd(y).slice(0, 7)}-01`, ymd(y)]];
          const dom = end.getUTCDate();
          if (dom > 1 && dom <= (r.refreshPrevDays ?? 0)) {
            const pe = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 0));
            ranges.push([`${ymd(pe).slice(0, 7)}-01`, ymd(pe)]);
          }
          for (const [s0, e0] of ranges) {
            const res = await this.db.query(
              `INSERT INTO platform_connector.jobs(account_id, report_code, report_type, importer, plan_key, data_start, data_end, params)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (plan_key) DO NOTHING RETURNING id`,
              [a.id, r.code, r.reportType, r.importer, `${a.id}|${r.code}|${day}|${s0.slice(0, 7)}`, `${s0}T00:00:00Z`, `${e0}T00:00:00Z`, JSON.stringify({ start: s0, end: e0, page: 1 })],
            );
            n += res.length;
          }
          continue;
        }
        if (r.mode === 'api') {
          // 每 everyDays 天一轮（按 UTC 日序号分桶），只在店铺有 Customer Feedback API 支持的站点时排
          if (!a.marketplaceIds.some((m) => REVIEW_MARKETPLACES[m])) continue;
          const bucket = Math.floor(end.getTime() / 86400_000 / (r.everyDays ?? 7));
          const res = await this.db.query(
            `INSERT INTO platform_connector.jobs(account_id, report_code, report_type, importer, plan_key, data_end)
             VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (plan_key) DO NOTHING RETURNING id`,
            [a.id, r.code, r.reportType, r.importer, `${a.id}|${r.code}|p${bucket}`, end.toISOString()],
          );
          n += res.length;
          continue;
        }
        const start = new Date(end.getTime() - r.lookbackDays * 86400_000);
        const res = await this.db.query(
          `INSERT INTO platform_connector.jobs(account_id, report_code, report_type, importer, plan_key, data_start, data_end)
           VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (plan_key) DO NOTHING RETURNING id`,
          [a.id, r.code, r.reportType, r.importer, `${a.id}|${r.code}|${day}`, start.toISOString(), end.toISOString()],
        );
        n += res.length;
      }
    }
    return n;
  }

  // ───────── 推进 ─────────

  /** 推进到期任务：每个任务走一步（请求 → 轮询 → 下载导入）；返回各状态计数。 */
  async tick(limit = 50) {
    const due = await this.db.query<Job>(
      `SELECT id, account_id AS "accountId", report_code AS "reportCode", report_type AS "reportType", importer, data_start AS "dataStart", data_end AS "dataEnd",
              status, report_id AS "reportId", document_id AS "documentId", attempts, params
         FROM platform_connector.jobs WHERE status IN ('pending', 'requested', 'done') AND next_at <= now() ORDER BY next_at, id LIMIT $1`,
      [limit],
    );
    const accounts = new Map((await this.accounts()).map((a) => [a.id, a]));
    const out: Record<string, number> = {};
    for (const j of due) {
      const a = accounts.get(j.accountId)!;
      const r = SP_REPORTS.find((x) => x.code === j.reportCode);
      try {
        if (!r) throw new SpApiError(`报告 ${j.reportCode} 已不在清单中`, 0, null);
        await this.step(j, a, r);
      } catch (e) {
        await this.fail(j, e as Error);
      }
      const [s] = await this.db.query<{ status: string }>(`SELECT status FROM platform_connector.jobs WHERE id = $1`, [j.id]);
      out[s.status] = (out[s.status] ?? 0) + 1;
    }
    return { processed: due.length, byStatus: out };
  }

  private async update(id: number, set: Record<string, unknown>) {
    const keys = Object.keys(set);
    await this.db.query(
      `UPDATE platform_connector.jobs SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`,
      [id, ...keys.map((k) => set[k])],
    );
  }

  private later(ms: number) {
    return new Date(this.client.now() + ms).toISOString();
  }

  private async step(j: Job, a: Account, r: SpReport) {
    if (r.mode === 'ads') return this.adsStep(j, a, r);
    const c = this.creds(a);
    const key = `${a.region}|${a.refreshTokenEnv}`;
    if (j.status === 'pending' && r.mode === 'list') return this.list(j, a, r, c, key);
    if (r.mode === 'kiosk') return this.kiosk(j, a, r, c, key);
    if (r.mode === 'api') return j.params ? this.callApi(j, a, r, c, key) : this.fanOut(j, a, r);
    if (j.status === 'pending') {
      this.client.take('createReport', key);
      const req: { reportType: string; marketplaceIds: string[]; dataStartTime?: string; dataEndTime?: string } = {
        reportType: r.reportType,
        marketplaceIds: r.singleMarketplace ? a.marketplaceIds.slice(0, 1) : a.marketplaceIds,
      };
      if (!r.noWindow && j.dataStart && j.dataEnd) {
        req.dataStartTime = new Date(j.dataStart).toISOString();
        req.dataEndTime = new Date(j.dataEnd).toISOString();
      }
      const { reportId } = await this.client.createReport(c, a.region, req);
      return this.update(j.id, { status: 'requested', report_id: reportId, attempts: 0, error: null, next_at: this.later(POLL_MS[0]) });
    }
    if (j.status === 'requested') {
      this.client.take('getReport', key);
      const rep = await this.client.getReport(c, a.region, j.reportId!);
      if (rep.processingStatus === 'DONE' && rep.reportDocumentId) {
        await this.update(j.id, { status: 'done', document_id: rep.reportDocumentId, attempts: 0, next_at: this.later(0) });
        return this.importDoc({ ...j, status: 'done', documentId: rep.reportDocumentId }, a, r, c, key);
      }
      if (rep.processingStatus === 'CANCELLED') return this.update(j.id, { status: 'skipped', error: '亚马逊取消了报告（通常是时间窗内没有数据）' });
      if (rep.processingStatus === 'FATAL') return this.update(j.id, { status: 'failed', error: '亚马逊生成报告失败（FATAL）' });
      const polls = j.attempts + 1;
      return this.update(j.id, { attempts: polls, next_at: this.later(POLL_MS[Math.min(polls, POLL_MS.length - 1)]) });
    }
    if (j.status === 'done') return this.importDoc(j, a, r, c, key);
  }

  /**
   * Ads API 报告 v3：pending → 请求报告（DAILY、GZIP_JSON，日期 = 时间窗起日 ~ 请求日前一天）；requested → 查状态，COMPLETED 下载导入（覆盖模式，归因回补的旧值被替换）。
   * 同样的请求还在生成时 Ads API 返回 425 并带原报告编号，直接接着查那个报告。
   */
  private async adsStep(j: Job, a: Account, r: SpReport): Promise<void> {
    const c = this.adsCreds(a);
    const key = `ads|${a.region}|${a.adsRefreshTokenEnv}|${a.adsProfileId}`;
    if (j.status === 'pending') {
      this.client.take('adsCreateReport', key);
      const start = ymd(new Date(j.dataStart!));
      const end = ymd(new Date(new Date(j.dataEnd!).getTime() - 86400_000));
      const body = {
        name: `eComm OS ${r.code} ${a.shopCode} ${start}~${end}`,
        startDate: start,
        endDate: end,
        configuration: { adProduct: r.ads!.adProduct, groupBy: r.ads!.groupBy, columns: r.ads!.columns, reportTypeId: r.reportType, timeUnit: 'DAILY', format: 'GZIP_JSON' },
      };
      const { reportId } = await this.client.adsCreateReport(c, a.region, a.adsProfileId!, body);
      return this.update(j.id, { status: 'requested', report_id: reportId, attempts: 0, error: null, next_at: this.later(POLL_MS[0]) });
    }
    if (j.status === 'requested' || j.status === 'done') {
      this.client.take('adsGetReport', key);
      const rep = await this.client.adsGetReport(c, a.region, a.adsProfileId!, j.reportId!);
      if (rep.status === 'COMPLETED' && rep.url) {
        const content = await this.client.download({ url: rep.url });
        const fileName = `${r.reportType}_${a.shopCode}_${ymd(new Date(j.dataStart!))}_${ymd(new Date(j.dataEnd!))}.json`;
        return this.importContent(j, r, fileName, content, a.shopCode);
      }
      if (rep.status === 'FAILED') return this.update(j.id, { status: 'failed', error: `Ads API 报告生成失败：${rep.failureReason ?? '未说明原因'}` });
      const polls = j.attempts + 1;
      return this.update(j.id, { attempts: polls, next_at: this.later(POLL_MS[Math.min(polls, POLL_MS.length - 1)]) });
    }
  }

  /**
   * Data Kiosk 查询：pending → createQuery；requested → getQuery（DONE 有数据文档则下载导入，有下一页则排下一页任务）；done → getDocument 下载导入。
   * 第一页按“隔离”导入（同月同店铺整体替换，当月累计每天刷新），后续页按“合并”追加。
   */
  private async kiosk(j: Job, a: Account, r: SpReport, c: Credentials, key: string): Promise<void> {
    const p = j.params ?? {};
    if (j.status === 'pending') {
      this.client.take('createQuery', key);
      const query = economicsQuery(p.start!, p.end!, a.marketplaceIds);
      const { queryId } = await this.client.createQuery(c, a.region, p.paginationToken ? { query, paginationToken: p.paginationToken } : { query });
      return this.update(j.id, { status: 'requested', report_id: queryId, attempts: 0, error: null, next_at: this.later(POLL_MS[0]) });
    }
    if (j.status === 'requested') {
      this.client.take('getQuery', key);
      const q = await this.client.getQuery(c, a.region, j.reportId!);
      if (q.processingStatus === 'DONE' || q.processingStatus === 'FATAL') {
        if (q.errorDocumentId) {
          this.client.take('getDocument', key);
          const doc = await this.client.getDocument(c, a.region, q.errorDocumentId);
          const text = (await this.client.download({ url: doc.documentUrl })).toString('utf8');
          return this.update(j.id, { status: 'failed', error: `Data Kiosk 查询出错：${text.slice(0, 300)}` });
        }
        if (q.processingStatus === 'FATAL') return this.update(j.id, { status: 'failed', error: 'Data Kiosk 查询失败（FATAL）' });
        if (q.pagination?.nextToken) {
          const page = (p.page ?? 1) + 1;
          await this.db.query(
            `INSERT INTO platform_connector.jobs(account_id, report_code, report_type, importer, plan_key, data_start, data_end, params)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (plan_key) DO NOTHING`,
            [a.id, r.code, r.reportType, r.importer, `${a.id}|${r.code}|job${j.id}|p${page}`, j.dataStart, j.dataEnd, JSON.stringify({ ...p, page, paginationToken: q.pagination.nextToken })],
          );
        }
        if (!q.dataDocumentId) return this.update(j.id, { status: 'skipped', rows: 0, error: '查询区间内没有数据' });
        await this.update(j.id, { status: 'done', document_id: q.dataDocumentId, attempts: 0, next_at: this.later(0) });
        return this.kiosk({ ...j, status: 'done', documentId: q.dataDocumentId }, a, r, c, key);
      }
      if (q.processingStatus === 'CANCELLED') return this.update(j.id, { status: 'skipped', error: 'Data Kiosk 查询被取消' });
      const polls = j.attempts + 1;
      return this.update(j.id, { attempts: polls, next_at: this.later(POLL_MS[Math.min(polls, POLL_MS.length - 1)]) });
    }
    if (j.status === 'done') {
      this.client.take('getDocument', key);
      const doc = await this.client.getDocument(c, a.region, j.documentId!);
      const content = await this.client.download({ url: doc.documentUrl });
      const fileName = `economics_${a.shopCode}_${p.start}_${p.end}_p${p.page ?? 1}.jsonl`;
      return this.importContent(j, r, fileName, content, a.shopCode, (p.page ?? 1) > 1 ? 'merge' : (r.importMode ?? 'merge'));
    }
  }

  /** 结算报告：列出近期已生成的报告，每个文档一个任务（plan_key 按文档去重），本任务记为已处理。 */
  private async list(j: Job, a: Account, r: SpReport, c: Credentials, key: string) {
    this.client.take('getReports', key);
    const since = new Date(this.client.now() - r.lookbackDays * 86400_000).toISOString();
    const { reports } = await this.client.getReports(c, a.region, { reportTypes: [r.reportType], createdSince: since });
    let n = 0;
    for (const rep of reports ?? []) {
      if (!rep.reportDocumentId) continue;
      const res = await this.db.query(
        `INSERT INTO platform_connector.jobs(account_id, report_code, report_type, importer, plan_key, data_start, data_end, status, report_id, document_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'done',$8,$9) ON CONFLICT (plan_key) DO NOTHING RETURNING id`,
        [a.id, r.code, r.reportType, r.importer, `${a.id}|${r.code}|doc:${rep.reportDocumentId}`, rep.dataStartTime ?? null, rep.dataEndTime ?? null, rep.reportId, rep.reportDocumentId],
      );
      n += res.length;
    }
    await this.update(j.id, { status: n ? 'imported' : 'skipped', rows: n, error: n ? null : '没有新的结算报告' });
  }

  /** 按 ASIN 的接口：店铺 Listing 的子 ASIN × 支持的站点各一个子任务（plan_key 按本任务去重），本任务记为已处理。 */
  private async fanOut(j: Job, a: Account, r: SpReport) {
    const markets = a.marketplaceIds.filter((m) => REVIEW_MARKETPLACES[m]);
    const asins = (await this.db.query<{ asin: string }>(`SELECT DISTINCT asin FROM platform_mdm.listings WHERE shop_code = $1 AND asin ~ '^[A-Z0-9]{10}$' ORDER BY asin`, [a.shopCode])).map((x) => x.asin);
    let n = 0;
    for (const asin of asins)
      for (const m of markets) {
        const res = await this.db.query(
          `INSERT INTO platform_connector.jobs(account_id, report_code, report_type, importer, plan_key, data_end, params)
           VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (plan_key) DO NOTHING RETURNING id`,
          [a.id, r.code, r.reportType, r.importer, `${a.id}|${r.code}|job${j.id}|${asin}|${m}`, j.dataEnd, JSON.stringify({ asin, marketplaceId: m })],
        );
        n += res.length;
      }
    await this.update(j.id, { status: n ? 'imported' : 'skipped', rows: n, error: n ? null : `主数据里没有店铺 ${a.shopCode} 的 Listing（子 ASIN）` });
  }

  private async callApi(j: Job, a: Account, r: SpReport, c: Credentials, key: string) {
    const { asin, marketplaceId } = j.params as { asin: string; marketplaceId: string };
    this.client.take('customerFeedback', key);
    let body: string;
    try {
      body = await this.client.getRaw(c, a.region, r.path!.replace('{asin}', encodeURIComponent(asin)), { marketplaceId, ...(r.query ?? {}) });
    } catch (e) {
      // 404 / 400：该 ASIN 在该站点没有足够的 Review（亚马逊不返回主题），不是故障
      if (e instanceof SpApiError && (e.status === 404 || e.status === 400)) return this.update(j.id, { status: 'skipped', rows: 0, error: `${asin} ${REVIEW_MARKETPLACES[marketplaceId]}：${e.message}` });
      throw e;
    }
    const fileName = `${r.code}_${asin}_${REVIEW_MARKETPLACES[marketplaceId]}_${new Date(this.client.now()).toISOString().slice(0, 10)}${r.ext}`;
    return this.importContent(j, r, fileName, Buffer.from(body, 'utf8'), '');
  }

  private async importDoc(j: Job, a: Account, r: SpReport, c: Credentials, key: string) {
    this.client.take('getReportDocument', key);
    const doc = await this.client.getReportDocument(c, a.region, j.documentId!);
    const content = await this.client.download(doc);
    const fileName = `${r.reportType}_${a.shopCode}_${j.documentId}${r.ext}`;
    return this.importContent(j, r, fileName, content, a.shopCode);
  }

  /** 文件交给导入器（与手动上传同一引擎）：相同文件跳过，按报告的导入模式（缺省合并）写入，记审计。 */
  private async importContent(j: Job, r: SpReport, fileName: string, content: Buffer, label: string, mode = r.importMode ?? 'merge') {
    const importer = this.ingest.get(r.importer);
    if (!importer) throw new SpApiError(`导入器 ${r.importer} 未登记`, 0, null);
    let p = await prepare(importer, { fileName, content, label });
    // 卖家绩效 V1、全部 Listing 报告没有快照日期时，以请求日为快照日
    if (p.parsed.fatal && /快照日/.test(p.parsed.fatal) && j.dataEnd && label) p = await prepare(importer, { fileName, content, label: `${label}@${new Date(j.dataEnd).toISOString().slice(0, 10)}` });
    if (p.parsed.fatal || !p.parsed.rows.length) return this.update(j.id, { status: 'skipped', rows: 0, error: p.parsed.fatal ?? '报告里没有数据行' });
    const dup = await this.db.query<{ id: string }>(`SELECT id FROM platform_ingest.batches WHERE importer = $1 AND file_sha256 = $2 AND label = $3 AND status = 'active' LIMIT 1`, [importer.code, p.sha256, p.label]);
    if (dup.length) return this.update(j.id, { status: 'imported', batch_id: Number(dup[0].id), rows: 0, error: '与已导入的文件相同，跳过' });
    const out = await this.db.tx((cl) => commit(cl, importer, p, { fileName, mode, userId: null }));
    await this.audit.record({
      action: 'ingest.batch_committed',
      actorName: 'SP-API 连接器',
      objectType: 'ingest_batch',
      objectId: String(out.batchId),
      detail: { importer: importer.code, fileName, mode, label: p.label, job: j.id, ...out.stats },
    });
    await this.update(j.id, { status: 'imported', batch_id: out.batchId, rows: out.stats.inserted, error: null });
  }

  private async fail(j: Job, e: Error) {
    if (e instanceof SpApiThrottled) return this.update(j.id, { next_at: this.later(e.waitMs), error: e.message });
    const attempts = j.attempts + 1;
    const retry = e instanceof SpApiError ? e.retryAfterMs : 300_000;
    if (retry == null || attempts >= MAX_ATTEMPTS) return this.update(j.id, { status: 'failed', attempts, error: e.message });
    await this.update(j.id, { attempts, error: e.message, next_at: this.later(retry * 2 ** (attempts - 1)) });
  }

  // ───────── 查看与人工处理 ─────────

  async status() {
    const accounts = await this.accounts();
    const jobs = await this.db.query(
      `SELECT j.id::int, a.shop_code AS "shopCode", j.report_code AS "reportCode", j.report_type AS "reportType", j.importer, j.status,
              j.data_start AS "dataStart", j.data_end AS "dataEnd", j.batch_id::int AS "batchId", j.rows, j.attempts, j.next_at AS "nextAt", j.error, j.params,
              j.created_at AS "createdAt", j.updated_at AS "updatedAt"
         FROM platform_connector.jobs j JOIN platform_connector.accounts a ON a.id = j.account_id ORDER BY j.created_at DESC, j.id DESC LIMIT 200`,
    );
    return {
      credentials: this.credentialsStatus(),
      reports: SP_REPORTS.map((r) => ({ code: r.code, name: r.name, reportType: r.reportType, importer: r.importer, mode: r.mode, lookbackDays: r.lookbackDays, everyDays: r.everyDays ?? null })),
      accounts: accounts.map((a) => ({ ...a, tokenPresent: !!this.env[a.refreshTokenEnv], adsTokenPresent: a.adsRefreshTokenEnv ? !!this.env[a.adsRefreshTokenEnv] : null })),
      jobs,
    };
  }

  /** 失败 / 跳过的任务重新排队（从头请求）。 */
  async retry(id: number, user: { id: string; username: string }) {
    const [j] = await this.db.query<{ status: string; reportCode: string }>(`SELECT status, report_code AS "reportCode" FROM platform_connector.jobs WHERE id = $1`, [id]);
    if (!j) throw new NotFoundException('任务不存在');
    if (j.status !== 'failed' && j.status !== 'skipped') throw new BadRequestException('只有失败或跳过的任务可以重试');
    const fromDoc = await this.db.query<{ d: string | null }>(`SELECT document_id AS d FROM platform_connector.jobs WHERE id = $1`, [id]);
    await this.update(id, { status: fromDoc[0].d ? 'done' : 'pending', attempts: 0, error: null, next_at: this.later(0) });
    await this.audit.record({ action: 'connector.job_retried', actorId: user.id, actorName: user.username, objectType: 'connector_job', objectId: String(id), detail: { report: j.reportCode } });
    return { ok: true };
  }
}
