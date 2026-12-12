-- 阶段 3 ①（下）：逐单计提台账。亚马逊 FBA 发货报告（Amazon Fulfilled Shipments）按订单商品行入库，
-- 与结算交易按 店铺 × 订单号 × MSKU 对上，拆出当月结算 / 跨期结算 / 在途 / 超期未结算。买家姓名、邮箱、电话、地址不入库。
CREATE TABLE l2_finance.shipments (
  id               bigserial PRIMARY KEY,
  batch_id         bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp               text NOT NULL,
  period           text NOT NULL,
  scope            text NOT NULL DEFAULT '',
  active           boolean NOT NULL DEFAULT true,
  superseded_by    bigint,
  shop             text NOT NULL,
  order_id         text NOT NULL,
  shipment_id      text NOT NULL DEFAULT '',
  shipment_item_id text NOT NULL DEFAULT '',
  msku             text NOT NULL DEFAULT '',
  purchase_date    date,
  ship_at          timestamp NOT NULL,
  ship_date        date NOT NULL,
  quantity         numeric(12,2) NOT NULL DEFAULT 0,
  item_price       numeric(14,2) NOT NULL DEFAULT 0,
  shipping_price   numeric(14,2) NOT NULL DEFAULT 0,
  promo_discount   numeric(14,2) NOT NULL DEFAULT 0,
  currency         text NOT NULL DEFAULT '',
  fulfillment_center text NOT NULL DEFAULT '',
  sales_channel    text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX shipments_active_fp ON l2_finance.shipments (fp) WHERE active;
CREATE INDEX shipments_order_idx ON l2_finance.shipments (shop, order_id) WHERE active;
CREATE INDEX shipments_period_idx ON l2_finance.shipments (period, shop) WHERE active;
CREATE INDEX shipments_batch_idx ON l2_finance.shipments (batch_id);
CREATE INDEX settlement_txns_shop_order_idx ON l2_finance.settlement_txns (shop, order_id) WHERE active AND order_id <> '';
