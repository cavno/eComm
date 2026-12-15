import { Injectable } from '@nestjs/common';
import { gunzipSync } from 'node:zlib';
import { ADS_ENDPOINT, ADS_TOKEN_URL, LWA_TOKEN_URL, REGION_ENDPOINT, USAGE_PLAN } from './spapi.reports';

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

/** SP-API 调用失败。retryAfterMs 有值表示可稍后重试（限流 429、服务端 5xx）。 */
export class SpApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs: number | null,
  ) {
    super(message);
  }
}

/** 调用配额用尽：任务顺延 waitMs 后再试。 */
export class SpApiThrottled extends Error {
  constructor(readonly waitMs: number) {
    super(`调用配额用尽，${Math.ceil(waitMs / 1000)} 秒后再试`);
  }
}

export interface Credentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

/**
 * 亚马逊 SP-API 最小客户端：LWA 换 access token（缓存到过期前 1 分钟）、只读 GET 接口、Reports API 2021-06-30 的
 * createReport / getReport / getReports / getReportDocument、Data Kiosk 的 createQuery / getQuery / getDocument 与文档下载（GZIP 解压、按 Content-Type 的字符集转 UTF-8）。
 * 2023-10 起 SP-API 不再需要 AWS SigV4 签名，只带 x-amz-access-token。fetchImpl 可替换，便于离线测试。
 */
@Injectable()
export class SpApiClient {
  fetchImpl: FetchLike = (url, init) => fetch(url, init) as unknown as ReturnType<FetchLike>;
  now: () => number = () => Date.now();
  private readonly tokens = new Map<string, { token: string; exp: number }>();
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  /** 令牌桶：按官方 usage plan 取一个调用额度，不够时抛 SpApiThrottled（不阻塞）。 */
  take(op: keyof typeof USAGE_PLAN, key: string) {
    const plan = USAGE_PLAN[op];
    const k = `${op}|${key}`;
    const t = this.now();
    const b = this.buckets.get(k) ?? { tokens: plan.burst, at: t };
    b.tokens = Math.min(plan.burst, b.tokens + ((t - b.at) / 1000) * plan.rate);
    b.at = t;
    if (b.tokens < 1) {
      this.buckets.set(k, b);
      throw new SpApiThrottled(Math.ceil(((1 - b.tokens) / plan.rate) * 1000));
    }
    b.tokens -= 1;
    this.buckets.set(k, b);
  }

  resetLimits() {
    this.buckets.clear();
    this.tokens.clear();
  }

