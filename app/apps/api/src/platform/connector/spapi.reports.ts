/**
 * 连接器拉取的 SP-API 报告与对应导入器（SP-API 接入评估 §4、§6 S2）。
 * 只列已经有原格式导入器的报告；文件交给同一个导入器，手动上传与自动拉取结果一致。
 *   mode = create：按日请求一个时间窗（lookbackDays 天，重叠部分靠行指纹去重）
 *   mode = list：亚马逊按周期自动生成、不能请求的报告（结算报告），列出近期已生成的逐个下载
 *   mode = api：不是报告而是按 ASIN 查询的接口（Customer Feedback API），按店铺 Listing 的子 ASIN × 站点拆成子任务，everyDays 天一轮
 *   mode = ads：Amazon Ads API 报告 v3（POST /reporting/reports → GET 状态 → 下载 GZIP_JSON），按店铺登记的广告账户（profile）请求，每天重拉近 lookbackDays 天（归因会回补）
 *   mode = kiosk：Data Kiosk GraphQL 查询（createQuery → getQuery → getDocument），按自然月排：每天查本月 1 日到昨天，月初 refreshPrevDays 天内再查一次上月全月
 */
export interface SpReport {
  code: string;
  name: string;
  reportType: string;
  importer: string;
  mode: 'create' | 'list' | 'api' | 'kiosk' | 'ads';
  /** 时间窗天数（create）或列出最近多少天生成的报告（list） */
  lookbackDays: number;
  /** 交给导入器的文件扩展名（决定按表格 / JSON / XML 读取） */
  ext: '.txt' | '.json' | '.xml' | '.jsonl';
  /** 导入模式：缺省 merge（行指纹相同的跳过）；replace = 行指纹相同的覆盖（订单状态会变）；isolate = 同期同店铺整体替换（Data Kiosk 按月累计） */
  importMode?: 'merge' | 'replace' | 'isolate';
  /** mode = kiosk：月初多少天内再查一次上月全月（费用晚到） */
  refreshPrevDays?: number;
  /** mode = ads：报告配置（adProduct、groupBy、columns；timeUnit 固定 DAILY、format 固定 GZIP_JSON） */
  ads?: { adProduct: 'SPONSORED_PRODUCTS' | 'SPONSORED_DISPLAY' | 'SPONSORED_BRANDS'; groupBy: string[]; columns: string[] };
  /** 不传 dataStartTime / dataEndTime（报告自带固定窗口，如卖家绩效） */
  noWindow?: boolean;
  /** 报告只接受一个站点（全部 Listing 报告）：只传店铺的第一个 marketplaceId */
  singleMarketplace?: boolean;
  /** mode = api：多少天跑一轮（亚马逊每周刷新 Review 主题） */
  everyDays?: number;
  /** mode = api：接口路径（{asin} 替换为子 ASIN） */
  path?: string;
  /** mode = api：额外查询参数 */
  query?: Record<string, string>;
}

