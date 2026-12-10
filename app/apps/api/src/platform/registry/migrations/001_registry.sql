-- P10 应用框架：应用注册表。应用 = 元数据 + 页面 + 规则 + 指标 + 权限 + 菜单 的打包单元。
-- 表内容由各模块代码中的清单（manifest）在启动时同步，不手工维护。
CREATE SCHEMA IF NOT EXISTS platform_registry;

CREATE TABLE platform_registry.domains (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  layer       text NOT NULL CHECK (layer IN ('L1', 'L2', 'L3', 'L4')),
  description text NOT NULL DEFAULT '',
  prd_ref     text,
  sort        int  NOT NULL DEFAULT 0
);

CREATE TABLE platform_registry.apps (
  code        text PRIMARY KEY,
  domain_code text NOT NULL REFERENCES platform_registry.domains(code),
  name        text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('native', 'tool', 'planned')),
  route       text NOT NULL,
  tool_path   text,
  permission  text NOT NULL,
  phase       text NOT NULL,
  status      text NOT NULL CHECK (status IN ('available', 'mounted', 'planned')),
  description text NOT NULL DEFAULT '',
  sort        int  NOT NULL DEFAULT 0,
  synced_at   timestamptz NOT NULL DEFAULT now()
);
