-- SP-API S5：Amazon Ads API 报告（v3 推广商品报告）写入同一张广告日报表。金额列仍是记账币种（人民币），
-- 导入时按结算对账参数的汇率从广告账户币种折算；currency 记原币种，fx_rate 记所用汇率。source 区分来源（api = Ads API，空 = 领星 / 手工）。
ALTER TABLE l2_ads.ad_daily
  ADD COLUMN source text NOT NULL DEFAULT '',
  ADD COLUMN currency text NOT NULL DEFAULT '',
  ADD COLUMN fx_rate numeric(14,6),
  ADD COLUMN campaign_id text NOT NULL DEFAULT '',
  ADD COLUMN ad_group_id text NOT NULL DEFAULT '';
CREATE INDEX ad_daily_shop_day_idx ON l2_ads.ad_daily (shop, day) WHERE active;
