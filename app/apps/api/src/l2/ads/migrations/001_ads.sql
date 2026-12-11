-- 阶段 2：L2 广告日报（PRD v2.0 §6.4 月末异常动作、D4 核心指标）。日粒度、广告活动 × MSKU，按批次导入。
-- 来源：领星广告报表按日导出（金额请选人民币），Ads API 接入后由同步任务写入同一张表。
CREATE SCHEMA IF NOT EXISTS l2_ads;

CREATE TABLE l2_ads.ad_daily (
  id             bigserial PRIMARY KEY,
  batch_id       bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp             text NOT NULL,
  period         text NOT NULL,
  scope          text NOT NULL DEFAULT '',
  active         boolean NOT NULL DEFAULT true,
  superseded_by  bigint,
  day            date NOT NULL,
  country        text NOT NULL DEFAULT '',
  shop           text NOT NULL,
  ad_type        text NOT NULL DEFAULT '',
  campaign       text NOT NULL DEFAULT '',
  ad_group       text NOT NULL DEFAULT '',
  msku           text NOT NULL DEFAULT '',
  asin           text NOT NULL DEFAULT '',
  parent_asin    text NOT NULL DEFAULT '',
  impressions    numeric(16,2) NOT NULL DEFAULT 0,
  clicks         numeric(16,2) NOT NULL DEFAULT 0,
  spend          numeric(16,4) NOT NULL DEFAULT 0,
  ad_orders      numeric(16,2) NOT NULL DEFAULT 0,
  ad_units       numeric(16,2) NOT NULL DEFAULT 0,
  ad_sales       numeric(16,4) NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX ad_daily_active_fp ON l2_ads.ad_daily (fp) WHERE active;
CREATE INDEX ad_daily_period_idx ON l2_ads.ad_daily (period, day) WHERE active;
CREATE INDEX ad_daily_batch_idx ON l2_ads.ad_daily (batch_id);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l2.ads.view', '查看广告日报（按数据范围）', 'l2.ads')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('employee', 'l2.ads.view')
ON CONFLICT DO NOTHING;
