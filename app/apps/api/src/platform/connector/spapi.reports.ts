/**
 * 连接器拉取的 SP-API 报告与对应导入器（SP-API 接入评估 §4、§6 S2）。
 * 只列已经有原格式导入器的报告；文件交给同一个导入器，手动上传与自动拉取结果一致。
 *   mode = create：按日请求一个时间窗（lookbackDays 天，重叠部分靠行指纹去重）
 *   mode = list：亚马逊按周期自动生成、不能请求的报告（结算报告），列出近期已生成的逐个下载
 */
export interface SpReport {
  code: string;
  name: string;
  reportType: string;
  importer: string;
  mode: 'create' | 'list';
  /** 时间窗天数（create）或列出最近多少天生成的报告（list） */
  lookbackDays: number;
  /** 交给导入器的文件扩展名（决定按表格 / JSON / XML 读取） */
  ext: '.txt' | '.json' | '.xml';
  /** 不传 dataStartTime / dataEndTime（报告自带固定窗口，如卖家绩效） */
  noWindow?: boolean;
}

export const SP_REPORTS: SpReport[] = [
  { code: 'settlement', name: '结算报告 V2', reportType: 'GET_V2_SETTLEMENT_REPORT_DATA_FLAT_FILE_V2', importer: 'settlement_v2', mode: 'list', lookbackDays: 30, ext: '.txt' },
  { code: 'fba_shipments', name: 'FBA 发货报告', reportType: 'GET_AMAZON_FULFILLED_SHIPMENTS_DATA_GENERAL', importer: 'fba_shipments', mode: 'create', lookbackDays: 3, ext: '.txt' },
  { code: 'feedback', name: '店铺 Feedback', reportType: 'GET_SELLER_FEEDBACK_DATA', importer: 'sp_feedback', mode: 'create', lookbackDays: 30, ext: '.txt' },
  { code: 'fba_returns', name: 'FBA 退货', reportType: 'GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA', importer: 'sp_fba_returns', mode: 'create', lookbackDays: 7, ext: '.txt' },
  { code: 'mfn_returns', name: '自发货退货', reportType: 'GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE', importer: 'sp_mfn_returns', mode: 'create', lookbackDays: 7, ext: '.txt' },
  { code: 'health_v2', name: '卖家绩效 V2（账户健康）', reportType: 'GET_V2_SELLER_PERFORMANCE_REPORT', importer: 'sp_account_health', mode: 'create', lookbackDays: 1, ext: '.json', noWindow: true },
  { code: 'health_v1', name: '卖家绩效 V1（回复时效）', reportType: 'GET_V1_SELLER_PERFORMANCE_REPORT', importer: 'sp_account_health', mode: 'create', lookbackDays: 1, ext: '.xml', noWindow: true },
];

export const REGION_ENDPOINT: Record<string, string> = {
  na: 'https://sellingpartnerapi-na.amazon.com',
  eu: 'https://sellingpartnerapi-eu.amazon.com',
  fe: 'https://sellingpartnerapi-fe.amazon.com',
};

export const LWA_TOKEN_URL = 'https://api.amazon.com/auth/o2/token';

/**
 * Reports API 2021-06-30 的调用配额（官方 usage plan：每秒速率与突发量）。
 * 用令牌桶在本进程内排队；超出时任务顺延，不在请求里等待。
 */
export const USAGE_PLAN: Record<string, { rate: number; burst: number }> = {
  createReport: { rate: 0.0167, burst: 15 },
  getReport: { rate: 2, burst: 15 },
  getReports: { rate: 0.0222, burst: 10 },
  getReportDocument: { rate: 0.0167, burst: 15 },
};
