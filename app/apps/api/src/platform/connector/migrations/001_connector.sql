-- 外部数据连接器（阶段 3，SP-API 接入评估 §4）：亚马逊 SP-API 报告 → 现有导入器。
-- 凭据不入库：LWA client_id / client_secret 取服务器环境变量 SPAPI_CLIENT_ID / SPAPI_CLIENT_SECRET，
-- 每个授权店铺的 refresh token 也放环境变量，这里只记变量名。
CREATE SCHEMA IF NOT EXISTS platform_connector;

CREATE TABLE platform_connector.accounts (
  id serial PRIMARY KEY,
  shop_code text NOT NULL UNIQUE,
  region text NOT NULL CHECK (region IN ('na', 'eu', 'fe')),
  marketplace_ids text[] NOT NULL,
  refresh_token_env text NOT NULL CHECK (refresh_token_env ~ '^[A-Z][A-Z0-9_]*$'),
  -- 启用的报告代码；空数组 = 全部
  reports text[] NOT NULL DEFAULT '{}',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 报告任务：pending → requested →（亚马逊生成完毕）done → imported；无数据 skipped；多次失败 failed
CREATE TABLE platform_connector.jobs (
  id bigserial PRIMARY KEY,
  account_id int NOT NULL REFERENCES platform_connector.accounts(id),
  report_code text NOT NULL,
  report_type text NOT NULL,
  importer text NOT NULL,
  plan_key text NOT NULL UNIQUE,
  data_start timestamptz,
  data_end timestamptz,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'requested', 'done', 'imported', 'skipped', 'failed')),
  report_id text,
  document_id text,
  batch_id bigint,
  rows int,
  attempts int NOT NULL DEFAULT 0,
  next_at timestamptz NOT NULL DEFAULT now(),
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_due_idx ON platform_connector.jobs (next_at) WHERE status IN ('pending', 'requested', 'done');
CREATE INDEX jobs_account_idx ON platform_connector.jobs (account_id, created_at DESC);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('platform.connector.view', '查看数据连接器（SP-API 授权店铺与报告任务）', 'platform.connector'),
  ('platform.connector.manage', '管理数据连接器（登记店铺、触发拉取、重试）', 'platform.connector')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('config_approver', 'platform.connector.view'), ('analyst', 'platform.connector.view'), ('finance', 'platform.connector.view')
ON CONFLICT DO NOTHING;
