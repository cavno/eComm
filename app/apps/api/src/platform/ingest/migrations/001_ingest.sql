-- K4 导入与批次台账（PRD v2.0 §3.2 K4、§8.2）
CREATE SCHEMA IF NOT EXISTS platform_ingest;

CREATE TABLE platform_ingest.batches (
  id             bigserial PRIMARY KEY,
  importer       text NOT NULL,
  file_name      text NOT NULL,
  file_sha256    text NOT NULL,
  label          text NOT NULL,
  mode           text NOT NULL CHECK (mode IN ('merge', 'replace', 'isolate')),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'rolled_back')),
  periods        text[] NOT NULL DEFAULT '{}',
  scopes         text[] NOT NULL DEFAULT '{}',
  stats          jsonb NOT NULL DEFAULT '{}',
  issues         jsonb NOT NULL DEFAULT '{}',
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  rolled_back_at timestamptz,
  rolled_back_by uuid
);
CREATE INDEX batches_importer_idx ON platform_ingest.batches (importer, created_at DESC);

-- 模块权限点（模块清单的 permissions 部分）
INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('platform.ingest.view', '查看导入批次台账', 'platform.ingest'),
  ('platform.ingest.import', '导入数据、回滚批次', 'platform.ingest')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('finance', 'platform.ingest.view'), ('finance', 'platform.ingest.import'),
  ('analyst', 'platform.ingest.view'), ('analyst', 'platform.ingest.import'),
  ('planner', 'platform.ingest.view'), ('ops_manager', 'platform.ingest.view')
ON CONFLICT DO NOTHING;
