-- 阶段 2：广告策略包、诊断与优化记录（PRD v2.0 D4）。诊断结果按需计算不落库；只记录“采纳 / 不采纳”的优化动作，
-- 用于常规优化节奏（距上次已执行的优化不足 cadence_days 只观察）与事后评估。
CREATE TABLE l2_ads.optimizations (
  id          bigserial PRIMARY KEY,
  subject_key text NOT NULL,
  campaign    text NOT NULL,
  msku        text NOT NULL,
  parent_asin text,
  as_of       date NOT NULL,
  pack        text NOT NULL,
  verdict     text NOT NULL,
  action      text NOT NULL,
  multiplier  numeric(8,4),
  cpc_before  numeric(12,4),
  cpc_after   numeric(12,4),
  diagnosis   jsonb NOT NULL,
  -- executed 已执行 · dismissed 不执行（需说明）
  status      text NOT NULL CHECK (status IN ('executed', 'dismissed')),
  note        text,
  decided_by  text NOT NULL,
  decided_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX optimizations_subject_idx ON l2_ads.optimizations(subject_key, as_of);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l2.ads.optimize', '记录广告优化动作（采纳 / 不采纳诊断建议）', 'l2.ads')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('advertiser', 'l2.ads.optimize'), ('ops_manager', 'l2.ads.optimize'), ('operator', 'l2.ads.optimize')
ON CONFLICT DO NOTHING;

-- 策略包中的经验参数登记为假设（PRD §6.6）
INSERT INTO platform_rules.hypotheses(code, name, param_label, current_value, source, statement, test_method, owner_position) VALUES
  ('HYP-ADS-BOOKS', '老品三本账配比', '防御 / 效率 / 探索：增长 15/60/25、现金牛 15/75/10、防御 30/60/10、收割 10/85/5；偏离 > 7pp 告警',
   '{"增长": [0.15, 0.6, 0.25], "现金牛": [0.15, 0.75, 0.1], "防御": [0.3, 0.6, 0.1], "收割": [0.1, 0.85, 0.05], "deviation": 0.07}', '老品资产管理台 A2',
   '按角色预设配比分配防御 / 效率 / 探索三本账，比不分账的投放有更高的贡献利润。', '对照组：同角色父 ASIN 中按配比执行与未执行组比较 60 天贡献利润', 'POS-08'),
  ('HYP-ADS-ANCHOR', '目标 ACOS 锚点', '区间 [m·b, m]，b = 0.5；锚点 收割 2% / 现金牛 40% / 防御 85% / 增长 100%',
   '{"elasticity": 0.5, "anchors": {"收割": 0.02, "现金牛": 0.4, "防御": 0.85, "增长": 1}}', '老品资产管理台 A3、PRD v1.0 D4',
   '按角色把目标 ACOS 放在区间的不同位置，能在各角色的经营意图下取得更高的贡献利润。', '回测：按锚点目标 ACOS 与实际 ACOS 的偏离和当月贡献利润的关系', 'POS-08'),
  ('HYP-ADS-DAMP', '批量阻尼调价', '置信权重 clamp(点击 ÷ 40, 0.35, 1)；调幅 clamp(·, 0.45, 1.35)；单次护栏 ±30%',
   '{"confidence_clicks": 40, "multiplier": [0.45, 1.35], "step": 0.3}', '玩具万级关键词批处理引擎、广告投放逻辑实验台 M7',
   '低点击对象按置信权重缩小调幅、单次不超过 ±30%，比一步到位调价的花费波动更小且 ACOS 收敛更快。', '对照组：命中调价建议的对象留出一部分不执行，比较其后 30 天 ACOS 方差', 'POS-08')
ON CONFLICT (code) DO NOTHING;
