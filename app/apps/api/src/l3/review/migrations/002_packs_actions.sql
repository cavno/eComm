-- 阶段 2 第一项：月度复盘包与行动项闭环（v1.0 §7.5；v2.0 §4.6）。
-- 复盘包：每月一个有效包；草稿可重新生成，发布后冻结快照（之后数据重算不改变已发布的复盘结论）。
CREATE TABLE l3_review.packs (
  id           bigserial PRIMARY KEY,
  period       text NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  snapshot     jsonb NOT NULL,
  summary      text,
  generated_by uuid,
  generated_at timestamptz NOT NULL DEFAULT now(),
  published_by uuid,
  published_at timestamptz
);
CREATE UNIQUE INDEX packs_one_per_period ON l3_review.packs (period);

-- 行动项：复盘产生 → 指派责任人与截止日 → 跟踪 → 下次复盘验收
CREATE TABLE l3_review.actions (
  id           bigserial PRIMARY KEY,
  pack_id      bigint REFERENCES l3_review.packs(id),
  period       text NOT NULL,
  title        text NOT NULL,
  detail       text,
  source_kind  text NOT NULL DEFAULT 'manual' CHECK (source_kind IN ('variance', 'anomaly', 'hypothesis', 'deviation', 'incentive', 'manual')),
  source_ref   text,
  owner_id     uuid NOT NULL,
  owner_emp_no text NOT NULL,
  owner_name   text NOT NULL,
  due_date     date NOT NULL,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'verified', 'dropped')),
  result       text,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  done_at      timestamptz,
  verified_by  uuid,
  verified_at  timestamptz,
  verify_note  text
);
CREATE INDEX actions_owner_idx ON l3_review.actions (owner_id, status);
CREATE INDEX actions_pack_idx ON l3_review.actions (pack_id);

CREATE TABLE l3_review.action_updates (
  id          bigserial PRIMARY KEY,
  action_id   bigint NOT NULL REFERENCES l3_review.actions(id) ON DELETE CASCADE,
  status_from text,
  status_to   text,
  note        text NOT NULL,
  actor_id    uuid,
  actor_name  text,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX action_updates_action_idx ON l3_review.action_updates (action_id);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l3.review.manage', '生成与发布月度复盘包、验收行动项', 'l3.review'),
  ('l3.review.assign', '创建并指派行动项', 'l3.review'),
  ('l3.review.action', '查看并更新本人的行动项', 'l3.review')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('finance', 'l3.review.manage'), ('config_approver', 'l3.review.manage'),
  ('finance', 'l3.review.assign'), ('config_approver', 'l3.review.assign'), ('ops_manager', 'l3.review.assign'), ('planner', 'l3.review.assign'),
  ('employee', 'l3.review.action')
ON CONFLICT DO NOTHING;
