-- L3 planning：经营计划版本与目标（PRD v2.0 §4.4）。M3 先承接“年度目标规划”导入；
-- scope 列即规划版本（年初版、调整版并存），隔离导入只作用于同一版本。
CREATE SCHEMA IF NOT EXISTS l3_planning;

CREATE TABLE l3_planning.targets (
  id            bigserial PRIMARY KEY,
  batch_id      bigint NOT NULL REFERENCES platform_ingest.batches(id),
  fp            text NOT NULL,
  period        text NOT NULL,
  scope         text NOT NULL,
  active        boolean NOT NULL DEFAULT true,
  superseded_by bigint,
  country       text NOT NULL DEFAULT '',
  parent_asin   text NOT NULL DEFAULT '',
  parent_name   text NOT NULL DEFAULT '',
  owner_name    text NOT NULL,
  units         numeric(16, 4) NOT NULL DEFAULT 0,
  sales         numeric(16, 4) NOT NULL DEFAULT 0,
  gross         numeric(16, 4) NOT NULL DEFAULT 0,
  ad_spend      numeric(16, 4) NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX targets_active_fp ON l3_planning.targets (fp) WHERE active;
CREATE INDEX targets_period_idx ON l3_planning.targets (scope, period) WHERE active;
