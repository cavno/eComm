-- 待办中心（PRD v2.0 X3 MVP“系统待办”、v1.0 P11）：待办由各业务模块按其单据状态实时派生（不复制状态），
-- 本模块只负责汇总、派发到人、超时判断与“待办阻塞时长”组织度量（PRD v2.0 §5.5）。暂无自有表。
CREATE SCHEMA IF NOT EXISTS platform_todo;

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('platform.todo.view', '查看本人待办', 'platform.todo'),
  ('platform.todo.stats', '查看待办阻塞时长（组织度量）', 'platform.todo')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('employee', 'platform.todo.view'),
  ('hr_admin', 'platform.todo.stats'), ('config_approver', 'platform.todo.stats'), ('ops_manager', 'platform.todo.stats'), ('finance', 'platform.todo.stats')
ON CONFLICT DO NOTHING;
