-- 阶段 2 · 合规与认证阻断（PRD v2.0 §8.4，D1 提级）：认证档案挂在 SKU 上（证书文件、有效期、检测机构）；
-- 必备认证由配置 cert_requirement 按品类 × 站点定义；到期前 60 / 30 / 7 天提醒；到期未续或缺失的 SKU 在发货 / 采购审批时阻断，
-- 总经理特批（豁免）留痕。阻断检查以 CertGate 服务对外提供，供计划 / 采购 / 发货模块调用。
CREATE SCHEMA IF NOT EXISTS l2_compliance;

CREATE TABLE l2_compliance.certificates (
  id             bigserial PRIMARY KEY,
  cert_type      text NOT NULL,
  cert_no        text NOT NULL,
  lab            text,
  marketplaces   text[] NOT NULL,
  issued_on      date,
  expires_on     date NOT NULL,
  file_name      text,
  mime           text,
  content        bytea,
  note           text,
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  revoked_at     timestamptz,
  revoked_reason text,
  CHECK (issued_on IS NULL OR issued_on <= expires_on)
);

CREATE TABLE l2_compliance.certificate_skus (
  cert_id bigint NOT NULL REFERENCES l2_compliance.certificates(id) ON DELETE CASCADE,
  sku     text NOT NULL,
  PRIMARY KEY (cert_id, sku)
);
CREATE INDEX certificate_skus_sku ON l2_compliance.certificate_skus(sku);

-- 特批（豁免）：到期 / 缺失时由总经理批准临时放行，限定动作与有效期
CREATE TABLE l2_compliance.waivers (
  id             bigserial PRIMARY KEY,
  sku            text NOT NULL,
  action         text NOT NULL CHECK (action IN ('purchase', 'shipment', 'all')),
  reason         text NOT NULL,
  valid_until    date NOT NULL,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by   uuid NOT NULL,
  requested_name text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_by     uuid,
  decided_name   text,
  decided_at     timestamptz,
  decision_note  text
);

-- 阻断检查留痕（谁在什么动作上被阻断 / 凭特批放行）
CREATE TABLE l2_compliance.gate_checks (
  id         bigserial PRIMARY KEY,
  action     text NOT NULL,
  ref        text,
  on_date    date NOT NULL,
  skus       text[] NOT NULL,
  blocked    text[] NOT NULL,
  waived     text[] NOT NULL,
  actor_name text NOT NULL,
  at         timestamptz NOT NULL DEFAULT now()
);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l2.compliance.view', '查看认证档案与 SKU 认证状态', 'l2.compliance'),
  ('l2.compliance.manage', '登记 / 作废认证、申请特批、执行放行检查', 'l2.compliance'),
  ('l2.compliance.waive', '批准认证特批（总经理级）', 'l2.compliance'),
  ('l2.compliance.all_skus', '认证续证待办覆盖全部 SKU（否则按本人负责范围）', 'l2.compliance')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('employee', 'l2.compliance.view'),
  ('developer', 'l2.compliance.manage'), ('purchaser', 'l2.compliance.manage'), ('operator', 'l2.compliance.manage'), ('planner', 'l2.compliance.manage'),
  ('config_approver', 'l2.compliance.waive'),
  ('developer', 'l2.compliance.all_skus'), ('purchaser', 'l2.compliance.all_skus'), ('planner', 'l2.compliance.all_skus')
ON CONFLICT DO NOTHING;