export const SP_REPORTS: SpReport[] = [
  { code: 'settlement', name: '结算报告 V2', reportType: 'GET_V2_SETTLEMENT_REPORT_DATA_FLAT_FILE_V2', importer: 'settlement_v2', mode: 'list', lookbackDays: 30, ext: '.txt' },
  { code: 'fba_shipments', name: 'FBA 发货报告', reportType: 'GET_AMAZON_FULFILLED_SHIPMENTS_DATA_GENERAL', importer: 'fba_shipments', mode: 'create', lookbackDays: 3, ext: '.txt' },
  { code: 'feedback', name: '店铺 Feedback', reportType: 'GET_SELLER_FEEDBACK_DATA', importer: 'sp_feedback', mode: 'create', lookbackDays: 30, ext: '.txt' },
  { code: 'fba_returns', name: 'FBA 退货', reportType: 'GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA', importer: 'sp_fba_returns', mode: 'create', lookbackDays: 7, ext: '.txt' },
  { code: 'mfn_returns', name: '自发货退货', reportType: 'GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE', importer: 'sp_mfn_returns', mode: 'create', lookbackDays: 7, ext: '.txt' },
  { code: 'health_v2', name: '卖家绩效 V2（账户健康）', reportType: 'GET_V2_SELLER_PERFORMANCE_REPORT', importer: 'sp_account_health', mode: 'create', lookbackDays: 1, ext: '.json', noWindow: true },
  { code: 'health_v1', name: '卖家绩效 V1（回复时效）', reportType: 'GET_V1_SELLER_PERFORMANCE_REPORT', importer: 'sp_account_health', mode: 'create', lookbackDays: 1, ext: '.xml', noWindow: true },
  { code: 'fba_inventory', name: 'FBA 库存与库龄（库存规划）', reportType: 'GET_FBA_INVENTORY_PLANNING_DATA', importer: 'sp_fba_inventory', mode: 'create', lookbackDays: 1, ext: '.txt', noWindow: true },
  { code: 'reimbursements', name: 'FBA 赔偿', reportType: 'GET_FBA_REIMBURSEMENTS_DATA', importer: 'sp_reimbursements', mode: 'create', lookbackDays: 30, ext: '.txt' },
  { code: 'listings', name: '全部 Listing（变更日志快照）', reportType: 'GET_MERCHANT_LISTINGS_ALL_DATA', importer: 'sp_listings_all', mode: 'create', lookbackDays: 1, ext: '.txt', noWindow: true, singleMarketplace: true },
  { code: 'orders', name: '订单报告（按最后更新）', reportType: 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_LAST_UPDATE_GENERAL', importer: 'sp_orders', mode: 'create', lookbackDays: 3, ext: '.txt', importMode: 'replace' },
  { code: 'economics', name: 'Data Kiosk 经济数据（按月）', reportType: 'dataKiosk.analytics_economics_2024_03_15', importer: 'sp_economics', mode: 'kiosk', lookbackDays: 1, ext: '.jsonl', importMode: 'isolate', refreshPrevDays: 10 },
  {
    code: 'ads_sp_product', name: '商品推广 · 推广商品日报（Ads API）', reportType: 'spAdvertisedProduct', importer: 'ads_api_product', mode: 'ads', lookbackDays: 14, ext: '.json', importMode: 'replace',
    ads: {
      adProduct: 'SPONSORED_PRODUCTS', groupBy: ['advertiser'],
      columns: ['date', 'campaignName', 'campaignId', 'adGroupName', 'adGroupId', 'advertisedSku', 'advertisedAsin', 'impressions', 'clicks', 'cost', 'purchases7d', 'unitsSoldClicks7d', 'sales7d', 'campaignBudgetCurrencyCode'],
    },
  },
  {
    code: 'ads_sd_product', name: '展示型推广 · 推广商品日报（Ads API）', reportType: 'sdAdvertisedProduct', importer: 'ads_api_product', mode: 'ads', lookbackDays: 14, ext: '.json', importMode: 'replace',
    ads: {
      adProduct: 'SPONSORED_DISPLAY', groupBy: ['advertiser'],
      columns: ['date', 'campaignName', 'campaignId', 'adGroupName', 'adGroupId', 'promotedSku', 'promotedAsin', 'impressions', 'clicks', 'cost', 'purchases', 'unitsSold', 'sales', 'campaignBudgetCurrencyCode'],
    },
  },
  {
    code: 'ads_sp_search_terms', name: '商品推广 · 搜索词日报（Ads API）', reportType: 'spSearchTerm', importer: 'ads_api_search_terms', mode: 'ads', lookbackDays: 14, ext: '.json', importMode: 'replace',
    ads: {
      adProduct: 'SPONSORED_PRODUCTS', groupBy: ['searchTerm'],
      columns: ['date', 'campaignName', 'campaignId', 'adGroupName', 'adGroupId', 'keywordId', 'keyword', 'targeting', 'matchType', 'keywordType', 'searchTerm', 'impressions', 'clicks', 'cost', 'sales7d', 'purchases7d', 'campaignBudgetCurrencyCode'],
    },
  },
  { code: 'review_topics', name: 'Review 主题', reportType: 'customerFeedback.getItemReviewTopics', importer: 'sp_review_topics', mode: 'api', lookbackDays: 7, everyDays: 7, ext: '.json', path: '/customerFeedback/2024-06-01/items/{asin}/reviews/topics', query: { sortBy: 'MENTIONS' } },
  { code: 'review_trends', name: 'Review 主题趋势', reportType: 'customerFeedback.getItemReviewTrends', importer: 'sp_review_trends', mode: 'api', lookbackDays: 7, everyDays: 7, ext: '.json', path: '/customerFeedback/2024-06-01/items/{asin}/reviews/trends' },
];

/**
 * Data Kiosk 经济数据查询（Analytics_Economics_2024_03_15）：按 MSKU、整个日期段（RANGE）汇总。
 * 不用 date: MONTH——月中的结束日会被退到上月末，当月累计查不到；按月排任务、每个任务查一个自然月内的区间即可。
 * 字段与 sp_economics 导入器读取的一致；查询不超过 8000 字符。
 */
export function economicsQuery(startDate: string, endDate: string, marketplaceIds: string[]) {
  const amt = '{amount currencyCode}';
  return (
    `query{analytics_economics_2024_03_15{economics(startDate:"${startDate}",endDate:"${endDate}",aggregateBy:{date:RANGE,productId:MSKU},` +
    `marketplaceIds:${JSON.stringify(marketplaceIds)}){startDate endDate marketplaceId parentAsin childAsin msku fnsku ` +
    `sales{orderedProductSales${amt} refundedProductSales${amt} netProductSales${amt} unitsOrdered unitsRefunded netUnitsSold} ` +
    `fees{feeTypeName charges{aggregatedDetail{amount${amt} totalAmount${amt} quantity}}} ads{adTypeName charge{totalAmount${amt}}} netProceeds{total${amt}}}}}`
  );
}

/** Customer Feedback API 支持的站点（美、英、法、意、德、西、日），marketplaceId → 站点代码。 */
export const REVIEW_MARKETPLACES: Record<string, string> = {
  ATVPDKIKX0DER: 'US',
  A1F83G8C2ARO7P: 'UK',
  A13V1IB3VIYZZH: 'FR',
  APJ6JRA9NG5V4: 'IT',
  A1PA6795UKMFR9: 'DE',
  A1RKKUPIHCS9HS: 'ES',
  A1VC38T7YXB528: 'JP',
};

export const REGION_ENDPOINT: Record<string, string> = {
  na: 'https://sellingpartnerapi-na.amazon.com',
  eu: 'https://sellingpartnerapi-eu.amazon.com',
  fe: 'https://sellingpartnerapi-fe.amazon.com',
};

export const LWA_TOKEN_URL = 'https://api.amazon.com/auth/o2/token';

/** Amazon Ads API 的区域接口地址与 LWA 换 token 地址（广告授权按区域分别签发） */
export const ADS_ENDPOINT: Record<string, string> = {
  na: 'https://advertising-api.amazon.com',
  eu: 'https://advertising-api-eu.amazon.com',
  fe: 'https://advertising-api-fe.amazon.com',
};
export const ADS_TOKEN_URL: Record<string, string> = {
  na: 'https://api.amazon.com/auth/o2/token',
  eu: 'https://api.amazon.co.uk/auth/o2/token',
  fe: 'https://api.amazon.co.jp/auth/o2/token',
};

/**
 * Reports API 2021-06-30 与 Customer Feedback API 的调用配额（官方 usage plan：每秒速率与突发量）。
 * 用令牌桶在本进程内排队；超出时任务顺延，不在请求里等待。
 */
export const USAGE_PLAN: Record<string, { rate: number; burst: number }> = {
  createReport: { rate: 0.0167, burst: 15 },
  getReport: { rate: 2, burst: 15 },
  getReports: { rate: 0.0222, burst: 10 },
  getReportDocument: { rate: 0.0167, burst: 15 },
  /** Customer Feedback API v2024-06-01：各操作均为 1 次 / 秒，突发 10 */
  customerFeedback: { rate: 1, burst: 10 },
  /** Data Kiosk API 2023-11-15 */
  createQuery: { rate: 0.0167, burst: 15 },
  getQuery: { rate: 2, burst: 15 },
  getDocument: { rate: 0.0167, burst: 15 },
  /** Ads API 报告 v3：官方未给固定配额（按账户动态限流，超出返回 429），这里保守排队，429 再退避 */
  adsCreateReport: { rate: 0.2, burst: 10 },
  adsGetReport: { rate: 1, burst: 10 },
  adsProfiles: { rate: 1, burst: 5 },
};
