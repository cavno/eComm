-- Review 主题（SP-API Customer Feedback API v2024-06-01，按子 ASIN × 站点，每周刷新、只有英文）
-- getItemReviewTopics：正 / 负面各前 10 个主题，含本 ASIN、父 ASIN、类目节点三层指标，子主题与评论摘录
CREATE TABLE l2_cs.review_topics (
  id bigserial PRIMARY KEY, batch_id bigint NOT NULL REFERENCES platform_ingest.batches(id), fp text NOT NULL, period text NOT NULL,
  scope text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, superseded_by bigint,
  snap_date date NOT NULL, range_start date, asin text NOT NULL, marketplace text NOT NULL DEFAULT '', item_name text NOT NULL DEFAULT '',
  polarity text NOT NULL CHECK (polarity IN ('positive', 'negative')), rank int NOT NULL DEFAULT 0, topic text NOT NULL,
  mentions int, occurrence numeric(8,3), star_impact numeric(8,3),
  parent_mentions int, parent_occurrence numeric(8,3), parent_star_impact numeric(8,3),
  node_occurrence numeric(8,3), node_star_impact numeric(8,3),
  most_child_asin text NOT NULL DEFAULT '', most_child_mentions int,
  snippets text NOT NULL DEFAULT '', subtopics jsonb NOT NULL DEFAULT '[]'
);
CREATE UNIQUE INDEX review_topics_active_fp ON l2_cs.review_topics (fp) WHERE active;
CREATE INDEX review_topics_asin_idx ON l2_cs.review_topics (asin, marketplace, snap_date) WHERE active;
CREATE INDEX review_topics_batch_idx ON l2_cs.review_topics (batch_id);

-- getItemReviewTrends：近 6 个月每月提及占比（本 ASIN / 父 ASIN / 类目节点）
CREATE TABLE l2_cs.review_trends (
  id bigserial PRIMARY KEY, batch_id bigint NOT NULL REFERENCES platform_ingest.batches(id), fp text NOT NULL, period text NOT NULL,
  scope text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, superseded_by bigint,
  snap_date date NOT NULL, asin text NOT NULL, marketplace text NOT NULL DEFAULT '',
  polarity text NOT NULL CHECK (polarity IN ('positive', 'negative')), topic text NOT NULL, month text NOT NULL,
  occurrence numeric(8,3), parent_occurrence numeric(8,3), node_occurrence numeric(8,3)
);
CREATE UNIQUE INDEX review_trends_active_fp ON l2_cs.review_trends (fp) WHERE active;
CREATE INDEX review_trends_asin_idx ON l2_cs.review_trends (asin, marketplace, snap_date) WHERE active;
CREATE INDEX review_trends_batch_idx ON l2_cs.review_trends (batch_id);
