-- M4：直接授予角色的权限点；配置审批人（总经理）角色。配置人与审批人分离（v1.0 §17.0）。
INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('platform.identity.edit', '授予与收回角色', 'platform')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.roles(code, name, description, is_system) VALUES
  ('config_approver', '配置审批人', '审批配置版本发布（默认由总经理担任）；不得与配置编辑为同一人', true)
ON CONFLICT (code) DO NOTHING;
