-- 阶段 2：D5 运营生命周期（PRD v2.0 D5）。老品档位判定（市场与品牌拆分月度数据）→ 组合评审建议角色；
-- 新品发射项目：判决书参数、G0 清单、作战周报（广告列取自广告日报）、阶段门 G1–G3 判决与签字、新品三本账。
CREATE SCHEMA IF NOT EXISTS l2_lifecycle;

-- 市场与品牌拆分（月）：领星 / 卖家精灵 / Brand Analytics 导出，按父 ASIN × 月
CREATE TABLE l2_lifecycle.market_monthly (
  id              bigserial PRIMARY KEY,
  batch_id        bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp              text NOT NULL,
  period          text NOT NULL,
  scope           text NOT NULL DEFAULT '',
  active          boolean NOT NULL DEFAULT true,
  superseded_by   bigint,
  parent_asin     text NOT NULL,
  month           text NOT NULL,
  market_units    numeric(16,2) NOT NULL DEFAULT 0,
  own_units       numeric(16,2) NOT NULL DEFAULT 0,
  brand_ad_sales  numeric(16,4),
  nonbrand_ad_sales numeric(16,4)
);
CREATE UNIQUE INDEX market_monthly_active_fp ON l2_lifecycle.market_monthly (fp) WHERE active;
CREATE INDEX market_monthly_parent_idx ON l2_lifecycle.market_monthly (parent_asin, month) WHERE active;
CREATE INDEX market_monthly_batch_idx ON l2_lifecycle.market_monthly (batch_id);

-- 新品作战周报（非广告列）：总销售额、件数、会话、累计评论与 SQP 份额（%）；广告列按周汇总广告日报
CREATE TABLE l2_lifecycle.launch_weekly (
  id              bigserial PRIMARY KEY,
  batch_id        bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp              text NOT NULL,
  period          text NOT NULL,
  scope           text NOT NULL DEFAULT '',
  active          boolean NOT NULL DEFAULT true,
  superseded_by   bigint,
  parent_asin     text NOT NULL,
  week_start      date NOT NULL,
  total_sales     numeric(16,4) NOT NULL DEFAULT 0,
  units           numeric(16,2) NOT NULL DEFAULT 0,
  sessions        numeric(16,2) NOT NULL DEFAULT 0,
  reviews         numeric(16,2) NOT NULL DEFAULT 0,
  imp_share       numeric(10,4),
  click_share     numeric(10,4),
  purchase_share  numeric(10,4)
);
CREATE UNIQUE INDEX launch_weekly_active_fp ON l2_lifecycle.launch_weekly (fp) WHERE active;
CREATE INDEX launch_weekly_parent_idx ON l2_lifecycle.launch_weekly (parent_asin, week_start) WHERE active;
CREATE INDEX launch_weekly_batch_idx ON l2_lifecycle.launch_weekly (batch_id);

-- 新品发射项目：一个父 ASIN 同时只有一个进行中的项目
CREATE TABLE l2_lifecycle.launches (
  id           bigserial PRIMARY KEY,
  parent_asin  text NOT NULL,
  name         text NOT NULL,
  start_date   date NOT NULL,
  params       jsonb NOT NULL,
  g0_checks    jsonb NOT NULL DEFAULT '[]',
  -- active 进行中 · graduated 已毕业（G3）· exited 已退出（G2）· closed 手工关闭
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'graduated', 'exited', 'closed')),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  closed_at    timestamptz
);
CREATE UNIQUE INDEX launches_active_parent ON l2_lifecycle.launches (parent_asin) WHERE status = 'active';

-- 阶段门签字：系统判决 + 签字人结论（采纳 / 改判，改判必须写理由）；判决快照留档。
-- 未放行的结论（G1 整改、G2 复审 / 手术、G3 依赖型警报）可在复审后再次签字，以最新一条为准。
CREATE TABLE l2_lifecycle.gate_decisions (
  id             bigserial PRIMARY KEY,
  launch_id      bigint NOT NULL REFERENCES l2_lifecycle.launches(id),
  gate           text NOT NULL CHECK (gate IN ('G0', 'G1', 'G2', 'G3')),
  week           int NOT NULL,
  system_status  text NOT NULL,
  system_verdict text NOT NULL,
  decision       text NOT NULL CHECK (decision IN ('accept', 'override')),
  outcome        text NOT NULL,
  suggest_role   text,
  note           text,
  snapshot       jsonb NOT NULL,
  decided_by     text NOT NULL,
  decided_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gate_decisions_launch_idx ON l2_lifecycle.gate_decisions (launch_id, gate, decided_at);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l2.lifecycle.view', '查看老品档位与新品发射（按数据范围）', 'l2.lifecycle'),
  ('l2.lifecycle.manage', '维护新品发射项目（判决书参数、G0 清单）', 'l2.lifecycle'),
  ('l2.lifecycle.decide', '阶段门签字（G0–G3）', 'l2.lifecycle')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('employee', 'l2.lifecycle.view'),
  ('operator', 'l2.lifecycle.manage'), ('developer', 'l2.lifecycle.manage'), ('ops_manager', 'l2.lifecycle.manage'),
  ('ops_manager', 'l2.lifecycle.decide')
ON CONFLICT DO NOTHING;

-- 假设参数表：档位阈值以判定树的实际参数为准；新品 G1 / G3 阈值登记为假设
UPDATE platform_rules.hypotheses
   SET param_label = '大盘增速 > 8% 且份额斜率 > 0.03 pp/月（或非品牌跑赢大盘）→ 再加速；增速 < −10% 且无份额进攻 → 退役收割；份额连降 3 月或斜率 < −0.05 → 防御战',
       current_value = '{"exit_market": -0.1, "exit_share_slope": 0.02, "defense_streak": 3, "defense_slope": -0.05, "up_market": 0.08, "up_share_slope": 0.03}',
       updated_at = now(), updated_by = 'migration'
 WHERE code = 'HYP-GEAR-GROWTH';
INSERT INTO platform_rules.hypotheses(code, name, param_label, current_value, source, statement, test_method, owner_position) VALUES
  ('HYP-LAUNCH-G1', '新品 G1 转化底线', '第 2 周末会话 CVR ≥ 尽调假设 × 0.7', '{"floor": 0.7}', '新品发射控制台 L2',
   '前两周会话 CVR 低于尽调假设 70% 的新品，先做详情页手术再加流量，比直接加预算的 G2 通过率更高。', '回测：历史新品第 2 周 CVR 与 G2 结果的关系', 'POS-05'),
  ('HYP-LAUNCH-G3', '新品 G3 毕业拐点', '放量期 ≥ 4 周，TACOS 斜率 < −0.1 pp/周 或自然占比斜率 > 0.15 pp/周', '{"min_weeks": 4, "tacos_slope": -0.1, "organic_slope": 0.15}', '新品发射控制台 L5',
   'TACOS 出现下行拐点的新品移交老品运营后 6 个月贡献利润为正。', '回测：G3 毕业与未毕业新品 6 个月后的贡献利润比较', 'POS-01')
ON CONFLICT (code) DO NOTHING;
