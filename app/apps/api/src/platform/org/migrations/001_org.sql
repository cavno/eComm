-- K2 组织、岗位、职责（PRD v2.0 第 5 章；v1.0 §17.4.6）
CREATE SCHEMA IF NOT EXISTS platform_org;

CREATE TABLE platform_org.org_versions (
  code           text PRIMARY KEY,
  name           text NOT NULL,
  mode           text NOT NULL CHECK (mode IN ('department', 'functional')),
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
  effective_from date,
  effective_to   date,
  source         text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
-- 同一时点只能有一个生效的组织版本
CREATE UNIQUE INDEX org_versions_one_active ON platform_org.org_versions ((status)) WHERE status = 'active';

CREATE TABLE platform_org.org_units (
  version_code text NOT NULL REFERENCES platform_org.org_versions(code) ON DELETE CASCADE,
  code         text NOT NULL,
  name         text NOT NULL,
  parent_code  text,
  unit_type    text NOT NULL CHECK (unit_type IN ('investment_center', 'profit_center', 'cost_center', 'expense_center', 'professional_center', 'functional', 'virtual')),
  tree         text NOT NULL DEFAULT 'admin' CHECK (tree IN ('admin', 'accounting', 'access')),
  headcount    int NOT NULL DEFAULT 0,
  sort         int NOT NULL DEFAULT 0,
  PRIMARY KEY (version_code, code)
);

-- 岗位与组织解耦：岗位挂岗位族 + 职级，默认所属部门仅作参考，任职时再指定部门
CREATE TABLE platform_org.positions (
  code           text PRIMARY KEY,
  name           text NOT NULL,
  family         text NOT NULL,
  grade          text NOT NULL,
  default_unit   text,
  headcount      int NOT NULL DEFAULT 0,
  incentive_code text,
  data_scope     text NOT NULL DEFAULT 'own' CHECK (data_scope IN ('own', 'dept', 'all')),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired'))
);

-- 岗位权限包：任职即获得这些角色，离任即回收
CREATE TABLE platform_org.position_roles (
  position_code text NOT NULL REFERENCES platform_org.positions(code) ON DELETE CASCADE,
  role_code     text NOT NULL,
  PRIMARY KEY (position_code, role_code)
);

CREATE TABLE platform_org.duties (
  id            bigserial PRIMARY KEY,
  position_code text NOT NULL REFERENCES platform_org.positions(code) ON DELETE CASCADE,
  seq           int NOT NULL,
  text          text NOT NULL,
  source        text,
  UNIQUE (position_code, seq)
);

-- 职责落点：流程节点 / 指标 / 定性
CREATE TABLE platform_org.duty_anchors (
  id          bigserial PRIMARY KEY,
  duty_id     bigint NOT NULL REFERENCES platform_org.duties(id) ON DELETE CASCADE,
  anchor_type text NOT NULL CHECK (anchor_type IN ('process', 'metric', 'qualitative')),
  ref_code    text,
  name        text NOT NULL,
  raci        char(1) CHECK (raci IN ('R', 'A', 'C', 'I')),
  frequency   text,
  CHECK (anchor_type = 'qualitative' OR ref_code IS NOT NULL)
);

CREATE TABLE platform_org.employees (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  emp_no     text NOT NULL UNIQUE,
  name       text NOT NULL,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'left')),
  user_id    uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 敏感字段单独成表，便于字段级权限控制
CREATE TABLE platform_org.employee_comp (
  employee_id    uuid PRIMARY KEY REFERENCES platform_org.employees(id) ON DELETE CASCADE,
  monthly_salary numeric(12, 2),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_org.assignments (
  id            bigserial PRIMARY KEY,
  employee_id   uuid NOT NULL REFERENCES platform_org.employees(id) ON DELETE CASCADE,
  position_code text NOT NULL REFERENCES platform_org.positions(code),
  unit_code     text NOT NULL,
  grade         text,
  is_primary    boolean NOT NULL DEFAULT true,
  valid_from    date NOT NULL,
  valid_to      date,
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX assignments_employee_idx ON platform_org.assignments (employee_id);

-- 公开读契约：当前有效任职带来的角色（身份模块据此派生权限）
CREATE VIEW platform_org.v_user_position_roles AS
SELECT DISTINCT e.user_id, pr.role_code
  FROM platform_org.employees e
  JOIN platform_org.assignments a ON a.employee_id = e.id
  JOIN platform_org.position_roles pr ON pr.position_code = a.position_code
 WHERE e.user_id IS NOT NULL AND e.status = 'active'
   AND a.valid_from <= current_date AND (a.valid_to IS NULL OR a.valid_to >= current_date);
