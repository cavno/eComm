-- 阶段 2：D3 流量与关键词（PRD v2.0 §8.1、§8.5“关键词结构分析台、搜索词分组台 → 规则包化；玩具万级关键词批处理引擎 → 服务端作业”）。
-- 输入：SP 搜索词报告（按自然月）。规则包（配置类型 keyword_rule_pack）按父 ASIN / 品类选用；
-- 批处理作业按父 ASIN 聚合去重、意图路由、收缩估计、逐词决策、词根与跨期 Diff，结果按作业留档；
-- 可执行建议由广告 / 运营审核，通过的导出亚马逊 Bulk 表（含否定实体）；直接写回 Ads API 在阶段 3。
CREATE SCHEMA IF NOT EXISTS l2_keywords;

CREATE TABLE l2_keywords.search_terms (
  id            bigserial PRIMARY KEY,
  batch_id      bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp            text NOT NULL,
  period        text NOT NULL,
  scope         text NOT NULL DEFAULT '',
  active        boolean NOT NULL DEFAULT true,
  superseded_by bigint,
  report_from   date NOT NULL,
  report_to     date NOT NULL,
  shop          text NOT NULL DEFAULT '',
  campaign      text NOT NULL,
  ad_group      text NOT NULL DEFAULT '',
  targeting     text NOT NULL DEFAULT '',
  match_type    text NOT NULL DEFAULT '',
  search_term   text NOT NULL,
  msku          text NOT NULL DEFAULT '',
  parent_asin   text NOT NULL DEFAULT '',
  impressions   numeric(16,2) NOT NULL DEFAULT 0,
  clicks        numeric(16,2) NOT NULL DEFAULT 0,
  spend         numeric(16,4) NOT NULL DEFAULT 0,
  sales         numeric(16,4) NOT NULL DEFAULT 0,
  orders        numeric(16,2) NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX search_terms_active_fp ON l2_keywords.search_terms (fp) WHERE active;
CREATE INDEX search_terms_period_idx ON l2_keywords.search_terms (period) WHERE active;
CREATE INDEX search_terms_batch_idx ON l2_keywords.search_terms (batch_id);

CREATE TABLE l2_keywords.runs (
  id          bigserial PRIMARY KEY,
  period      text NOT NULL,
  stats       jsonb NOT NULL DEFAULT '{}',
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  duration_ms int
);
CREATE INDEX runs_period_idx ON l2_keywords.runs (period, id);

-- 父 ASIN 结果：规则包快照、目标 ACOS 与来源、季节模式、意图先验、汇总与跨期 Diff
CREATE TABLE l2_keywords.run_parents (
  run_id        bigint NOT NULL REFERENCES l2_keywords.runs(id) ON DELETE CASCADE,
  parent_asin   text NOT NULL,
  pack_ref      text NOT NULL,
  pack          jsonb NOT NULL,
  target_acos   numeric(8,4) NOT NULL,
  target_source text NOT NULL,
  season_mode   text NOT NULL,
  ad_pack       text NOT NULL,
  priors        jsonb NOT NULL,
  summary       jsonb NOT NULL,
  roots         jsonb NOT NULL DEFAULT '[]',
  diff          jsonb NOT NULL DEFAULT '[]',
  notes         text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (run_id, parent_asin)
);

-- 逐词结果；action = HOLD 的为 info（只看不审），其余 pending 待审 → accepted / rejected；新作业替代旧的待审
CREATE TABLE l2_keywords.run_terms (
  id          bigserial PRIMARY KEY,
  run_id      bigint NOT NULL REFERENCES l2_keywords.runs(id) ON DELETE CASCADE,
  parent_asin text NOT NULL,
  term        text NOT NULL,
  display     text NOT NULL,
  intent      text NOT NULL,
  tags        jsonb NOT NULL DEFAULT '[]',
  impressions numeric(16,2) NOT NULL,
  clicks      numeric(16,2) NOT NULL,
  spend       numeric(16,4) NOT NULL,
  sales       numeric(16,4) NOT NULL,
  orders      numeric(16,2) NOT NULL,
  scvr        numeric(10,6),
  wlo         numeric(10,6),
  whi         numeric(10,6),
  acos_s      numeric(12,6),
  cpc         numeric(12,4),
  action      text NOT NULL CHECK (action IN ('NEG_PHRASE', 'NEG_EXACT', 'NEG_PRODUCT', 'ROOT_NEG', 'HARVEST', 'BID', 'HOLD')),
  cabin       text,
  match_type  text,
  -- 否定词文本：前置否定为命中的否定词、词根否定为词根
  neg_text    text,
  bid         numeric(12,4),
  multiplier  numeric(8,4),
  reasons     text[] NOT NULL DEFAULT '{}',
  flags       text[] NOT NULL DEFAULT '{}',
  sources     jsonb NOT NULL DEFAULT '[]',
  isolate     jsonb NOT NULL DEFAULT '[]',
  status      text NOT NULL CHECK (status IN ('info', 'pending', 'accepted', 'rejected', 'superseded')),
  note        text,
  decided_by  text,
  decided_at  timestamptz,
  exported_at timestamptz
);
CREATE INDEX run_terms_run_idx ON l2_keywords.run_terms (run_id, parent_asin);
CREATE INDEX run_terms_status_idx ON l2_keywords.run_terms (status, parent_asin);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l2.keywords.view', '查看关键词规则包与批处理结果（按数据范围）', 'l2.keywords'),
  ('l2.keywords.run', '运行关键词批处理作业', 'l2.keywords'),
  ('l2.keywords.decide', '审核关键词建议并导出 Bulk 表', 'l2.keywords')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('employee', 'l2.keywords.view'),
  ('advertiser', 'l2.keywords.run'), ('ops_manager', 'l2.keywords.run'), ('operator', 'l2.keywords.run'),
  ('advertiser', 'l2.keywords.decide'), ('ops_manager', 'l2.keywords.decide'), ('operator', 'l2.keywords.decide')
ON CONFLICT DO NOTHING;

INSERT INTO platform_rules.hypotheses(code, name, param_label, current_value, source, statement, test_method, owner_position) VALUES
  ('HYP-KW-EB', '关键词收缩估计防抖', '按意图类目 DerSimonian-Laird 先验收缩 CVR；成熟点击 30；零单否定须 3/n < 先验', '{"min_clicks_mature": 30, "prior_min_clicks": 5, "prior_min_terms": 4}', '关键词结构分析台 M4 / 广告实验台 M7',
   '按收缩 CVR 决策的否定与晋升，比按原始 CVR 决策误伤的有单词更少、晋升后 30 天的 ACOS 更稳。', '留出对照：同类目一半父 ASIN 按原始 CVR、一半按收缩 CVR，比较误否定率与晋升词后续 ACOS', 'POS-08')
ON CONFLICT (code) DO NOTHING;
