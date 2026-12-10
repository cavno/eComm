-- 2026-12-10 决策：配置审批人（总经理）上线前先由“运营总监”岗位担任。
-- 以岗位权限包授予（任职即获得、离任即回收），不直接授给个人；配置人与审批人分离仍由配置治理按人校验。
-- 新库由 seed/org_v1.json 的岗位权限包写入；已有组织数据的库在此补齐。
INSERT INTO platform_org.position_roles(position_code, role_code)
SELECT code, 'config_approver' FROM platform_org.positions WHERE code = 'POS-20'
ON CONFLICT DO NOTHING;