  async accessToken(c: Credentials, tokenUrl = LWA_TOKEN_URL): Promise<string> {
    const hit = this.tokens.get(c.refreshToken);
    if (hit && hit.exp > this.now() + 60_000) return hit.token;
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: c.refreshToken, client_id: c.clientId, client_secret: c.clientSecret }).toString();
    const r = await this.fetchImpl(tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' }, body });
    const text = await r.text();
    if (r.status !== 200) throw new SpApiError(`LWA 换取 access token 失败（HTTP ${r.status}）：${text.slice(0, 200)}`, r.status, r.status >= 500 ? 60_000 : null);
    const j = JSON.parse(text) as { access_token: string; expires_in: number };
    this.tokens.set(c.refreshToken, { token: j.access_token, exp: this.now() + (j.expires_in ?? 3600) * 1000 });
    return j.access_token;
  }

  private async call<T>(c: Credentials, region: string, method: string, path: string, body?: unknown): Promise<T> {
    const base = REGION_ENDPOINT[region];
    if (!base) throw new SpApiError(`未知区域：${region}`, 0, null);
    const token = await this.accessToken(c);
    const r = await this.fetchImpl(`${base}${path}`, {
      method,
      headers: { 'x-amz-access-token': token, 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'eComm-OS/1.0 (Language=TypeScript)' },
      body: body == null ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    if (r.status >= 200 && r.status < 300) return (text ? JSON.parse(text) : {}) as T;
    const retry = r.status === 429 ? 60_000 : r.status >= 500 ? 120_000 : null;
    let msg = text.slice(0, 300);
    try {
      const e = JSON.parse(text) as { errors?: { code: string; message: string }[] };
      if (e.errors?.length) msg = e.errors.map((x) => `${x.code}: ${x.message}`).join('；');
    } catch {
      /* 非 JSON 响应 */
    }
    throw new SpApiError(`SP-API ${method} ${path.split('?')[0]} 失败（HTTP ${r.status}）：${msg}`, r.status, retry);
  }

  createReport(c: Credentials, region: string, req: { reportType: string; marketplaceIds: string[]; dataStartTime?: string; dataEndTime?: string }) {
    return this.call<{ reportId: string }>(c, region, 'POST', '/reports/2021-06-30/reports', req);
  }

  getReport(c: Credentials, region: string, reportId: string) {
    return this.call<{ reportId: string; processingStatus: 'IN_QUEUE' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED' | 'FATAL'; reportDocumentId?: string }>(
      c,
      region,
      'GET',
      `/reports/2021-06-30/reports/${encodeURIComponent(reportId)}`,
    );
  }

  getReports(c: Credentials, region: string, q: { reportTypes: string[]; createdSince: string; marketplaceIds?: string[] }) {
    const p = new URLSearchParams({ reportTypes: q.reportTypes.join(','), processingStatuses: 'DONE', createdSince: q.createdSince, pageSize: '100' });
    if (q.marketplaceIds?.length) p.set('marketplaceIds', q.marketplaceIds.join(','));
    return this.call<{ reports: { reportId: string; reportDocumentId?: string; dataStartTime?: string; dataEndTime?: string; createdTime?: string }[] }>(
      c,
      region,
      'GET',
      `/reports/2021-06-30/reports?${p}`,
    );
  }

  getReportDocument(c: Credentials, region: string, documentId: string) {
    return this.call<{ reportDocumentId: string; url: string; compressionAlgorithm?: 'GZIP' }>(c, region, 'GET', `/reports/2021-06-30/documents/${encodeURIComponent(documentId)}`);
  }

  // ───────── Amazon Ads API（报告 v3） ─────────

  private async adsCall<T>(c: Credentials, region: string, profileId: string | null, method: string, path: string, body?: unknown, contentType = 'application/json'): Promise<T> {
    const base = ADS_ENDPOINT[region];
    if (!base) throw new SpApiError(`未知区域：${region}`, 0, null);
    const token = await this.accessToken(c, ADS_TOKEN_URL[region]);
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      'amazon-advertising-api-clientid': c.clientId,
      'content-type': contentType,
      accept: 'application/json',
      'user-agent': 'eComm-OS/1.0 (Language=TypeScript)',
    };
    if (profileId) headers['amazon-advertising-api-scope'] = profileId;
    const r = await this.fetchImpl(`${base}${path}`, { method, headers, body: body == null ? undefined : JSON.stringify(body) });
    const text = await r.text();
    if (r.status >= 200 && r.status < 300) return (text ? JSON.parse(text) : {}) as T;
    let msg = text.slice(0, 300);
    try {
      const e = JSON.parse(text) as { code?: string; details?: string; message?: string };
      msg = [e.code, e.details ?? e.message].filter(Boolean).join(': ') || msg;
    } catch {
      /* 非 JSON 响应 */
    }
    // 425：同样的报告请求还在生成，错误信息里带原报告编号
    const dup = r.status === 425 ? /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(text)?.[1] : undefined;
    if (dup) return { reportId: dup, status: 'PENDING', duplicate: true } as T;
    const retry = r.status === 429 || r.status === 425 ? 60_000 : r.status >= 500 ? 120_000 : null;
    throw new SpApiError(`Ads API ${method} ${path.split('?')[0]} 失败（HTTP ${r.status}）：${msg}`, r.status, retry);
  }

  /** 广告授权下可用的广告账户（profile）：profileId、国家、币种、卖家 / 供应商、站点 */
  adsProfiles(c: Credentials, region: string) {
    return this.adsCall<
      { profileId: number; countryCode: string; currencyCode: string; timezone: string; accountInfo?: { marketplaceStringId?: string; id?: string; type?: string; name?: string } }[]
    >(c, region, null, 'GET', '/v2/profiles');
  }

  adsCreateReport(c: Credentials, region: string, profileId: string, body: unknown) {
    return this.adsCall<{ reportId: string; status?: string; duplicate?: boolean }>(c, region, profileId, 'POST', '/reporting/reports', body, 'application/vnd.createasyncreportrequest.v3+json');
  }

  adsGetReport(c: Credentials, region: string, profileId: string, reportId: string) {
    return this.adsCall<{ reportId: string; status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED'; url?: string | null; failureReason?: string | null }>(
      c,
      region,
      profileId,
      'GET',
      `/reporting/reports/${encodeURIComponent(reportId)}`,
    );
  }

  // ───────── Data Kiosk API 2023-11-15 ─────────

  createQuery(c: Credentials, region: string, body: { query: string; paginationToken?: string }) {
    return this.call<{ queryId: string }>(c, region, 'POST', '/dataKiosk/2023-11-15/queries', body);
  }

  getQuery(c: Credentials, region: string, queryId: string) {
    return this.call<{
      queryId: string;
      processingStatus: 'IN_QUEUE' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED' | 'FATAL';
      dataDocumentId?: string;
      errorDocumentId?: string;
      pagination?: { nextToken?: string };
    }>(c, region, 'GET', `/dataKiosk/2023-11-15/queries/${encodeURIComponent(queryId)}`);
  }

  /** 文档地址 5 分钟内有效；压缩时由 Content-Encoding 标明（fetch 自动解压，download 也认 GZIP 头）。 */
  getDocument(c: Credentials, region: string, documentId: string) {
    return this.call<{ documentId: string; documentUrl: string }>(c, region, 'GET', `/dataKiosk/2023-11-15/documents/${encodeURIComponent(documentId)}`);
  }

  /** 只读 GET 接口（如 Customer Feedback API），返回响应原文（导入器按 JSON 原文件解析）。 */
  async getRaw(c: Credentials, region: string, path: string, query: Record<string, string>): Promise<string> {
    const res = await this.call<unknown>(c, region, 'GET', `${path}?${new URLSearchParams(query)}`);
    return JSON.stringify(res);
  }

  /** 下载报告文档（预签名地址，不带 token）：GZIP 解压；非 UTF-8 字符集（如 Cp1252、Shift_JIS）转成 UTF-8。 */
  async download(doc: { url: string; compressionAlgorithm?: string }): Promise<Buffer> {
    const r = await this.fetchImpl(doc.url, { method: 'GET' });
    if (r.status !== 200) throw new SpApiError(`下载报告文档失败（HTTP ${r.status}）`, r.status, r.status >= 500 ? 120_000 : null);
    let buf = Buffer.from(await r.arrayBuffer());
    if (doc.compressionAlgorithm === 'GZIP' || (buf[0] === 0x1f && buf[1] === 0x8b)) buf = gunzipSync(buf);
    const charset = /charset=([\w-]+)/i.exec(r.headers.get('content-type') ?? '')?.[1]?.toLowerCase();
    if (charset && !/^utf-?8$/.test(charset)) {
      const label = charset === 'cp1252' ? 'windows-1252' : charset;
      try {
        buf = Buffer.from(new TextDecoder(label).decode(buf), 'utf8');
      } catch {
        /* 未知字符集按 UTF-8 处理 */
      }
    }
    return buf;
  }
}
