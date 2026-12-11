-- 阶段 2：自助分析（PRD v1.0 D12、v2.0 §8）。透视实时计算，只保存视图定义。
CREATE SCHEMA IF NOT EXISTS l3_analysis;

CREATE TABLE l3_analysis.views (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  spec        jsonb NOT NULL,
  shared      boolean NOT NULL DEFAULT false,
  owner_id    uuid NOT NULL,
  owner_name  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l3.analysis.view', '自助分析（透视、下钻、导出，按数据范围）', 'l3.analysis'),
  ('l3.analysis.share', '把分析视图共享给全员', 'l3.analysis')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('employee', 'l3.analysis.view'),
  ('ops_manager', 'l3.analysis.share'), ('analyst', 'l3.analysis.share'), ('planner', 'l3.analysis.share'), ('finance', 'l3.analysis.share')
ON CONFLICT DO NOTHING;
