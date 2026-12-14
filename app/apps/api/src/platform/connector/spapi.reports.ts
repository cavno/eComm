/**
 * 连接器拉取的 SP-API 报告与对应导入器（SP-API 接入评估 §4、§6 S2）。
 * 只列已经有原格式导入器的报告；文件交给同一个导入器，手动上传与自动拉取结果一致。
 *   mode = create：按日请求一个时间窗（lookbackDays 天，重叠部分靠行指纹去重）
 *   mode = list：亚马逊按周期自动生成、不能请求的报告（结算报告），列出近期已生成的逐个下载
 *   mode = api：不是报告而是按 ASIN 查询的接口（Customer Feedback API），按店铺 Listing 的子 ASIN × 站点拆成子任务，everyDays 天一轮
 */
export interface SpReport {
  code: string;
  name: string;
  reportType: string;
  importer: string;
  mode: 'create' | 'list' | 'api';
  /** 时间窗天数（create）或列出最近多少天生成的报告（list） */
  lookbackDays: number;
  /** 交给导入器的文件扩展名（决定按表格 / JSON / XML 读取） */
  ext: '.txt' | '.json' | '.xml';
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
  { code: 'review_topics', name: 'Review 主题', reportType: 'customerFeedback.getItemReviewTopics', importer: 'sp_review_topics', mode: 'api', lookbackDays: 7, everyDays: 7, ext: '.json', path: '/customerFeedback/2024-06-01/items/{asin}/reviews/topics', query: { sortBy: 'MENTIONS' } },
  { code: 'review_trends', name: 'Review 主题趋势', reportType: 'customerFeedback.getItemReviewTrends', importer: 'sp_review_trends', mode: 'api', lookbackDays: 7, everyDays: 7, ext: '.json', path: '/customerFeedback/2024-06-01/items/{asin}/reviews/trends' },
];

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
};
