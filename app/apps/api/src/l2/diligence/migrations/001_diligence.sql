-- D1 市场尽调与立项（迁移自 市场尽调记分卡台 S1–S6）：尽调档案 → 提交立项评审（快照冻结）→ 评审结论（批准 / 驳回 / 推迟，可改判须写理由）
-- → 批准后一键生成新品发射项目（判决书参数流转到 l2_lifecycle.launches）。开发名额按事业部 × 季度占用资源额度 dev_slots。
CREATE SCHEMA IF NOT EXISTS l2_diligence;

CREATE TABLE l2_diligence.dossiers (
  id             bigserial PRIMARY KEY,
  code           text NOT NULL UNIQUE,
  name           text NOT NULL,
  category       text NOT NULL,
  marketplace    text NOT NULL DEFAULT 'US',
  currency       text NOT NULL DEFAULT 'USD',
  bu_unit        text NOT NULL,
  owner_id       uuid NOT NULL REFERENCES platform_org.employees(id),
  -- draft 草稿 · submitted 待评审 · approved 已立项 · rejected 已驳回 · deferred 已推迟 · launched 已发射 · abandoned 已放弃
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected', 'deferred', 'launched', 'abandoned')),
  inputs         jsonb NOT NULL,
  -- 提交时冻结：输入、当时的 ABA 取数、记分卡版本与评分结果
  snapshot       jsonb,
  total          int,
  verdict        text,
  submitted_by   text,
  submitted_at   timestamptz,
  decision       text CHECK (decision IN ('approve', 'reject', 'defer')),
  overridden     boolean NOT NULL DEFAULT false,
  decision_note  text,
  decided_by     text,
  decided_name   text,
  decided_at     timestamptz,
  -- 立项占用开发名额的季度（YYYY-Qn），批准时写入
  slot_quarter   text,
  launch_id      bigint,
  parent_asin    text,
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dossiers_status_idx ON l2_diligence.dossiers (status, bu_unit);

INSERT INTO platform_identity.permissions(code, name, module) VALUES
  ('l2.diligence.view', '查看市场尽调档案（本人 / 数据范围内的事业部）', 'l2.diligence'),
  ('l2.diligence.manage', '新建、修改、提交尽调档案，立项后生成发射项目', 'l2.diligence'),
  ('l2.diligence.decide', '立项评审（数据范围覆盖目标事业部，不能评审本人提交的档案）', 'l2.diligence')
ON CONFLICT (code) DO NOTHING;
INSERT INTO platform_identity.role_permissions(role_code, permission_code) VALUES
  ('developer', 'l2.diligence.view'), ('developer', 'l2.diligence.manage'),
  ('operator', 'l2.diligence.view'), ('operator', 'l2.diligence.manage'),
  ('analyst', 'l2.diligence.view'),
  ('ops_manager', 'l2.diligence.view'), ('ops_manager', 'l2.diligence.manage'), ('ops_manager', 'l2.diligence.decide'),
  ('config_approver', 'l2.diligence.view'), ('config_approver', 'l2.diligence.decide')
ON CONFLICT DO NOTHING;

-- 假设参数表：记分卡的关键经验参数
INSERT INTO platform_rules.hypotheses(code, name, param_label, current_value, source, statement, test_method, owner_position) VALUES
  ('HYP-DD-CAC', '尽调 CAC 红线', 'CAC ÷ 贡献毛利 > 70% 且无结构性 CVR 优势 → 硬否决；> 90% 一律否决', '{"red_line": 0.7, "death_line": 0.9}', '市场尽调记分卡 S3',
   '玩具类无复购，CAC 必须首单回收；尽调时 CAC 超过毛利 70% 的新品，G2 通过率显著低于其余新品。', '回测：已发射新品的尽调 CAC 比与 G2 结论（满配放量 / 退出）的关系', 'POS-05'),
  ('HYP-DD-WEIGHTS', '尽调五维权重与判决线', '经济 30 · 需求 25 · 结构 20 · 差异化 15 · 时机 10；≥75 进入、60–75 有条件进入', '{"weights": {"demand": 0.25, "struct": 0.2, "econ": 0.3, "diff": 0.15, "timing": 0.1}, "go": 75, "floor": 60}', '市场尽调记分卡 S6',
   '尽调总分高的立项，发射后 6 个月贡献利润更高；进入与有条件进入两档的 G3 毕业率有显著差异。', '回测：尽调总分 / 判决档与发射项目 G2、G3 结果的关系（档案页“尽调假设 vs 实际”累计样本）', 'POS-20')
ON CONFLICT (code) DO NOTHING;
