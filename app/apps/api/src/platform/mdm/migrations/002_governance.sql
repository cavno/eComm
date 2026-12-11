-- 产品主数据治理（v1.0 D1 主数据治理 / PRD v2.0 阶段 2）：SPU / SKU 映射、变更申请与审批、字段级变更日志。
-- 质量检查本身不落表（由各模块向 MdmQualityRegistry 登记、实时计算）。

-- 品类 → 产品线 → SPU（款）→ SKU（库存单元）→ MSKU / ASIN（Listing）
CREATE TABLE platform_mdm.spus (
  code         text PRIMARY KEY,
  name         text NOT NULL,
  category     text,
  product_line text,
  parent_asin  text REFERENCES platform_mdm.parent_asins(asin),
  source       text NOT NULL DEFAULT 'manual',
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_mdm.skus (
  sku        text PRIMARY KEY,
  spu_code   text REFERENCES platform_mdm.spus(code),
  name       text,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  source     text NOT NULL DEFAULT 'manual',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 变更申请：object_type × object_key（Listing 的键为 店铺|MSKU），changes = {字段: {from, to}}
CREATE TABLE platform_mdm.change_requests (
  id             bigserial PRIMARY KEY,
  object_type    text NOT NULL CHECK (object_type IN ('parent_asin', 'listing', 'spu', 'sku')),
  object_key     text NOT NULL,
  action         text NOT NULL DEFAULT 'update' CHECK (action IN ('create', 'update')),
  changes        jsonb NOT NULL,
  reason         text NOT NULL,
  issue_code     text,
  -- 影响的父 ASIN（审批人的数据范围按这些判断）
  parents        text[] NOT NULL DEFAULT '{}',
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by   uuid,
  requested_name text NOT NULL,
  requested_at   timestamptz NOT NULL DEFAULT now(),
  decided_by     uuid,
  decided_name   text,
  decided_at     timestamptz,
  decision_note  text
);
CREATE INDEX change_requests_status_idx ON platform_mdm.change_requests (status);
CREATE INDEX change_requests_object_idx ON platform_mdm.change_requests (object_type, object_key);

CREATE TABLE platform_mdm.change_log (
  id          bigserial PRIMARY KEY,
  request_id  bigint REFERENCES platform_mdm.change_requests(id),
  object_type text NOT NULL,
  object_key  text NOT NULL,
  field       text NOT NULL,
  old_value   text,
  new_value   text,
  changed_by  text NOT NULL,
  changed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX change_log_object_idx ON platform_mdm.change_log (object_type, object_key);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('platform.mdm.propose', '发起产品主数据变更（补父体、改品类、SKU 映射 SPU 等）', 'platform.mdm'),
  ('platform.mdm.approve', '审批产品主数据变更（按数据范围，不能审批本人的申请）', 'platform.mdm')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('ops_manager', 'platform.mdm.propose'), ('operator', 'platform.mdm.propose'), ('planner', 'platform.mdm.propose'),
  ('analyst', 'platform.mdm.propose'), ('developer', 'platform.mdm.propose'), ('purchaser', 'platform.mdm.propose'),
  ('ops_manager', 'platform.mdm.approve'), ('planner', 'platform.mdm.approve')
ON CONFLICT DO NOTHING;
