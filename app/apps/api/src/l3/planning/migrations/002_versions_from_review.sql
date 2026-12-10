-- M6：目标版本可由组合评审的目标草案发布（不经导入中心），并记录每行引用的组合角色（PRD v2.0 §4.5）。
ALTER TABLE l3_planning.targets ALTER COLUMN batch_id DROP NOT NULL;
ALTER TABLE l3_planning.targets ADD COLUMN role text NOT NULL DEFAULT '';
ALTER TABLE l3_planning.targets ADD COLUMN source text NOT NULL DEFAULT 'import';
ALTER TABLE l3_planning.targets ADD COLUMN inventory_quota numeric(16, 2);
