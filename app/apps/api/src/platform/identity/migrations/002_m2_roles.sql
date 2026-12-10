-- M2：岗位权限包用到的业务角色与权限点（岗位 → 角色 → 权限点）
INSERT INTO platform_identity.roles(code, name, description, is_system) VALUES
  ('hr_admin', 'HR / 组织管理员', '维护组织、岗位、职责、员工与任职', true),
  ('ops_manager', '经营管理者', '运营总监、运营部门经理：查看所辖范围经营数据', true),
  ('operator', '运营', '运营主管 / 专员', true),
  ('planner', '计划', '订单与计划管理专家', true),
  ('analyst', '数据分析', '数据分析师', true),
  ('developer', '产品开发', '产品开发', true),
  ('advertiser', '广告投放', '广告投放专员', true),
  ('purchaser', '采购', '采购经理、采购主管 / 采购员', true),
  ('finance', '财务', '财务分析经理', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('platform.org.view', '查看组织、岗位、职责与员工', 'platform.org'),
  ('platform.org.edit', '维护组织、岗位、职责与员工', 'platform.org'),
  ('platform.org.salary.view', '查看薪资（敏感字段）', 'platform.org'),
  ('platform.mdm.view', '查看店铺、产品与责任归属', 'platform.mdm'),
  ('platform.mdm.view_all', '查看全部产品（不受数据范围限制）', 'platform.mdm'),
  ('platform.mdm.ownership.edit', '维护责任归属与交接', 'platform.mdm')
ON CONFLICT (code) DO NOTHING;

INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('employee', 'platform.org.view'),
  ('employee', 'platform.mdm.view'),
  ('hr_admin', 'platform.org.edit'),
  ('hr_admin', 'platform.org.salary.view'),
  ('hr_admin', 'platform.mdm.ownership.edit'),
  ('ops_manager', 'platform.mdm.ownership.edit'),
  ('planner', 'platform.mdm.view_all'),
  ('analyst', 'platform.mdm.view_all'),
  ('finance', 'platform.mdm.view_all'),
  ('finance', 'platform.org.salary.view')
ON CONFLICT DO NOTHING;
