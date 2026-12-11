-- 阶段 2 · 规则引擎（平台扩展 X2）与假设参数表（PRD v2.0 §6.6、§3.2 X2）。
-- 方法论工具中的经验参数登记为“假设”，用回测或对照组检验；规则集（JSON 条件 + 安全表达式）走配置治理（版本、审批、回滚），
-- 执行模式 自动 / 审核 / 仅建议；命中对象按确定性哈希留出对照组，规则 ROI = 采纳组与对照组的变化差（双重差分）。
CREATE SCHEMA IF NOT EXISTS platform_rules;

CREATE TABLE platform_rules.hypotheses (
  code            text PRIMARY KEY,
  name            text NOT NULL,
  param_label     text NOT NULL,
  current_value   jsonb NOT NULL,
  source          text NOT NULL,
  statement       text NOT NULL,
  test_method     text NOT NULL,
  -- untested 未检验 · supported 支持 · rejected 不支持 · revise 需修改
  status          text NOT NULL DEFAULT 'untested' CHECK (status IN ('untested', 'supported', 'rejected', 'revise')),
  owner_position  text,
  last_tested_on  date,
  last_conclusion text,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      text
);

CREATE TABLE platform_rules.hypothesis_tests (
  id           bigserial PRIMARY KEY,
  code         text NOT NULL REFERENCES platform_rules.hypotheses(code),
  tested_on    date NOT NULL,
  method       text NOT NULL CHECK (method IN ('control_group', 'backtest', 'other')),
  design       jsonb NOT NULL DEFAULT '{}',
  result       jsonb NOT NULL DEFAULT '{}',
  conclusion   text NOT NULL,
  status_after text NOT NULL CHECK (status_after IN ('untested', 'supported', 'rejected', 'revise')),
  recorded_by  text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_rules.runs (
  id          bigserial PRIMARY KEY,
  set_code    text NOT NULL,
  version_id  bigint NOT NULL,
  rule_code   text NOT NULL,
  subject     text NOT NULL,
  as_of       date NOT NULL,
  window_from date NOT NULL,
  subjects    int NOT NULL,
  matched     int NOT NULL,
  rule        jsonb NOT NULL,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (version_id, rule_code, as_of)
);

CREATE TABLE platform_rules.hits (
  id            bigserial PRIMARY KEY,
  run_id        bigint NOT NULL REFERENCES platform_rules.runs(id) ON DELETE CASCADE,
  rule_code     text NOT NULL,
  subject_key   text NOT NULL,
  subject_label text NOT NULL,
  parent_asin   text,
  metrics       jsonb NOT NULL,
  grp           text NOT NULL CHECK (grp IN ('treat', 'control')),
  mode          text NOT NULL CHECK (mode IN ('auto', 'review', 'suggest')),
  action        jsonb NOT NULL,
  -- suggested 已建议 · pending 待审核 · accepted 已采纳待执行 · rejected 审核驳回 · executed 已执行 · dismissed 不执行 · holdout 对照组（不建议，仅观察）
  status        text NOT NULL CHECK (status IN ('suggested', 'pending', 'accepted', 'rejected', 'executed', 'dismissed', 'holdout')),
  decided_by    text,
  decided_at    timestamptz,
  note          text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hits_status_idx ON platform_rules.hits(status);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('platform.rules.view', '查看规则、建议与假设参数表', 'platform.rules'),
  ('platform.rules.run', '运行规则集', 'platform.rules'),
  ('platform.rules.review', '审核“审核模式”规则产生的建议', 'platform.rules'),
  ('platform.rules.adopt', '标记建议已执行 / 不执行', 'platform.rules'),
  ('platform.rules.hypothesis', '维护假设参数、记录检验结论', 'platform.rules')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('employee', 'platform.rules.view'),
  ('advertiser', 'platform.rules.run'), ('advertiser', 'platform.rules.adopt'), ('operator', 'platform.rules.adopt'),
  ('ops_manager', 'platform.rules.run'), ('ops_manager', 'platform.rules.review'), ('ops_manager', 'platform.rules.adopt'), ('ops_manager', 'platform.rules.hypothesis'),
  ('analyst', 'platform.rules.run'), ('analyst', 'platform.rules.hypothesis'), ('finance', 'platform.rules.hypothesis'),
  ('config_approver', 'platform.rules.review')
ON CONFLICT DO NOTHING;

-- 首批假设：来自本仓库方法论工具与已上线规则中的经验参数（PRD §6.6 列举），初始均为“未检验”。
INSERT INTO platform_rules.hypotheses(code, name, param_label, current_value, source, statement, test_method, owner_position) VALUES
  ('HYP-ADS-BREAKER', '广告熔断：点击充足仍不转化', 'clicks ≥ 150 且 CVR < 基准 × 0.6', '{"min_clicks": 150, "cvr_ratio": 0.6}', '广告投放逻辑实验台 ⑥ 产品警报',
   '点击已达 150 次而 CVR 仍低于父 ASIN 基准的 60% 时，问题在产品 / Listing 而不在出价；继续投放的边际回报为负，应暂停并修 Listing。', '对照组：命中对象留出 20% 不执行，比较其后 14 天 ACOS 变化', 'POS-08'),
  ('HYP-ADS-BIDDOWN', 'ACOS 超标降价', 'ACOS > 35% 且点击 ≥ 30 时降价 15%', '{"max_acos": 0.35, "min_clicks": 30, "bid_change": -0.15}', '广告投放逻辑实验台（调价）',
   'ACOS 超过 35% 的投放降价 15% 后，ACOS 下降且销售额降幅小于花费降幅。', '对照组：留出 20%，比较其后 14 天 ACOS 与广告销售额变化', 'POS-08'),
  ('HYP-KW-SHRINK', '关键词 CVR 经验贝叶斯收缩', '收缩 CVR = (订单 + μν) ÷ (点击 + ν)，ν 矩估计', '{"nu": "auto"}', '关键词结构分析台',
   '按意图类别收缩后的 CVR 比裸 CVR 更能预测下期转化，用它做加价 / 杀词决策误判更少。', '回测：用上期收缩 CVR 与裸 CVR 分别预测下期 CVR，比较误差', 'POS-04'),
  ('HYP-KW-DAMP', '低点击阻尼', '置信权重 = min(1, clicks / 40)', '{"clicks": 40}', '玩具万级关键词批处理引擎',
   '点击不足 40 次的词按比例降低决策权重，可减少小样本误杀。', '回测：比较不同阻尼常数下杀词后 30 天的误杀率', 'POS-04'),
  ('HYP-INV-GLIDE', '库存滑行系数', '第 w 周可售按 0.85^w 衰减', '{"decay": 0.85}', '月销预测台 / 老品资产管理台',
   '断货前库存按每周 0.85 衰减估计可售，能更准确地预测断货日期。', '回测：比较预测断货日与实际断货日的偏差', 'POS-03'),
  ('HYP-GEAR-GROWTH', '老品档位：大盘增速阈值', '大盘增速 > 8% 升档；−5% 以下降档；份额 10% 判定', '{"market_growth_up": 0.08, "market_growth_down": -0.05, "share": 0.10}', '老品资产管理台 A1',
   '大盘增速超过 8% 时追加投入的边际回报为正。', '对照组：同类父 ASIN 中执行升档与未执行组比较 60 天贡献利润', 'POS-01'),
  ('HYP-LAUNCH-BOOKS', '新品三本账配比', '防御 / 效率 / 探索 预算配比按档位预设', '{"by_gear": "见老品台 / 发射台预设"}', '新品发射控制台 L3、老品资产管理台',
   '按预设配比分配三本账，比平均分配有更高的投入产出。', '对照组：同期新品按预设与自定配比比较 G2 达成率', 'POS-01'),
  ('HYP-LAUNCH-G2', '新品 G2 生死线', 'G2 CVR 线 = 平衡 CVR × 0.85', '{"discount": 0.85}', '新品发射控制台',
   '评论未到稳态时，CVR 不低于平衡 CVR 的 85% 的新品最终能盈利。', '回测：历史新品按 G2 判定结果与 6 个月后盈亏比对', 'POS-05'),
  ('HYP-ROI-GATE', '提成 ROI 门槛', '滚动 3 个月 ROI ≥ 2.0', '{"roi_gate": 2.0, "window_months": 3}', '提成方案 DEMO-OPS-01（Q1 确认）',
   'ROI 门槛 2.0 能约束资金效率而不压缩旺季投入（滚动口径对冲备货期）。', '回测：旺季前后按当月与滚动口径比较门槛触发与断货率', 'POS-18'),
  ('HYP-CALIBER-DIFF', '口径差异告警阈值', '|发货 − 结算| ÷ 结算 ≥ 1.5% 且连续 3 个月同向', '{"ratio": 0.015, "streak": 3}', '激励健康度 / 口径差异对账',
   '连续 3 个月同向且超过 1.5% 的口径差异多半是可管理的动作（如月末冲量），值得复盘。', '复盘抽样：告警对象中查实存在人为动作的比例', 'POS-18')
ON CONFLICT (code) DO NOTHING;
