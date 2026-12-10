-- M5 绩效考核（v1.0 §7.3；PRD v2.0 §6.1–6.2；配置基线 V1.1 第 2 节）
-- 考核方案在配置治理中管理（类型 appraisal_scheme）；这里是按期间的考核单、考核项与申诉。
-- 流程：生成（自动取数并冻结快照）→ 自评 → 上级评分 → 校准 → 发布 → 员工确认 / 申诉 → 归档（等级生效，供提成引用）。

CREATE TABLE l3_performance.appraisals (
  id               bigserial PRIMARY KEY,
  period           text NOT NULL,
  employee_id      uuid NOT NULL,
  emp_no           text NOT NULL,
  emp_name         text NOT NULL,
  position_code    text NOT NULL,
  position_name    text NOT NULL,
  unit_code        text NOT NULL,
  scheme_code      text NOT NULL,
  version_id       bigint NOT NULL,
  version_no       int NOT NULL,
  status           text NOT NULL DEFAULT 'scoring' CHECK (status IN ('scoring', 'released', 'appealed', 'confirmed', 'archived')),
  self_comment     text,
  self_at          timestamptz,
  review_comment   text,
  reviewed_by      uuid,
  reviewed_at      timestamptz,
  total_score      numeric(8, 2),
  grade            text,
  calibrated_grade text,
  calibration_note text,
  calibrated_by    uuid,
  final_grade      text,
  confirm_note     text,
  confirmed_at     timestamptz,
  released_at      timestamptz,
  archived_at      timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (period, employee_id)
);
CREATE INDEX appraisals_period_idx ON l3_performance.appraisals (period);

CREATE TABLE l3_performance.appraisal_items (
  id           bigserial PRIMARY KEY,
  appraisal_id bigint NOT NULL REFERENCES l3_performance.appraisals(id) ON DELETE CASCADE,
  seq          int NOT NULL,
  code         text NOT NULL,
  name         text NOT NULL,
  source       text NOT NULL CHECK (source IN ('metric', 'input', 'manual', 'qualitative')),
  rule         text NOT NULL,
  weight       numeric(6, 2) NOT NULL,
  spec         jsonb NOT NULL DEFAULT '{}',
  actual       numeric(18, 6),
  ref_value    numeric(18, 6),
  actual_note  text,
  auto         boolean NOT NULL DEFAULT false,
  self_score   numeric(8, 2),
  score        numeric(8, 2),
  guard_failed boolean NOT NULL DEFAULT false,
  detail       text,
  entered_by   uuid,
  UNIQUE (appraisal_id, code)
);

CREATE TABLE l3_performance.appeals (
  id           bigserial PRIMARY KEY,
  appraisal_id bigint NOT NULL REFERENCES l3_performance.appraisals(id) ON DELETE CASCADE,
  reason       text NOT NULL,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'rejected')),
  old_grade    text,
  new_grade    text,
  resolution   text,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  resolved_by  uuid,
  resolved_at  timestamptz
);
CREATE UNIQUE INDEX appeals_one_open ON l3_performance.appeals (appraisal_id) WHERE status = 'open';

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l3.performance.view', '查看本人考核', 'l3.performance'),
  ('l3.performance.view_all', '查看全部考核', 'l3.performance'),
  ('l3.performance.score', '上级评分（所辖范围）', 'l3.performance'),
  ('l3.performance.manage', '组织考核：生成、校准、发布、处理申诉、归档', 'l3.performance')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('employee', 'l3.performance.view'),
  ('ops_manager', 'l3.performance.score'),
  ('hr_admin', 'l3.performance.view_all'),
  ('hr_admin', 'l3.performance.score'),
  ('hr_admin', 'l3.performance.manage'),
  ('config_approver', 'l3.performance.view_all')
ON CONFLICT DO NOTHING;
