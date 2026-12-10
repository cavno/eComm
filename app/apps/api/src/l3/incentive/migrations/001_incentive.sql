-- L3 incentive：提成与奖金核算（PRD v2.0 §3.4 L3 incentive、§10.2 M4；v1.0 §17.3 提成引擎）
-- 输入：07 扣减与事件、08 专项指标（经导入中心，带台账列）；方案参数来自配置治理（commission_scheme / incentive_settings）。
-- 输出：按期间的核算批次（含方案版本快照与结转状态）、结果行（与 10 号预期结果同结构）、计算轨迹。
CREATE SCHEMA IF NOT EXISTS l3_incentive;

CREATE TABLE l3_incentive.events (
  id            bigserial PRIMARY KEY,
  batch_id      bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp            text NOT NULL,
  period        text NOT NULL,
  scope         text NOT NULL DEFAULT '',
  active        boolean NOT NULL DEFAULT true,
  superseded_by bigint,
  event_type    text NOT NULL,
  event_key     text NOT NULL DEFAULT '',
  parent_asin   text NOT NULL DEFAULT '',
  parent_name   text NOT NULL DEFAULT '',
  emp_ref       text NOT NULL DEFAULT '',
  value         numeric(16, 4),
  note          text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX events_active_fp ON l3_incentive.events (fp) WHERE active;
CREATE INDEX events_period_idx ON l3_incentive.events (period) WHERE active;

CREATE TABLE l3_incentive.metric_inputs (
  id            bigserial PRIMARY KEY,
  batch_id      bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp            text NOT NULL,
  period        text NOT NULL,
  scope         text NOT NULL DEFAULT '',
  active        boolean NOT NULL DEFAULT true,
  superseded_by bigint,
  input_type    text NOT NULL,
  subject       text NOT NULL,
  metrics       jsonb NOT NULL DEFAULT '{}',
  raw           text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX metric_inputs_active_fp ON l3_incentive.metric_inputs (fp) WHERE active;
CREATE INDEX metric_inputs_period_idx ON l3_incentive.metric_inputs (period) WHERE active;

-- 核算批次：同一期间只有一个 current；确认后锁定期间（不可再重算），结转状态供下一期间读取
CREATE TABLE l3_incentive.runs (
  id           bigserial PRIMARY KEY,
  period       text NOT NULL,
  status       text NOT NULL DEFAULT 'computed' CHECK (status IN ('computed', 'confirmed', 'superseded')),
  versions     jsonb NOT NULL DEFAULT '[]',
  carry_in     jsonb NOT NULL DEFAULT '{}',
  carry_out    jsonb NOT NULL DEFAULT '{}',
  stats        jsonb NOT NULL DEFAULT '{}',
  warnings     jsonb NOT NULL DEFAULT '[]',
  computed_by  uuid,
  computed_at  timestamptz NOT NULL DEFAULT now(),
  confirmed_by uuid,
  confirmed_at timestamptz
);
CREATE UNIQUE INDEX runs_one_current ON l3_incentive.runs (period) WHERE status <> 'superseded';

CREATE TABLE l3_incentive.results (
  id            bigserial PRIMARY KEY,
  run_id        bigint NOT NULL REFERENCES l3_incentive.runs(id),
  period        text NOT NULL,
  seq           int NOT NULL,
  employee_id   uuid NOT NULL,
  emp_no        text NOT NULL,
  emp_name      text NOT NULL,
  position_name text NOT NULL,
  unit_code     text,
  scheme_code   text NOT NULL,
  scheme_label  text NOT NULL,
  version_no    int NOT NULL,
  base          numeric(16, 2) NOT NULL,
  gate          text NOT NULL DEFAULT '',
  calc          numeric(16, 2) NOT NULL,
  coefs         text NOT NULL DEFAULT '',
  deduct        numeric(16, 2) NOT NULL DEFAULT 0,
  cap           numeric(16, 2),
  pool_out      numeric(16, 2) NOT NULL DEFAULT 0,
  pool_in       numeric(16, 2) NOT NULL DEFAULT 0,
  final         numeric(16, 2) NOT NULL,
  current_pay   numeric(16, 2) NOT NULL,
  deferred      numeric(16, 2) NOT NULL,
  release_at    text NOT NULL DEFAULT '',
  note          text NOT NULL DEFAULT '',
  trace         jsonb NOT NULL DEFAULT '[]'
);
CREATE INDEX results_run_idx ON l3_incentive.results (run_id);
CREATE INDEX results_emp_idx ON l3_incentive.results (employee_id, period);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l3.incentive.view', '查看本人提成结果', 'l3.incentive'),
  ('l3.incentive.view_all', '查看全部提成结果', 'l3.incentive'),
  ('l3.incentive.run', '执行提成核算', 'l3.incentive'),
  ('l3.incentive.confirm', '确认提成核算结果（确认后锁定期间）', 'l3.incentive')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('employee', 'l3.incentive.view'),
  ('finance', 'l3.incentive.view_all'),
  ('finance', 'l3.incentive.run'),
  ('hr_admin', 'l3.incentive.view_all'),
  ('config_approver', 'l3.incentive.view_all'),
  ('config_approver', 'l3.incentive.confirm')
ON CONFLICT DO NOTHING;
