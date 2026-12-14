-- 阶段 3 ③：D10 客服与账户健康（SP-API 报告原格式，文件导入；连接器上线后自动拉取同一格式）。
-- 买家个人信息不入库：Feedback 的 Rater Email、退货报告的买家信息都在解析时丢弃。
CREATE SCHEMA IF NOT EXISTS l2_cs;

-- 店铺 Feedback（GET_SELLER_FEEDBACK_DATA：只含 1–3 星）。同一订单的 Feedback 在后续报告里补上“你的回复”时会多出一行，
-- 查询按 (shop, order_id) 取有回复的、最新批次的一行。
CREATE TABLE l2_cs.feedback (
  id bigserial PRIMARY KEY, batch_id bigint NOT NULL REFERENCES platform_ingest.batches(id), fp text NOT NULL, period text NOT NULL,
  scope text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, superseded_by bigint,
  shop text NOT NULL, fb_date date NOT NULL, rating int NOT NULL, comments text NOT NULL DEFAULT '', response text NOT NULL DEFAULT '',
  order_id text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX feedback_active_fp ON l2_cs.feedback (fp) WHERE active;
CREATE INDEX feedback_shop_idx ON l2_cs.feedback (shop, fb_date) WHERE active;
CREATE INDEX feedback_batch_idx ON l2_cs.feedback (batch_id);

-- 退货：FBA（GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA）与自发货（GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE）同表，channel 区分。
CREATE TABLE l2_cs.returns (
  id bigserial PRIMARY KEY, batch_id bigint NOT NULL REFERENCES platform_ingest.batches(id), fp text NOT NULL, period text NOT NULL,
  scope text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, superseded_by bigint,
  shop text NOT NULL, channel text NOT NULL CHECK (channel IN ('AFN', 'MFN')), return_date date NOT NULL, order_id text NOT NULL DEFAULT '',
  order_item_id text NOT NULL DEFAULT '', msku text NOT NULL DEFAULT '', asin text NOT NULL DEFAULT '', fnsku text NOT NULL DEFAULT '',
  quantity numeric(12,2) NOT NULL DEFAULT 0, reason text NOT NULL DEFAULT '', disposition text NOT NULL DEFAULT '', status text NOT NULL DEFAULT '',
  customer_comment text NOT NULL DEFAULT '', fc text NOT NULL DEFAULT '', lpn text NOT NULL DEFAULT '', rma text NOT NULL DEFAULT '',
  order_date date, in_policy text NOT NULL DEFAULT '', return_type text NOT NULL DEFAULT '', resolution text NOT NULL DEFAULT '',
  a_to_z boolean NOT NULL DEFAULT false, refunded_amount numeric(14,2), order_amount numeric(14,2), label_cost numeric(14,2),
  currency text NOT NULL DEFAULT '', safet_claim_id text NOT NULL DEFAULT '', safet_state text NOT NULL DEFAULT '', safet_amount numeric(14,2)
);
CREATE UNIQUE INDEX returns_active_fp ON l2_cs.returns (fp) WHERE active;
CREATE INDEX returns_shop_idx ON l2_cs.returns (shop, return_date) WHERE active;
CREATE INDEX returns_period_idx ON l2_cs.returns (period) WHERE active;
CREATE INDEX returns_batch_idx ON l2_cs.returns (batch_id);

-- 账户健康：V2（JSON，ODR / 迟发 / 取消 / 有效追踪 / 政策违规）与 V1（XML，买家消息回复时效）展开为“指标路径 = 值”的长表，
-- 一份报告一个快照日（报告期截止日）。metric 去掉 performanceMetrics[i] 前缀，保留其余路径。
CREATE TABLE l2_cs.health_metrics (
  id bigserial PRIMARY KEY, batch_id bigint NOT NULL REFERENCES platform_ingest.batches(id), fp text NOT NULL, period text NOT NULL,
  scope text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, superseded_by bigint,
  shop text NOT NULL, marketplace text NOT NULL DEFAULT '', source text NOT NULL, snap_date date NOT NULL, metric text NOT NULL,
  num_value numeric(18,6), text_value text NOT NULL DEFAULT '', range_from date, range_to date
);
CREATE UNIQUE INDEX health_metrics_active_fp ON l2_cs.health_metrics (fp) WHERE active;
CREATE INDEX health_metrics_shop_idx ON l2_cs.health_metrics (shop, snap_date) WHERE active;
CREATE INDEX health_metrics_batch_idx ON l2_cs.health_metrics (batch_id);

INSERT INTO platform_identity.roles(code, name, description, is_system) VALUES
  ('customer_service', '客服', '客服经理、英语客服', true)
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l2.cs.view', '查看客服与账户健康（Feedback、退货、账户健康、回复时效）', 'l2.cs')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('customer_service', 'l2.cs.view'), ('ops_manager', 'l2.cs.view'), ('analyst', 'l2.cs.view'), ('config_approver', 'l2.cs.view'),
  ('purchaser', 'l2.cs.view')
ON CONFLICT DO NOTHING;
