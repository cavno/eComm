-- ABA 热门搜索词（品牌分析 · Search Terms）：一个搜索词 × 报告周期一行，SFR + 点击最多的前三个 ASIN 的点击份额 / 转化份额。
-- 市场尽调结构维按核心词取最近一期；关键词节奏按周 SFR 序列。
CREATE TABLE l2_keywords.aba_terms (
  id bigserial PRIMARY KEY, batch_id bigint NOT NULL REFERENCES platform_ingest.batches(id), fp text NOT NULL, period text NOT NULL,
  scope text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, superseded_by bigint,
  report_date date NOT NULL, range_type text NOT NULL DEFAULT 'WEEK', marketplace text NOT NULL DEFAULT 'US', department text NOT NULL DEFAULT '',
  search_term text NOT NULL, sfr numeric(14,0) NOT NULL,
  asin1 text NOT NULL DEFAULT '', cs1 numeric(8,6) NOT NULL DEFAULT 0, vs1 numeric(8,6) NOT NULL DEFAULT 0,
  asin2 text NOT NULL DEFAULT '', cs2 numeric(8,6) NOT NULL DEFAULT 0, vs2 numeric(8,6) NOT NULL DEFAULT 0,
  asin3 text NOT NULL DEFAULT '', cs3 numeric(8,6) NOT NULL DEFAULT 0, vs3 numeric(8,6) NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX aba_terms_active_fp ON l2_keywords.aba_terms (fp) WHERE active;
CREATE INDEX aba_terms_term_idx ON l2_keywords.aba_terms (search_term, report_date) WHERE active;
CREATE INDEX aba_terms_batch_idx ON l2_keywords.aba_terms (batch_id);
