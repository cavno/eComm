-- M6：战略与组合（PRD v2.0 §4.2–4.4）。
-- 战略意图（strategy_intent）与资源额度（resource_quota）是配置对象，走配置治理的版本、审批与期间锁；
-- 本 schema 只保存组合角色的生效历史与月度组合评审。
CREATE SCHEMA IF NOT EXISTS l3_strategy;

-- 组合角色生效历史：某父 ASIN 在 YYYY-MM 的角色 = effective_from ≤ 该月的最新一条
CREATE TABLE l3_strategy.portfolio_roles (
  id             bigserial PRIMARY KEY,
  parent_asin    text NOT NULL,
  role           text NOT NULL CHECK (role IN ('探索', '发射', '增长', '现金牛', '防御', '收割', '退出')),
  effective_from text NOT NULL CHECK (effective_from ~ '^\d{4}-\d{2}$'),
  review_id      bigint,
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX portfolio_roles_asin_from ON l3_strategy.portfolio_roles (parent_asin, effective_from);

-- 月度组合评审：一次评审 = 一组角色变更；批准后执行联动（角色 → 额度草案 → 目标草案 → 激励适用范围）
CREATE TABLE l3_strategy.reviews (
  id           bigserial PRIMARY KEY,
  period       text NOT NULL,
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected')),
  level        text NOT NULL DEFAULT 'bu' CHECK (level IN ('bu', 'gm')),
  level_reason text,
  note         text,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  decided_by   uuid,
  decided_at   timestamptz,
  decision     text,
  linkage      jsonb
);

CREATE TABLE l3_strategy.review_items (
  id             bigserial PRIMARY KEY,
  review_id      bigint NOT NULL REFERENCES l3_strategy.reviews(id) ON DELETE CASCADE,
  parent_asin    text NOT NULL,
  parent_name    text NOT NULL,
  bu_unit        text,
  from_role      text,
  to_role        text NOT NULL,
  suggested_role text,
  effective_from text NOT NULL,
  reason         text NOT NULL,
  UNIQUE (review_id, parent_asin)
);

-- 评审批准后生成的目标草案（父 ASIN × 月），发布后成为计划模块中的一个目标版本
CREATE TABLE l3_strategy.target_drafts (
  id          bigserial PRIMARY KEY,
  review_id   bigint NOT NULL REFERENCES l3_strategy.reviews(id) ON DELETE CASCADE,
  period      text NOT NULL,
  parent_asin text NOT NULL,
  parent_name text NOT NULL,
  owner_name  text NOT NULL DEFAULT '',
  role        text NOT NULL,
  base_sales  numeric(16, 2) NOT NULL,
  base_gross  numeric(16, 2) NOT NULL,
  base_ad     numeric(16, 2) NOT NULL,
  sales       numeric(16, 2) NOT NULL,
  gross       numeric(16, 2) NOT NULL,
  ad_spend    numeric(16, 2) NOT NULL,
  inventory_quota numeric(16, 2),
  basis       text NOT NULL,
  published_scope text
);
CREATE INDEX target_drafts_review_idx ON l3_strategy.target_drafts (review_id);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l3.strategy.view', '查看战略意图、组合角色与资源额度', 'l3.strategy'),
  ('l3.strategy.propose', '发起组合评审（角色变更提案）', 'l3.strategy'),
  ('l3.strategy.approve', '批准事业部内的组合角色调整', 'l3.strategy'),
  ('l3.strategy.approve_gm', '批准跨事业部 / 追溯期间的组合角色调整（总经理级）', 'l3.strategy')
ON CONFLICT (code) DO NOTHING;
-- Q2：运营总监批准事业部内调整，跨事业部与追溯由总经理批准；总经理职能（config_approver）先由运营总监岗位担任
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('ops_manager', 'l3.strategy.view'), ('planner', 'l3.strategy.view'), ('finance', 'l3.strategy.view'), ('config_approver', 'l3.strategy.view'), ('hr_admin', 'l3.strategy.view'),
  ('ops_manager', 'l3.strategy.propose'), ('planner', 'l3.strategy.propose'),
  ('config_approver', 'l3.strategy.approve'), ('config_approver', 'l3.strategy.approve_gm')
ON CONFLICT DO NOTHING;
