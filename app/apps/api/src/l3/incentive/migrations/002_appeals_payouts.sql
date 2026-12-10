-- M5：提成申诉（确认前由员工发起，财务处理，改判金额进入发放调整）与发放批次（审批、发放、导出）。
-- v1.0 §7.4 核算流程：核算 → 员工确认 / 申诉 → 审核 → 总经理审批 → 发放 → 归档；§17.1.6 确认与申诉、递延发放。

CREATE TABLE l3_incentive.appeals (
  id          bigserial PRIMARY KEY,
  run_id      bigint NOT NULL REFERENCES l3_incentive.runs(id),
  period      text NOT NULL,
  employee_id uuid NOT NULL,
  emp_no      text NOT NULL,
  emp_name    text NOT NULL,
  scheme_code text NOT NULL,
  reason      text NOT NULL,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'rejected')),
  adjustment  numeric(16, 2) NOT NULL DEFAULT 0,
  resolution  text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_by uuid,
  resolved_at timestamptz
);
CREATE INDEX appeals_period_idx ON l3_incentive.appeals (period);

-- 发放批次：每个期间一个有效批次；行 = 当期发放 + 到期的递延释放 + 申诉调整
CREATE TABLE l3_incentive.payouts (
  id          bigserial PRIMARY KEY,
  period      text NOT NULL,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'paid', 'cancelled')),
  totals      jsonb NOT NULL DEFAULT '{}',
  note        text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  approved_by uuid,
  approved_at timestamptz,
  paid_by     uuid,
  paid_at     timestamptz
);
CREATE UNIQUE INDEX payouts_one_active ON l3_incentive.payouts (period) WHERE status <> 'cancelled';

CREATE TABLE l3_incentive.payout_lines (
  id            bigserial PRIMARY KEY,
  payout_id     bigint NOT NULL REFERENCES l3_incentive.payouts(id) ON DELETE CASCADE,
  employee_id   uuid NOT NULL,
  emp_no        text NOT NULL,
  emp_name      text NOT NULL,
  position_name text NOT NULL,
  scheme_code   text NOT NULL,
  scheme_label  text NOT NULL,
  source_period text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('current', 'deferred_release', 'adjustment')),
  result_id     bigint REFERENCES l3_incentive.results(id),
  appeal_id     bigint REFERENCES l3_incentive.appeals(id),
  amount        numeric(16, 2) NOT NULL
);
CREATE INDEX payout_lines_payout_idx ON l3_incentive.payout_lines (payout_id);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l3.incentive.payout', '编制与发放提成批次', 'l3.incentive'),
  ('l3.incentive.payout_approve', '审批提成发放批次', 'l3.incentive')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('finance', 'l3.incentive.payout'),
  ('config_approver', 'l3.incentive.payout_approve')
ON CONFLICT DO NOTHING;
