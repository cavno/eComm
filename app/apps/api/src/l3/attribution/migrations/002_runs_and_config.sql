-- M4：业绩归属规则纳入配置治理（platform_config，类型 attribution_rule）；业绩归属结果落库（可追溯到销售明细行与规则版本）
INSERT INTO platform_config.schemes(type, code, name, description)
SELECT 'attribution_rule', r.code, r.name, '由 M3 规则集迁移' FROM l3_attribution.rule_sets r
ON CONFLICT (type, code) DO NOTHING;

INSERT INTO platform_config.versions(scheme_id, version_no, status, params, effective_from, note)
SELECT s.id, 1, 'published', r.params, DATE '2026-01-01', coalesce('来源：' || r.source, '由 M3 规则集迁移')
  FROM l3_attribution.rule_sets r JOIN platform_config.schemes s ON s.type = 'attribution_rule' AND s.code = r.code
 WHERE NOT EXISTS (SELECT 1 FROM platform_config.versions v WHERE v.scheme_id = s.id);

DROP TABLE l3_attribution.rule_sets;

CREATE TABLE l3_attribution.runs (
  id          bigserial PRIMARY KEY,
  period      text NOT NULL,
  scheme_code text NOT NULL,
  version_id  bigint NOT NULL,
  version_no  int NOT NULL,
  status      text NOT NULL DEFAULT 'current' CHECK (status IN ('current', 'superseded')),
  stats       jsonb NOT NULL DEFAULT '{}',
  computed_by uuid,
  computed_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX runs_one_current ON l3_attribution.runs (period) WHERE status = 'current';

CREATE TABLE l3_attribution.lines (
  id           bigserial PRIMARY KEY,
  run_id       bigint NOT NULL REFERENCES l3_attribution.runs(id),
  period       text NOT NULL,
  sales_row_id bigint NOT NULL,
  parent_asin  text NOT NULL,
  parent_name  text NOT NULL,
  msku         text NOT NULL,
  date_range   text NOT NULL,
  stage        text NOT NULL,
  month_no     int NOT NULL,
  employee_id  uuid NOT NULL,
  role         text NOT NULL,
  share        numeric(14, 10) NOT NULL,
  row_gross    numeric(16, 4) NOT NULL,
  attr_gross   numeric(16, 2) NOT NULL
);
CREATE INDEX lines_run_idx ON l3_attribution.lines (run_id);
CREATE INDEX lines_emp_idx ON l3_attribution.lines (employee_id, period);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l3.attribution.run', '执行业绩归属计算', 'l3.attribution')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('finance', 'l3.attribution.run')
ON CONFLICT DO NOTHING;
