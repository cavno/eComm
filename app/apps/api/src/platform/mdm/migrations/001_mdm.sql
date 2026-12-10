-- K2 店铺与产品主数据、责任归属（v1.0 §4.2、§17.2；PRD v2.0 第 7 章：责任归属以 eComm 为准）
CREATE SCHEMA IF NOT EXISTS platform_mdm;

CREATE TABLE platform_mdm.shops (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  marketplace text NOT NULL,
  bu_unit     text,
  source      text NOT NULL DEFAULT 'import'
);

CREATE TABLE platform_mdm.parent_asins (
  asin         text PRIMARY KEY,
  name         text NOT NULL,
  category     text,
  shop_code    text REFERENCES platform_mdm.shops(code),
  bu_unit      text,
  launch_month text,
  source       text NOT NULL DEFAULT 'import'
);

CREATE TABLE platform_mdm.listings (
  msku        text NOT NULL,
  shop_code   text NOT NULL REFERENCES platform_mdm.shops(code),
  asin        text NOT NULL,
  parent_asin text REFERENCES platform_mdm.parent_asins(asin),
  sku         text,
  name        text,
  PRIMARY KEY (shop_code, msku)
);

-- 归属角色字典（可增删）
CREATE TABLE platform_mdm.ownership_roles (
  code text PRIMARY KEY,
  name text NOT NULL,
  sort int NOT NULL DEFAULT 0
);
INSERT INTO platform_mdm.ownership_roles(code, name, sort) VALUES
  ('主运营', '主运营', 1), ('副运营', '副运营', 2), ('广告投放', '广告投放', 3),
  ('开发人', '开发人', 4), ('采购员', '采购员', 5), ('设计', '设计', 6);

CREATE TABLE platform_mdm.ownerships (
  id          bigserial PRIMARY KEY,
  object_type text NOT NULL CHECK (object_type IN ('shop', 'parent_asin', 'asin', 'msku')),
  object_id   text NOT NULL,
  role_code   text NOT NULL REFERENCES platform_mdm.ownership_roles(code),
  employee_id uuid NOT NULL,
  ratio       numeric(6, 4) NOT NULL CHECK (ratio > 0 AND ratio <= 1),
  valid_from  date NOT NULL,
  valid_to    date,
  reason      text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX ownerships_object_idx ON platform_mdm.ownerships (object_type, object_id, role_code);
CREATE INDEX ownerships_employee_idx ON platform_mdm.ownerships (employee_id);
