-- 组织切换预演（PRD v1.0 §17.4.3）：草稿组织版本 + 人员映射 → 影响预演 → 审批 → 定时生效
CREATE TABLE platform_org.switch_plans (
  id             bigserial PRIMARY KEY,
  name           text NOT NULL,
  template       text NOT NULL DEFAULT 'copy' CHECK (template IN ('copy', 'functional')),
  draft_version  text NOT NULL UNIQUE REFERENCES platform_org.org_versions(code) ON DELETE CASCADE,
  base_version   text NOT NULL REFERENCES platform_org.org_versions(code),
  effective_date date NOT NULL,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected', 'applied', 'cancelled')),
  reason         text,
  -- 提交时冻结的影响预演结果（审批人看到的就是提交时的版本）
  impact         jsonb,
  created_by     uuid,
  created_name   text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  submitted_at   timestamptz,
  decided_by     uuid,
  decided_name   text,
  decided_at     timestamptz,
  decision_note  text,
  applied_at     timestamptz
);

-- 人员映射表：旧主任职 → 新岗位 / 新组织单元；secondary_units 为虚线（兼岗）挂靠，如运营专员虚线挂产品线
CREATE TABLE platform_org.migration_map (
  plan_id         bigint NOT NULL REFERENCES platform_org.switch_plans(id) ON DELETE CASCADE,
  employee_id     uuid NOT NULL REFERENCES platform_org.employees(id),
  from_position   text NOT NULL,
  from_unit       text NOT NULL,
  to_position     text NOT NULL REFERENCES platform_org.positions(code),
  to_unit         text NOT NULL,
  secondary_units text[] NOT NULL DEFAULT '{}',
  note            text,
  PRIMARY KEY (plan_id, employee_id)
);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('platform.org.switch.view', '查看组织切换方案与影响预演', 'platform.org'),
  ('platform.org.switch.edit', '编制组织切换方案（草稿组织、人员映射、提交）', 'platform.org'),
  ('platform.org.switch.approve', '审批组织切换方案（不能审批本人编制的方案）', 'platform.org')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('hr_admin', 'platform.org.switch.view'), ('hr_admin', 'platform.org.switch.edit'),
  ('ops_manager', 'platform.org.switch.view'), ('ops_manager', 'platform.org.switch.edit'),
  ('config_approver', 'platform.org.switch.view'), ('config_approver', 'platform.org.switch.approve'),
  ('analyst', 'platform.org.switch.view'), ('finance', 'platform.org.switch.view')
ON CONFLICT DO NOTHING;
