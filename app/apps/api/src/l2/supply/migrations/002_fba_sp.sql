-- FBA 库存快照的第二个来源：SP-API 库存规划报告（GET_FBA_INVENTORY_PLANNING_DATA），与领星导出同表
--   source      LX（领星导出）/ SP（SP-API 报告）
--   shop        店铺编码（SP 报告按店铺账号拉取）；marketplace 站点；currency 仓储费等金额的站点币种
--   cost_source 单位采购 / 头程成本的来源：lx（领星导出自带）/ sales（销售明细最近月份）/ lx_stock（最近一份领星库存）/ 空 = 没找到
ALTER TABLE l2_supply.fba_stock
  ADD COLUMN source text NOT NULL DEFAULT 'LX',
  ADD COLUMN shop text NOT NULL DEFAULT '',
  ADD COLUMN marketplace text NOT NULL DEFAULT '',
  ADD COLUMN currency text NOT NULL DEFAULT '',
  ADD COLUMN cost_source text NOT NULL DEFAULT 'lx';

-- 生效快照：同一快照日有 SP 数据时只用 SP，不与领星导出重复计数
CREATE VIEW l2_supply.fba_stock_v AS
SELECT f.* FROM l2_supply.fba_stock f
 WHERE f.active
   AND (f.source = 'SP' OR NOT EXISTS (SELECT 1 FROM l2_supply.fba_stock s WHERE s.active AND s.source = 'SP' AND s.snap_date = f.snap_date));
