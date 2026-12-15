-- SP-API S4（下）：订单报告（Flat File Orders，GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL / BY_LAST_UPDATE_GENERAL），一行一个订单商品行。
-- 用途：发货口径重建时取自发货（MFN）订单的销量与金额；已下单未发货、已取消的订单量。
-- 报告本身不含买家身份信息；收货城市、州、邮编在解析时丢弃，只保留国家。订单状态会变：同一订单商品行指纹固定，按“替换”导入覆盖旧状态。
CREATE TABLE l2_sales.orders (
  id               bigserial PRIMARY KEY,
  batch_id         bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp               text NOT NULL,
  period           text NOT NULL,
  scope            text NOT NULL DEFAULT '',
  active           boolean NOT NULL DEFAULT true,
  superseded_by    bigint,
  shop             text NOT NULL,
  order_id         text NOT NULL,
  order_item_id    text NOT NULL DEFAULT '',
  purchase_at      timestamp NOT NULL,
  purchase_date    date NOT NULL,
  last_updated     date,
  order_status     text NOT NULL DEFAULT '',
  item_status      text NOT NULL DEFAULT '',
  -- AFN（亚马逊配送）/ MFN（自发货）
  fulfillment      text NOT NULL DEFAULT '',
  sales_channel    text NOT NULL DEFAULT '',
  msku             text NOT NULL DEFAULT '',
  asin             text NOT NULL DEFAULT '',
  quantity         numeric(12,2) NOT NULL DEFAULT 0,
  currency         text NOT NULL DEFAULT '',
  item_price       numeric(14,2) NOT NULL DEFAULT 0,
  shipping_price   numeric(14,2) NOT NULL DEFAULT 0,
  promo_discount   numeric(14,2) NOT NULL DEFAULT 0,
  ship_country     text NOT NULL DEFAULT '',
  is_business      boolean NOT NULL DEFAULT false,
  promotion_ids    text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX orders_active_fp ON l2_sales.orders (fp) WHERE active;
CREATE INDEX orders_period_idx ON l2_sales.orders (period, shop) WHERE active;
CREATE INDEX orders_day_idx ON l2_sales.orders (shop, purchase_date) WHERE active;
CREATE INDEX orders_batch_idx ON l2_sales.orders (batch_id);
