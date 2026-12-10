-- P2 身份与权限：功能权限（RBAC）。数据权限 / 字段权限 / 岗位权限包在 M2 扩展。
CREATE SCHEMA IF NOT EXISTS platform_identity;

CREATE TABLE platform_identity.users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username      text NOT NULL UNIQUE,
  display_name  text NOT NULL,
  password_hash text NOT NULL,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_identity.roles (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  description text,
  is_system   boolean NOT NULL DEFAULT false
);

CREATE TABLE platform_identity.permissions (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  module      text NOT NULL
);

CREATE TABLE platform_identity.role_permissions (
  role_code       text NOT NULL REFERENCES platform_identity.roles(code) ON DELETE CASCADE,
  permission_code text NOT NULL REFERENCES platform_identity.permissions(code) ON DELETE CASCADE,
  PRIMARY KEY (role_code, permission_code)
);

CREATE TABLE platform_identity.user_roles (
  user_id   uuid NOT NULL REFERENCES platform_identity.users(id) ON DELETE CASCADE,
  role_code text NOT NULL REFERENCES platform_identity.roles(code) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_code)
);

-- 系统内置角色：超级管理员拥有通配权限 *
INSERT INTO platform_identity.roles(code, name, description, is_system) VALUES
  ('super_admin', '超级管理员', '拥有全部权限（通配 *）', true),
  ('employee', '普通员工', '登录、查看工作台与已挂载工具', true);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('*', '全部权限', 'platform'),
  ('platform.workbench.view', '查看工作台', 'platform'),
  ('platform.tools.use', '使用方法论工具', 'platform'),
  ('platform.registry.view', '查看应用注册表', 'platform'),
  ('platform.audit.view', '查看审计日志', 'platform'),
  ('platform.identity.view', '查看用户与角色', 'platform');

INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('super_admin', '*'),
  ('employee', 'platform.workbench.view'),
  ('employee', 'platform.tools.use');
