-- 阶段 3 ②：D7 采购 / D8 仓储供应链只读镜像（领星导出）与供应商绩效。只读：单据仍在领星录入，eComm 只镜像与计算指标。
-- 单据是会变化的（到货量、状态），按业务键做指纹，重复导入用“覆盖”模式以最新文件为准。
CREATE SCHEMA IF NOT EXISTS l2_supply;

CREATE TABLE l2_supply.po_lines (
  id bigserial PRIMARY KEY, batch_id bigint NOT NULL REFERENCES platform_ingest.batches(id), fp text NOT NULL, period text NOT NULL,
  scope text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, superseded_by bigint,
  po_no text NOT NULL, supplier text NOT NULL DEFAULT '', warehouse text NOT NULL DEFAULT '', buyer text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT '', pay_status text NOT NULL DEFAULT '', created_at timestamp, ordered_at timestamp,
  item_no text NOT NULL DEFAULT '', sku text NOT NULL DEFAULT '', product_name text NOT NULL DEFAULT '', spu text NOT NULL DEFAULT '',
  shop text NOT NULL DEFAULT '', msku text NOT NULL DEFAULT '',
  unit_price numeric(14,4) NOT NULL DEFAULT 0, tax_unit_price numeric(14,4) NOT NULL DEFAULT 0, ref_price numeric(14,4),
  unit_fee numeric(14,4) NOT NULL DEFAULT 0, tax_rate numeric(8,4) NOT NULL DEFAULT 0,
  qty numeric(14,2) NOT NULL DEFAULT 0, amount numeric(16,2) NOT NULL DEFAULT 0, received numeric(14,2) NOT NULL DEFAULT 0,
  over_received numeric(14,2) NOT NULL DEFAULT 0, pending numeric(14,2) NOT NULL DEFAULT 0, returned numeric(14,2) NOT NULL DEFAULT 0,
  exchanged numeric(14,2) NOT NULL DEFAULT 0, end_diff numeric(14,2) NOT NULL DEFAULT 0, end_reason text NOT NULL DEFAULT '',
  expected_date date, plan_creator text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX po_lines_active_fp ON l2_supply.po_lines (fp) WHERE active;
CREATE INDEX po_lines_po_idx ON l2_supply.po_lines (po_no) WHERE active;
CREATE INDEX po_lines_period_idx ON l2_supply.po_lines (period) WHERE active;
CREATE INDEX po_lines_batch_idx ON l2_supply.po_lines (batch_id);

CREATE TABLE l2_supply.inbounds (
  id bigserial PRIMARY KEY, batch_id bigint NOT NULL REFERENCES platform_ingest.batches(id), fp text NOT NULL, period text NOT NULL,
  scope text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, superseded_by bigint,
  inbound_no text NOT NULL, warehouse text NOT NULL DEFAULT '', inbound_type text NOT NULL DEFAULT '', supplier text NOT NULL DEFAULT '',
  ref_no text NOT NULL DEFAULT '', creator text NOT NULL DEFAULT '', created_at timestamp, operator text NOT NULL DEFAULT '', received_at timestamp,
  sku text NOT NULL DEFAULT '', shop text NOT NULL DEFAULT '', qty numeric(14,2) NOT NULL DEFAULT 0, good_qty numeric(14,2), defect_qty numeric(14,2),
  pending_qc numeric(14,2), unit_cost numeric(14,4), cost numeric(16,2), pay_status text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX inbounds_active_fp ON l2_supply.inbounds (fp) WHERE active;
CREATE INDEX inbounds_ref_idx ON l2_supply.inbounds (ref_no) WHERE active;
CREATE INDEX inbounds_batch_idx ON l2_supply.inbounds (batch_id);

CREATE TABLE l2_supply.suppliers (
  id bigserial PRIMARY KEY, batch_id bigint NOT NULL REFERENCES platform_ingest.batches(id), fp text NOT NULL, period text NOT NULL,
  scope text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, superseded_by bigint,
  code text NOT NULL, name text NOT NULL, warehouse text NOT NULL DEFAULT '', scale text NOT NULL DEFAULT '', level text NOT NULL DEFAULT '',
  follower text NOT NULL DEFAULT '', settle_mode text NOT NULL DEFAULT '', settle_desc text NOT NULL DEFAULT '', pay_mode text NOT NULL DEFAULT '',
  created_at timestamp, note text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX suppliers_active_fp ON l2_supply.suppliers (fp) WHERE active;
CREATE INDEX suppliers_batch_idx ON l2_supply.suppliers (batch_id);

-- 库存快照：批次标签 = 快照日期（scope），同一日期重复导入用“隔离”或“覆盖”
CREATE TABLE l2_supply.fba_stock (
  id bigserial PRIMARY KEY, batch_id bigint NOT NULL REFERENCES platform_ingest.batches(id), fp text NOT NULL, period text NOT NULL,
  scope text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, superseded_by bigint,
  snap_date date NOT NULL, parent_asin text NOT NULL DEFAULT '', warehouse text NOT NULL DEFAULT '', asin text NOT NULL DEFAULT '', msku text NOT NULL DEFAULT '',
  fnsku text NOT NULL DEFAULT '', sku text NOT NULL DEFAULT '', owner text NOT NULL DEFAULT '', category text NOT NULL DEFAULT '',
  total numeric(14,2) NOT NULL DEFAULT 0, available numeric(14,2) NOT NULL DEFAULT 0, sellable numeric(14,2) NOT NULL DEFAULT 0,
  reserved numeric(14,2) NOT NULL DEFAULT 0, inbound numeric(14,2) NOT NULL DEFAULT 0, unsellable numeric(14,2) NOT NULL DEFAULT 0,
  stock_cost numeric(16,2) NOT NULL DEFAULT 0, stock_value numeric(16,2) NOT NULL DEFAULT 0, unit_cost numeric(14,4) NOT NULL DEFAULT 0,
  unit_firstleg numeric(14,4) NOT NULL DEFAULT 0,
  age_0_30 numeric(14,2) NOT NULL DEFAULT 0, age_31_60 numeric(14,2) NOT NULL DEFAULT 0, age_61_90 numeric(14,2) NOT NULL DEFAULT 0,
  age_91_180 numeric(14,2) NOT NULL DEFAULT 0, age_181_270 numeric(14,2) NOT NULL DEFAULT 0, age_271_330 numeric(14,2) NOT NULL DEFAULT 0,
  age_331_365 numeric(14,2) NOT NULL DEFAULT 0, age_365_plus numeric(14,2) NOT NULL DEFAULT 0,
  excess_qty numeric(14,2) NOT NULL DEFAULT 0, storage_30d numeric(14,2) NOT NULL DEFAULT 0, sell_through numeric(10,4),
  supply_days numeric(10,2), health text NOT NULL DEFAULT '', alert text NOT NULL DEFAULT '', recommended text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX fba_stock_active_fp ON l2_supply.fba_stock (fp) WHERE active;
CREATE INDEX fba_stock_snap_idx ON l2_supply.fba_stock (snap_date) WHERE active;
CREATE INDEX fba_stock_batch_idx ON l2_supply.fba_stock (batch_id);

CREATE TABLE l2_supply.local_stock (
  id bigserial PRIMARY KEY, batch_id bigint NOT NULL REFERENCES platform_ingest.batches(id), fp text NOT NULL, period text NOT NULL,
  scope text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, superseded_by bigint,
  snap_date date NOT NULL, warehouse text NOT NULL DEFAULT '', bin text NOT NULL DEFAULT '', sku text NOT NULL DEFAULT '', product_name text NOT NULL DEFAULT '',
  shop text NOT NULL DEFAULT '', fnsku text NOT NULL DEFAULT '', msku text NOT NULL DEFAULT '', country text NOT NULL DEFAULT '', category text NOT NULL DEFAULT '',
  available numeric(14,2) NOT NULL DEFAULT 0, defect numeric(14,2) NOT NULL DEFAULT 0, pending_putaway numeric(14,2) NOT NULL DEFAULT 0,
  to_arrive numeric(14,2) NOT NULL DEFAULT 0, transfer_in_transit numeric(14,2) NOT NULL DEFAULT 0, actual_total numeric(14,2) NOT NULL DEFAULT 0,
  safety_stock numeric(14,2) NOT NULL DEFAULT 0, unit_cost numeric(14,4) NOT NULL DEFAULT 0, stock_cost numeric(16,2) NOT NULL DEFAULT 0,
  avg_age numeric(10,2), age_0_15 numeric(14,2) NOT NULL DEFAULT 0, age_16_30 numeric(14,2) NOT NULL DEFAULT 0,
  age_31_90 numeric(14,2) NOT NULL DEFAULT 0, age_91_plus numeric(14,2) NOT NULL DEFAULT 0, alert text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX local_stock_active_fp ON l2_supply.local_stock (fp) WHERE active;
CREATE INDEX local_stock_snap_idx ON l2_supply.local_stock (snap_date) WHERE active;
CREATE INDEX local_stock_batch_idx ON l2_supply.local_stock (batch_id);

INSERT INTO platform_identity.roles(code, name, description, is_system) VALUES
  ('warehouse', '仓储物流', '仓储项目经理、物流助理', true)
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l2.supply.view', '查看供应链镜像（采购单、入库、库存、供应商绩效）', 'l2.supply')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('purchaser', 'l2.supply.view'), ('planner', 'l2.supply.view'), ('finance', 'l2.supply.view'), ('analyst', 'l2.supply.view'),
  ('ops_manager', 'l2.supply.view'), ('config_approver', 'l2.supply.view'), ('warehouse', 'l2.supply.view')
ON CONFLICT DO NOTHING;
