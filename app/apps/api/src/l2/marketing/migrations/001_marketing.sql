-- 阶段 2：D13 站外营销与品牌（PRD v2.0 §8.2）。
-- 营销活动（计划、预算、排期、负责人；提交 → 审批 → 结案复盘）；归因（Amazon Attribution 标签、专属优惠码、落地链接 → 归因订单与销售额）；
-- 邮件发送与会员 / 私域（只存汇总与匿名统计，不存个人信息）；指标登记到指标中心，按人进入 EDM / 社区岗位考核。
CREATE SCHEMA IF NOT EXISTS l2_marketing;

-- 营销活动：draft 草稿 · submitted 待审批 · approved 已批准 · rejected 已驳回 · closed 已结案（复盘）；进行中由日期派生
CREATE TABLE l2_marketing.campaigns (
  id            bigserial PRIMARY KEY,
  code          text NOT NULL UNIQUE,
  name          text NOT NULL,
  channel       text NOT NULL CHECK (channel IN ('edm', 'community', 'influencer', 'deal', 'social')),
  parent_asins  text[] NOT NULL DEFAULT '{}',
  owner_id      uuid NOT NULL REFERENCES platform_org.employees(id),
  budget        numeric(14,2) NOT NULL DEFAULT 0,
  start_date    date NOT NULL,
  end_date      date NOT NULL,
  -- 归因标识：Amazon Attribution 标签 / 专属优惠码 / 落地链接参数
  tags          text[] NOT NULL DEFAULT '{}',
  promo_codes   text[] NOT NULL DEFAULT '{}',
  target_sales  numeric(14,2),
  plan_note     text,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected', 'closed')),
  actual_cost   numeric(14,2),
  review_note   text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  submitted_at  timestamptz,
  decided_by    uuid,
  decided_name  text,
  decided_at    timestamptz,
  decision_note text,
  closed_at     timestamptz,
  CHECK (end_date >= start_date)
);

