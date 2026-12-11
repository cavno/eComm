-- MVP 补齐：目标分解（v1.0 §8 经营计划 P0、§10.4 T2R）。
-- 公司 → 事业部 → 负责人 → 父 ASIN × 月：人员落点由业绩归属规则按日计算（交接按日拆分），不另存；
-- 自上而下调整事业部目标时生成新的目标版本（source = 'breakdown'）；负责人确认目标或提出异议（可申诉调整）。
ALTER TABLE l3_planning.targets ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE l3_planning.confirmations (
  id          bigserial PRIMARY KEY,
  version     text NOT NULL,
  employee_id uuid NOT NULL,
  emp_no      text NOT NULL,
  emp_name    text NOT NULL,
  -- confirmed 已确认 · disputed 有异议待答复 · answered 已答复待重新确认
  status      text NOT NULL CHECK (status IN ('confirmed', 'disputed', 'answered')),
  note        text,
  reply       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  replied_by  uuid,
  replied_at  timestamptz,
  UNIQUE (version, employee_id)
);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l3.planning.view', '查看目标分解（按数据范围）、确认本人目标', 'l3.planning'),
  ('l3.planning.manage', '分解事业部目标、发布分解版本、答复目标异议', 'l3.planning')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('employee', 'l3.planning.view'),
  ('planner', 'l3.planning.manage'), ('config_approver', 'l3.planning.manage'), ('ops_manager', 'l3.planning.manage')
ON CONFLICT DO NOTHING;
