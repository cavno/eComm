-- L3 performance（M4 先承接考核结果：每人每月绩效等级；考核方案、评分、校准、申诉在 M5）
CREATE SCHEMA IF NOT EXISTS l3_performance;

CREATE TABLE l3_performance.grades (
  id            bigserial PRIMARY KEY,
  batch_id      bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp            text NOT NULL,
  period        text NOT NULL,
  scope         text NOT NULL DEFAULT '',
  active        boolean NOT NULL DEFAULT true,
  superseded_by bigint,
  emp_no        text NOT NULL,
  emp_name      text NOT NULL DEFAULT '',
  grade         text NOT NULL
);
CREATE UNIQUE INDEX grades_active_fp ON l3_performance.grades (fp) WHERE active;
CREATE INDEX grades_period_idx ON l3_performance.grades (period) WHERE active;
