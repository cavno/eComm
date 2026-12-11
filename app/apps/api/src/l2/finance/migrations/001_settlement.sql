-- 阶段 3 ①：D11 结算中心（只读，PRD v1.0 D11、阶段 3 ROI 评估 §2.1）。
-- 亚马逊结算交易明细原样入库（站点币种），按配置的规则归入 42 列销售明细的费用项，与销售明细逐父 ASIN × 月对账；回款按结算编号跟踪。
CREATE SCHEMA IF NOT EXISTS l2_finance;

CREATE TABLE l2_finance.settlement_txns (
  id                   bigserial PRIMARY KEY,
  batch_id             bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp                   text NOT NULL,
  period               text NOT NULL,
  scope                text NOT NULL DEFAULT '',
  active               boolean NOT NULL DEFAULT true,
  superseded_by        bigint,
  shop                 text NOT NULL,
  posted_at            timestamp NOT NULL,
  posted_date          date NOT NULL,
  settlement_id        text NOT NULL DEFAULT '',
  txn_type             text NOT NULL DEFAULT '',
  order_id             text NOT NULL DEFAULT '',
  msku                 text NOT NULL DEFAULT '',
  description          text NOT NULL DEFAULT '',
  quantity             numeric(12,2) NOT NULL DEFAULT 0,
  marketplace          text NOT NULL DEFAULT '',
  fulfillment          text NOT NULL DEFAULT '',
  product_sales        numeric(14,2) NOT NULL DEFAULT 0,
  product_sales_tax    numeric(14,2) NOT NULL DEFAULT 0,
  shipping_credits     numeric(14,2) NOT NULL DEFAULT 0,
  shipping_credits_tax numeric(14,2) NOT NULL DEFAULT 0,
  giftwrap_credits     numeric(14,2) NOT NULL DEFAULT 0,
  giftwrap_credits_tax numeric(14,2) NOT NULL DEFAULT 0,
  regulatory_fee       numeric(14,2) NOT NULL DEFAULT 0,
  regulatory_fee_tax   numeric(14,2) NOT NULL DEFAULT 0,
  promo_rebates        numeric(14,2) NOT NULL DEFAULT 0,
  promo_rebates_tax    numeric(14,2) NOT NULL DEFAULT 0,
  withheld_tax         numeric(14,2) NOT NULL DEFAULT 0,
  selling_fees         numeric(14,2) NOT NULL DEFAULT 0,
  fba_fees             numeric(14,2) NOT NULL DEFAULT 0,
  other_txn_fees       numeric(14,2) NOT NULL DEFAULT 0,
  other                numeric(14,2) NOT NULL DEFAULT 0,
  total                numeric(14,2) NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX settlement_txns_active_fp ON l2_finance.settlement_txns (fp) WHERE active;
CREATE INDEX settlement_txns_period_idx ON l2_finance.settlement_txns (period, shop) WHERE active;
CREATE INDEX settlement_txns_settlement_idx ON l2_finance.settlement_txns (shop, settlement_id) WHERE active;
CREATE INDEX settlement_txns_order_idx ON l2_finance.settlement_txns (order_id) WHERE active AND order_id <> '';
CREATE INDEX settlement_txns_batch_idx ON l2_finance.settlement_txns (batch_id);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l2.finance.settlement.view', '查看结算中心（结算交易、对账、回款）', 'l2.finance')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('finance', 'l2.finance.settlement.view'), ('analyst', 'l2.finance.settlement.view'),
  ('planner', 'l2.finance.settlement.view'), ('config_approver', 'l2.finance.settlement.view')
ON CONFLICT DO NOTHING;
