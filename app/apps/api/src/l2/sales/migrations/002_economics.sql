-- SP-API S4：Data Kiosk 经济数据（Analytics_Economics_2024_03_15，按 MSKU × 日 / 周 / 月）。
-- 用作重建销售明细时账户级费用（广告、仓储等，结算报告里不带 MSKU）分摊到 MSKU 的依据，并与结算口径互相核对。
CREATE TABLE l2_sales.economics (
  id              bigserial PRIMARY KEY,
  batch_id        bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp              text NOT NULL,
  period          text NOT NULL,
  scope           text NOT NULL DEFAULT '',
  active          boolean NOT NULL DEFAULT true,
  superseded_by   bigint,
  shop            text NOT NULL,
  marketplace_id  text NOT NULL DEFAULT '',
  start_date      date NOT NULL,
  end_date        date NOT NULL,
  msku            text NOT NULL DEFAULT '',
  child_asin      text NOT NULL DEFAULT '',
  parent_asin     text NOT NULL DEFAULT '',
  fnsku           text NOT NULL DEFAULT '',
  currency        text NOT NULL DEFAULT '',
  units_ordered   numeric(14,2) NOT NULL DEFAULT 0,
  units_refunded  numeric(14,2) NOT NULL DEFAULT 0,
  ordered_sales   numeric(16,4) NOT NULL DEFAULT 0,
  refunded_sales  numeric(16,4) NOT NULL DEFAULT 0,
  net_sales       numeric(16,4) NOT NULL DEFAULT 0,
  -- [{ "type": 费用类型名, "amount": 金额 }]，同一类型的多段费用已合计
  fees            jsonb NOT NULL DEFAULT '[]',
  -- [{ "type": 广告类型名, "amount": 金额 }]
  ads             jsonb NOT NULL DEFAULT '[]',
  fee_total       numeric(16,4) NOT NULL DEFAULT 0,
  ad_total        numeric(16,4) NOT NULL DEFAULT 0,
  net_proceeds    numeric(16,4)
);
CREATE UNIQUE INDEX economics_active_fp ON l2_sales.economics (fp) WHERE active;
CREATE INDEX economics_period_idx ON l2_sales.economics (period, shop) WHERE active;
CREATE INDEX economics_batch_idx ON l2_sales.economics (batch_id);
