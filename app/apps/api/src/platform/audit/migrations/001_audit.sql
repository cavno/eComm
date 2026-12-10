-- P12 审计与版本：登录与敏感操作审计（字段级变更日志在后续里程碑扩展）
CREATE SCHEMA IF NOT EXISTS platform_audit;

CREATE TABLE platform_audit.audit_log (
  id          bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid,
  actor_name  text,
  action      text NOT NULL,
  object_type text,
  object_id   text,
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip          text
);
CREATE INDEX audit_log_occurred_at_idx ON platform_audit.audit_log (occurred_at DESC);
CREATE INDEX audit_log_action_idx ON platform_audit.audit_log (action);
