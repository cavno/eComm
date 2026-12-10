-- K5 指标注册（PRD v2.0 §3.2 K5、§6.2 成对指标、§6.3 滚动口径；HANDOFF 计算规则：先聚合后相除）
CREATE SCHEMA IF NOT EXISTS platform_metrics;

CREATE TABLE platform_metrics.metric_defs (
  code           text PRIMARY KEY,
  name           text NOT NULL,
  category       text NOT NULL,
  -- 计算模板：sum 合计 · ratio 比率 · payback 回款 · invest 商品投入 · spread 回款率 · rolling 滚动窗口 · achievement 达成率
  kind           text NOT NULL CHECK (kind IN ('sum', 'ratio', 'payback', 'invest', 'spread', 'rolling', 'achievement')),
  unit           text NOT NULL CHECK (unit IN ('amount', 'ratio', 'multiple')),
  direction      text NOT NULL CHECK (direction IN ('up', 'down', 'band')),
  formula        text NOT NULL,
  params         jsonb NOT NULL DEFAULT '{}',
  -- 护栏指标（成对指标，§6.2）
  guards         text[] NOT NULL DEFAULT '{}',
  grains         text[] NOT NULL DEFAULT '{}',
  owner_position text,
  version        int NOT NULL DEFAULT 1,
  description    text,
  sort           int NOT NULL DEFAULT 0
);

INSERT INTO platform_metrics.metric_defs(code, name, category, kind, unit, direction, formula, params, guards, grains, owner_position, sort, description) VALUES
  ('SALES', '销售额', '规模', 'sum', 'amount', 'up', 'Σ 销售额', '{"column": "销售额"}', '{GROSS_MARGIN,REFUND_RATE}', '{parent,unit,person}', 'POS-18', 10, '结算口径销售额'),
  ('GROSS', '毛利', '利润', 'sum', 'amount', 'up', 'Σ 毛利', '{"column": "毛利"}', '{}', '{parent,unit,person}', 'POS-18', 20, '销售明细“毛利”列，已扣除平台费、FBA、仓储、广告、推广、采购、头程、测评等'),
  ('GROSS_MARGIN', '毛利率', '利润', 'ratio', 'ratio', 'up', '毛利 ÷ 销售额（先聚合后相除）', '{"numerator": "GROSS", "denominator": "SALES"}', '{}', '{parent,unit,person}', 'POS-18', 30, NULL),
  ('PAYBACK', '回款', '资金效率', 'payback', 'amount', 'up', '毛利 − 采购成本 − 头程成本 − 站外测评（成本列为负数，即加回）', '{"gross_column": "毛利", "add_back_columns": ["采购成本", "头程成本", "站外测评"]}', '{}', '{parent,unit,person}', 'POS-18', 40, '配置基线 2.1 现口径（Q6：按现口径开发、参数化）'),
  ('INVEST', '商品投入', '资金效率', 'invest', 'amount', 'down', '−(采购成本 + 头程成本)', '{"cost_columns": ["采购成本", "头程成本"]}', '{}', '{parent,unit,person}', 'POS-18', 50, NULL),
  ('ROI', 'ROI（当月）', '资金效率', 'ratio', 'multiple', 'up', '回款 ÷ 商品投入', '{"numerator": "PAYBACK", "denominator": "INVEST"}', '{SALES}', '{parent,unit,person}', 'POS-18', 60, '当月口径；旺季备货期天然偏低（审视 F6）'),
  ('PAYBACK_RATE', '回款率（当月）', '资金效率', 'spread', 'ratio', 'up', '(回款 − 商品投入) ÷ 销售额', '{"minuend": "PAYBACK", "subtrahend": "INVEST", "denominator": "SALES"}', '{}', '{parent,unit,person}', 'POS-18', 70, NULL),
  ('ROI_R3', 'ROI（滚动 3 个月）', '资金效率', 'rolling', 'multiple', 'up', 'Σ₃ 回款 ÷ Σ₃ 商品投入（含当月在内的 3 个自然月，先聚合后相除）', '{"base": "ROI", "window_months": 3}', '{SALES}', '{parent,unit,person}', 'POS-18', 80, 'Q1 确认：资金效率门槛默认口径'),
  ('PAYBACK_RATE_R3', '回款率（滚动 3 个月）', '资金效率', 'rolling', 'ratio', 'up', '(Σ₃ 回款 − Σ₃ 商品投入) ÷ Σ₃ 销售额', '{"base": "PAYBACK_RATE", "window_months": 3}', '{}', '{parent,unit,person}', 'POS-18', 90, 'Q1 确认：资金效率门槛默认口径'),
  ('SALES_ACH', '销售目标完成率', '达成', 'achievement', 'ratio', 'up', '考核销售额 ÷ 销售目标（按销售额考核份额、目标按日拆分到人）', '{"actual": "SALES", "target": "sales", "target_version": null}', '{GROSS_MARGIN,REFUND_RATE}', '{parent,unit,person}', 'POS-03', 100, '个人口径：主运营 100%、副运营 30%（仅考核）'),
  ('GROSS_ACH', '毛利达成率', '达成', 'achievement', 'ratio', 'up', '归属毛利 ÷ 归属目标毛利（运营角色）', '{"actual": "GROSS", "target": "gross", "target_version": null}', '{}', '{parent,unit,person}', 'POS-03', 110, '护栏（断货率、库龄 > 180 天占比）待 D6 / D8 数据接入后配置'),
  ('TACOS', 'TACOS', '广告', 'ratio', 'ratio', 'band', '广告费 ÷ 销售额（广告费取绝对值）', '{"column": "广告费", "denominator": "SALES"}', '{}', '{parent,unit}', 'POS-08', 120, NULL),
  ('REFUND_RATE', '退款率', '质量', 'ratio', 'ratio', 'down', '退款金额 ÷ 销售额（取绝对值）', '{"column": "退款金额", "denominator": "SALES"}', '{}', '{parent,unit}', 'POS-09', 130, NULL);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('platform.metrics.view', '查看指标（按数据范围）', 'platform.metrics'),
  ('platform.metrics.view_all', '查看全部指标（不受数据范围限制）', 'platform.metrics')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('employee', 'platform.metrics.view'),
  ('finance', 'platform.metrics.view_all'),
  ('analyst', 'platform.metrics.view_all'),
  ('planner', 'platform.metrics.view_all')
ON CONFLICT DO NOTHING;
