-- 结算报告自带币种（Flat File V2 的 currency 列、Date Range 报告说明行里的 “All amounts in USD”），优先于按商城推断。
ALTER TABLE l2_finance.settlement_txns ADD COLUMN currency text NOT NULL DEFAULT '';
