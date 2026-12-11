-- 阶段 2 · 平台扩展 X3 任务与工单（PRD v2.0 §8.3）：需求单 → 领取 / 指派 → 交付（版本化交付物）→ 验收 / 返工 → 关闭。
-- 类型、时限与交付岗位由配置 ticket_sla 治理；准时交付率、返工率、平均周期按交付人按月统计，供交付型岗位 KPI 取数。
CREATE SCHEMA IF NOT EXISTS platform_ticket;

CREATE TABLE platform_ticket.tickets (
  id              bigserial PRIMARY KEY,
  type            text NOT NULL,
  subtype         text,
  title           text NOT NULL,
  detail          text,
  parent_asin     text,
  priority        text NOT NULL DEFAULT 'P2' CHECK (priority IN ('P1', 'P2', 'P3')),
  requester_id    uuid,
  requester_name  text NOT NULL,
  requester_user  uuid,
  assignee_id     uuid,
  assignee_name   text,
  -- open 待领取 · assigned 已指派 · in_progress 处理中 · delivered 已交付待验收 · closed 已验收关闭 · cancelled 已取消
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'assigned', 'in_progress', 'delivered', 'closed', 'cancelled')),
  expected_date   date,
  sla_days        int NOT NULL,
  std_hours       numeric(8,2),
  due_date        date NOT NULL,
  rework_count    int NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  assigned_at     timestamptz,
  delivered_at    timestamptz,
  closed_at       timestamptz,
  on_time         boolean,
  config_version  bigint,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tickets_assignee_idx ON platform_ticket.tickets(assignee_id, status);
CREATE INDEX tickets_closed_idx ON platform_ticket.tickets(closed_at) WHERE closed_at IS NOT NULL;

CREATE TABLE platform_ticket.deliverables (
  id            bigserial PRIMARY KEY,
  ticket_id     bigint NOT NULL REFERENCES platform_ticket.tickets(id) ON DELETE CASCADE,
  version       int NOT NULL,
  file_name     text,
  mime          text,
  content       bytea,
  link          text,
  note          text,
  delivered_by  text NOT NULL,
  delivered_at  timestamptz NOT NULL DEFAULT now(),
  -- accepted 验收通过 · rework 退回返工；NULL 待验收
  verdict       text CHECK (verdict IN ('accepted', 'rework')),
  verdict_note  text,
  verdict_by    text,
  verdict_at    timestamptz,
  UNIQUE (ticket_id, version)
);

CREATE TABLE platform_ticket.events (
  id         bigserial PRIMARY KEY,
  ticket_id  bigint NOT NULL REFERENCES platform_ticket.tickets(id) ON DELETE CASCADE,
  action     text NOT NULL,
  status_from text,
  status_to  text,
  note       text,
  actor_name text NOT NULL,
  at         timestamptz NOT NULL DEFAULT now()
);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('platform.ticket.use', '发起需求单、领取与交付本人可承接的需求单、验收本人发起的需求单', 'platform.ticket'),
  ('platform.ticket.view_all', '查看全部需求单与交付统计', 'platform.ticket'),
  ('platform.ticket.dispatch', '指派 / 改派需求单', 'platform.ticket')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('employee', 'platform.ticket.use'),
  ('ops_manager', 'platform.ticket.view_all'), ('ops_manager', 'platform.ticket.dispatch'),
  ('hr_admin', 'platform.ticket.view_all'), ('analyst', 'platform.ticket.view_all')
ON CONFLICT DO NOTHING;
