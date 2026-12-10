-- K3 配置治理（v1.0 §17.0；PRD v2.0 §3.2 K3）：方案与版本分离、生效期、校验、模拟预演、审批、期间锁、字段级变更日志
CREATE SCHEMA IF NOT EXISTS platform_config;

CREATE TABLE platform_config.schemes (
  id          bigserial PRIMARY KEY,
  type        text NOT NULL,
  code        text NOT NULL,
  name        text NOT NULL,
  description text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (type, code)
);

CREATE TABLE platform_config.versions (
  id              bigserial PRIMARY KEY,
  scheme_id       bigint NOT NULL REFERENCES platform_config.schemes(id),
  version_no      int NOT NULL,
  -- draft 草稿 · pending 待审批 · published 已发布（按生效期判定待生效 / 生效中 / 已停用）
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending', 'published')),
  params          jsonb NOT NULL,
  effective_from  date NOT NULL,
  effective_to    date,
  note            text,
  base_version_id bigint REFERENCES platform_config.versions(id),
  validation      jsonb,
  validated_at    timestamptz,
  simulation      jsonb,
  simulated_at    timestamptz,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  edited_by       uuid,
  edited_at       timestamptz NOT NULL DEFAULT now(),
  submitted_by    uuid,
  submitted_at    timestamptz,
  decided_by      uuid,
  decided_at      timestamptz,
  decision_note   text,
  UNIQUE (scheme_id, version_no),
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);

CREATE TABLE platform_config.change_log (
  id         bigserial PRIMARY KEY,
  version_id bigint NOT NULL REFERENCES platform_config.versions(id),
  action     text NOT NULL,
  path       text,
  old_value  jsonb,
  new_value  jsonb,
  actor_id   uuid,
  actor_name text,
  reason     text,
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX change_log_version_idx ON platform_config.change_log (version_id, id);

-- 期间锁：已核算确认 / 已发放的期间（YYYY-MM），对应期间生效的版本不可再改，新版本不得追溯到锁定期间
CREATE TABLE platform_config.period_locks (
  period    text PRIMARY KEY CHECK (period ~ '^\d{4}-\d{2}$'),
  reason    text NOT NULL,
  source    text,
  locked_by uuid,
  locked_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('platform.config.view', '查看配置方案与版本', 'platform.config'),
  ('platform.config.edit', '编辑配置草稿、校验、预演、提交审批', 'platform.config'),
  ('platform.config.approve', '审批配置版本发布', 'platform.config'),
  ('platform.config.lock', '锁定 / 解锁期间', 'platform.config')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('hr_admin', 'platform.config.view'), ('hr_admin', 'platform.config.edit'),
  ('finance', 'platform.config.view'), ('finance', 'platform.config.edit'), ('finance', 'platform.config.lock'),
  ('ops_manager', 'platform.config.view'),
  ('config_approver', 'platform.config.view'), ('config_approver', 'platform.config.approve')
ON CONFLICT DO NOTHING;
