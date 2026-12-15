-- SP-API S4：用结算交易 + Data Kiosk 经济数据 + 成本表重建 42 列销售明细；发布会替换整月结算口径销售明细（可回滚），单独授权
INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l2.finance.sales_rebuild.publish', '发布重建的销售明细（替换整月结算口径）', 'l2.finance')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('finance', 'l2.finance.sales_rebuild.publish')
ON CONFLICT DO NOTHING;
