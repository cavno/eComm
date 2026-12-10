-- M6：经营复盘（PRD v2.0 §4.6、§6.4）。驾驶舱与激励健康度是只读汇总，暂无自有表；月度复盘包与行动项在阶段 2 落表。
CREATE SCHEMA IF NOT EXISTS l3_review;

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l3.review.view', '查看经营驾驶舱', 'l3.review'),
  ('l3.review.incentive_health', '查看激励健康度（含个人零发放原因）', 'l3.review')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('ops_manager', 'l3.review.view'), ('planner', 'l3.review.view'), ('finance', 'l3.review.view'), ('config_approver', 'l3.review.view'), ('hr_admin', 'l3.review.view'),
  ('finance', 'l3.review.incentive_health'), ('config_approver', 'l3.review.incentive_health'), ('hr_admin', 'l3.review.incentive_health')
ON CONFLICT DO NOTHING;
