-- 阶段 2：D6 计划与预测（PRD v2.0 §8.1、§8.5“月销预测台 → 批量预测作业”）。
-- 输入：月度需求与流量（业务报告按月汇总 + 断货天数 + 促销增量 + 广告花费 / 点击）、库存快照；市场购买量取自 l2_lifecycle。
-- 预测作业按父 ASIN 批量运行三腿回测与合成，结果按作业留档；补货建议由运营确认（确认前过认证阻断）。
CREATE SCHEMA IF NOT EXISTS l2_forecast;

CREATE TABLE l2_forecast.demand_monthly (
  id            bigserial PRIMARY KEY,
  batch_id      bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp            text NOT NULL,
  period        text NOT NULL,
  scope         text NOT NULL DEFAULT '',
  active        boolean NOT NULL DEFAULT true,
  superseded_by bigint,
  parent_asin   text NOT NULL,
  month         text NOT NULL,
  units         numeric(16,2) NOT NULL DEFAULT 0,
  sessions      numeric(16,2) NOT NULL DEFAULT 0,
  oos_days      int NOT NULL DEFAULT 0,
  promo_units   numeric(16,2) NOT NULL DEFAULT 0,
  ad_spend      numeric(16,4),
  ad_clicks     numeric(16,2)
);
CREATE UNIQUE INDEX demand_monthly_active_fp ON l2_forecast.demand_monthly (fp) WHERE active;
CREATE INDEX demand_monthly_parent_idx ON l2_forecast.demand_monthly (parent_asin, month) WHERE active;
CREATE INDEX demand_monthly_batch_idx ON l2_forecast.demand_monthly (batch_id);

CREATE TABLE l2_forecast.inventory_snapshots (
  id            bigserial PRIMARY KEY,
  batch_id      bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp            text NOT NULL,
  period        text NOT NULL,
  scope         text NOT NULL DEFAULT '',
  active        boolean NOT NULL DEFAULT true,
  superseded_by bigint,
  parent_asin   text NOT NULL,
  snap_date     date NOT NULL,
  onhand        numeric(16,2) NOT NULL DEFAULT 0,
  inbound       numeric(16,2) NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX inventory_snapshots_active_fp ON l2_forecast.inventory_snapshots (fp) WHERE active;
CREATE INDEX inventory_snapshots_parent_idx ON l2_forecast.inventory_snapshots (parent_asin, snap_date) WHERE active;
CREATE INDEX inventory_snapshots_batch_idx ON l2_forecast.inventory_snapshots (batch_id);

-- 预测作业：as_of 为最后一个实际月；参数含花费计划来源、份额调整、促销计划
CREATE TABLE l2_forecast.runs (
  id           bigserial PRIMARY KEY,
  as_of        text NOT NULL,
  horizon      int NOT NULL,
  settings     jsonb NOT NULL,
  settings_ref text NOT NULL,
  params       jsonb NOT NULL DEFAULT '{}',
  stats        jsonb NOT NULL DEFAULT '{}',
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  duration_ms  int
);
CREATE INDEX runs_as_of_idx ON l2_forecast.runs (as_of, id);

-- 父 ASIN 结果：ok 已预测 · insufficient 历史不足 · no_model 回测无可用的腿
CREATE TABLE l2_forecast.results (
  run_id      bigint NOT NULL REFERENCES l2_forecast.runs(id) ON DELETE CASCADE,
  parent_asin text NOT NULL,
  status      text NOT NULL CHECK (status IN ('ok', 'insufficient', 'no_model')),
  months      int NOT NULL,
  backtest    jsonb,
  history     jsonb NOT NULL,
  forecast    jsonb NOT NULL DEFAULT '[]',
  notes       text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (run_id, parent_asin)
);

-- 补货建议：pending 待确认 · confirmed 已确认（可调整数量）· dismissed 不补 · superseded 被新作业替代
CREATE TABLE l2_forecast.replenishments (
  id             bigserial PRIMARY KEY,
  run_id         bigint NOT NULL REFERENCES l2_forecast.runs(id) ON DELETE CASCADE,
  parent_asin    text NOT NULL,
  snap_date      date,
  calc           jsonb NOT NULL,
  suggested_qty  int NOT NULL,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'dismissed', 'superseded')),
  final_qty      int,
  note           text,
  gate           jsonb,
  decided_by     text,
  decided_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX replenishments_status_idx ON l2_forecast.replenishments (status, parent_asin);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l2.forecast.view', '查看月销预测与补货建议（按数据范围）', 'l2.forecast'),
  ('l2.forecast.run', '运行预测作业', 'l2.forecast'),
  ('l2.forecast.confirm', '确认补货建议', 'l2.forecast')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('employee', 'l2.forecast.view'),
  ('planner', 'l2.forecast.run'), ('ops_manager', 'l2.forecast.run'), ('operator', 'l2.forecast.run'),
  ('planner', 'l2.forecast.confirm'), ('ops_manager', 'l2.forecast.confirm'), ('operator', 'l2.forecast.confirm')
ON CONFLICT DO NOTHING;

INSERT INTO platform_rules.hypotheses(code, name, param_label, current_value, source, statement, test_method, owner_position) VALUES
  ('HYP-FC-RANKDMG', '缺货隐性成本（排名资产折损）', 'Cu = 单件广告前贡献 + 售价 × 8%；旺季（10–12 月）× 1.5', '{"rank_damage_ratio": 0.08, "peak_months": [10, 11, 12], "peak_multiplier": 1.5}', '月销预测台 F6',
   '把断货后的排名折损计入缺货成本、旺季上调服务水平，比只按毛利定服务水平的断货损失更小。', '回测：按两种服务水平模拟过去 12 个月的断货件数与超储资金', 'POS-03'),
  ('HYP-FC-FVA', '预测增值（FVA）纪律', '三腿合成的回测 WAPE 必须低于季节朴素基准，否则按基准报数', '{"benchmark": "季节朴素 × 近 3 月同比"}', '月销预测台 F5',
   '三腿合成预测的 WAPE 低于“去年同月 × 近 3 月同比”的朴素基准。', '滚动回测：每月比较合成与基准的 WAPE', 'POS-04')
ON CONFLICT (code) DO NOTHING;