-- 归因明细（日）：Amazon Attribution 报表 / 优惠码使用汇总（订单报表按促销码汇总），金额为人民币
CREATE TABLE l2_marketing.attribution (
  id            bigserial PRIMARY KEY,
  batch_id      bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp            text NOT NULL,
  period        text NOT NULL,
  scope         text NOT NULL DEFAULT '',
  active        boolean NOT NULL DEFAULT true,
  superseded_by bigint,
  day           date NOT NULL,
  method        text NOT NULL CHECK (method IN ('tag', 'code', 'link')),
  ident         text NOT NULL,
  publisher     text NOT NULL DEFAULT '',
  parent_asin   text NOT NULL DEFAULT '',
  clicks        numeric(14,2) NOT NULL DEFAULT 0,
  dpv           numeric(14,2) NOT NULL DEFAULT 0,
  atc           numeric(14,2) NOT NULL DEFAULT 0,
  orders        numeric(14,2) NOT NULL DEFAULT 0,
  units         numeric(14,2) NOT NULL DEFAULT 0,
  sales         numeric(16,4) NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX attribution_active_fp ON l2_marketing.attribution (fp) WHERE active;
CREATE INDEX attribution_ident_idx ON l2_marketing.attribution (upper(ident), day) WHERE active;
CREATE INDEX attribution_batch_idx ON l2_marketing.attribution (batch_id);

-- 邮件发送（每次发送一行，唯一打开 / 点击）
CREATE TABLE l2_marketing.edm_sends (
  id            bigserial PRIMARY KEY,
  batch_id      bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp            text NOT NULL,
  period        text NOT NULL,
  scope         text NOT NULL DEFAULT '',
  active        boolean NOT NULL DEFAULT true,
  superseded_by bigint,
  send_date     date NOT NULL,
  subject       text NOT NULL,
  campaign_code text NOT NULL DEFAULT '',
  owner_emp_no  text NOT NULL,
  sent          numeric(14,0) NOT NULL DEFAULT 0,
  delivered     numeric(14,0) NOT NULL DEFAULT 0,
  opens         numeric(14,0) NOT NULL DEFAULT 0,
  clicks        numeric(14,0) NOT NULL DEFAULT 0,
  unsubs        numeric(14,0) NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX edm_sends_active_fp ON l2_marketing.edm_sends (fp) WHERE active;
CREATE INDEX edm_sends_period_idx ON l2_marketing.edm_sends (period) WHERE active;
CREATE INDEX edm_sends_batch_idx ON l2_marketing.edm_sends (batch_id);

-- 会员与私域（月 × 平台）：只存汇总
CREATE TABLE l2_marketing.member_monthly (
  id            bigserial PRIMARY KEY,
  batch_id      bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp            text NOT NULL,
  period        text NOT NULL,
  scope         text NOT NULL DEFAULT '',
  active        boolean NOT NULL DEFAULT true,
  superseded_by bigint,
  month         text NOT NULL,
  platform      text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('edm', 'community')),
  owner_emp_no  text NOT NULL,
  members_end   numeric(14,0) NOT NULL DEFAULT 0,
  joined        numeric(14,0) NOT NULL DEFAULT 0,
  left_count    numeric(14,0) NOT NULL DEFAULT 0,
  active_count  numeric(14,0) NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX member_monthly_active_fp ON l2_marketing.member_monthly (fp) WHERE active;
CREATE INDEX member_monthly_batch_idx ON l2_marketing.member_monthly (batch_id);

-- 营销推广角色（EDM / 社区岗位的权限包）
INSERT INTO platform_identity.roles(code, name, description, is_system) VALUES
  ('marketer', '营销推广', 'EDM 邮件营销、社区运营：营销活动、归因与会员数据', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l2.marketing.view', '查看站外营销活动与指标', 'l2.marketing'),
  ('l2.marketing.manage', '创建与执行营销活动（本人负责的）', 'l2.marketing'),
  ('l2.marketing.approve', '审批营销活动（预算与排期，按数据范围）', 'l2.marketing')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('employee', 'l2.marketing.view'),
  ('marketer', 'l2.marketing.manage'),
  ('ops_manager', 'l2.marketing.approve')
ON CONFLICT DO NOTHING;

-- 指标中心：模块计算的指标（kind = module，由 l2.marketing 计算）
ALTER TABLE platform_metrics.metric_defs DROP CONSTRAINT IF EXISTS metric_defs_kind_check;
ALTER TABLE platform_metrics.metric_defs ADD CONSTRAINT metric_defs_kind_check
  CHECK (kind IN ('sum', 'ratio', 'payback', 'invest', 'spread', 'rolling', 'achievement', 'module'));
INSERT INTO platform_metrics.metric_defs(code, name, category, kind, unit, direction, formula, params, guards, grains, owner_position, sort, description) VALUES
  ('EDM_OPEN', '邮件打开率', '站外营销', 'module', 'ratio', 'up', 'Σ 唯一打开 ÷ Σ 送达（先聚合后相除）', '{"module": "l2.marketing"}', '{EDM_UNSUB}', '{person,campaign}', 'POS-06', 200, '按发送负责人汇总'),
  ('EDM_CLICK', '邮件点击率', '站外营销', 'module', 'ratio', 'up', 'Σ 唯一点击 ÷ Σ 送达', '{"module": "l2.marketing"}', '{EDM_UNSUB}', '{person,campaign}', 'POS-06', 210, NULL),
  ('EDM_UNSUB', '退订率', '站外营销', 'module', 'ratio', 'down', 'Σ 退订 ÷ Σ 送达', '{"module": "l2.marketing"}', '{}', '{person,campaign}', 'POS-06', 220, '打开率 / 点击率的护栏：高频轰炸会推高退订'),
  ('EDM_ATTR_SALES', 'EDM 归因销售额', '站外营销', 'module', 'amount', 'up', 'Σ 负责人 EDM 活动的标签 / 优惠码归因销售额', '{"module": "l2.marketing", "channel": "edm"}', '{MKT_CPA}', '{person,campaign}', 'POS-06', 230, '归因窗口按 Amazon Attribution 14 天口径'),
  ('CMTY_NET_MEMBERS', '会员净增长', '站外营销', 'module', 'amount', 'up', 'Σ 新增会员 − Σ 流失会员', '{"module": "l2.marketing"}', '{CMTY_ACTIVE}', '{person,platform}', 'POS-07', 240, '只存汇总与匿名统计'),
  ('CMTY_ACTIVE', '会员活跃率', '站外营销', 'module', 'ratio', 'up', 'Σ 活跃会员 ÷ Σ 期末会员', '{"module": "l2.marketing"}', '{}', '{person,platform}', 'POS-07', 250, '净增长的护栏：拉僵尸号会稀释活跃率'),
  ('CMTY_ATTR_SALES', '活动归因销售额', '站外营销', 'module', 'amount', 'up', 'Σ 负责人社区 / 红人 / Deal / 社媒活动的归因销售额', '{"module": "l2.marketing", "channel": "community,influencer,deal,social"}', '{MKT_CPA}', '{person,campaign}', 'POS-07', 260, NULL),
  ('MKT_CPA', '获客成本', '站外营销', 'module', 'amount', 'down', '活动实际成本 ÷ 归因订单', '{"module": "l2.marketing"}', '{}', '{person,campaign}', 'POS-07', 270, '归因销售额的护栏：花钱买量'),
  ('MKT_ROAS', '营销 ROAS', '站外营销', 'module', 'multiple', 'up', '归因销售额 ÷ 活动实际成本', '{"module": "l2.marketing"}', '{}', '{campaign}', 'POS-07', 280, NULL)
ON CONFLICT (code) DO NOTHING;
