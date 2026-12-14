CREATE SCHEMA IF NOT EXISTS l2_listing;

-- Listing 快照（SP-API GET_MERCHANT_LISTINGS_ALL_DATA，每天一份 / 店铺）：变更日志按相邻两份快照逐字段比较得出，不另存
CREATE TABLE l2_listing.snapshots (
  id bigserial PRIMARY KEY, batch_id bigint NOT NULL REFERENCES platform_ingest.batches(id), fp text NOT NULL, period text NOT NULL,
  scope text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, superseded_by bigint,
  shop text NOT NULL, snap_date date NOT NULL, msku text NOT NULL, asin text NOT NULL DEFAULT '', listing_id text NOT NULL DEFAULT '',
  title text NOT NULL DEFAULT '', desc_hash text NOT NULL DEFAULT '', price numeric(14,2), quantity int, open_date text NOT NULL DEFAULT '',
  image_url text NOT NULL DEFAULT '', item_condition text NOT NULL DEFAULT '', fulfillment text NOT NULL DEFAULT '', ship_group text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX snapshots_active_fp ON l2_listing.snapshots (fp) WHERE active;
CREATE INDEX snapshots_shop_idx ON l2_listing.snapshots (shop, snap_date, msku) WHERE active;
CREATE INDEX snapshots_batch_idx ON l2_listing.snapshots (batch_id);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l2.listing.view', '查看 Listing 变更日志', 'l2.listing')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('operator', 'l2.listing.view'), ('ops_manager', 'l2.listing.view'), ('advertiser', 'l2.listing.view'),
  ('analyst', 'l2.listing.view'), ('config_approver', 'l2.listing.view')
ON CONFLICT DO NOTHING;
