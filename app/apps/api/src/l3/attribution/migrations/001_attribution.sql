-- L3 attribution：业绩归属规则集（v1.0 §17.2）。M3 承载参数本身；M4 纳入配置治理（版本、生效期、审批、期间锁）。
CREATE SCHEMA IF NOT EXISTS l3_attribution;

CREATE TABLE l3_attribution.rule_sets (
  code       text PRIMARY KEY,
  name       text NOT NULL,
  params     jsonb NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  source     text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX rule_sets_one_default ON l3_attribution.rule_sets (is_default) WHERE is_default;
