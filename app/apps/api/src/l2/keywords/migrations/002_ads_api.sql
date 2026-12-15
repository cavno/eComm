-- SP-API S5：Ads API 商品推广搜索词报告（spSearchTerm）写入同一张表。金额折成记账币种，currency 记原币种、fx_rate 记汇率；
-- 搜索词报告不带 SKU，MSKU 在导入时按同店铺、同广告活动 + 广告组的推广商品（广告日报）补上。
ALTER TABLE l2_keywords.search_terms
  ADD COLUMN source text NOT NULL DEFAULT '',
  ADD COLUMN currency text NOT NULL DEFAULT '',
  ADD COLUMN fx_rate numeric(14,6),
  ADD COLUMN keyword_type text NOT NULL DEFAULT '';
