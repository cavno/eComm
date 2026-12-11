-- 阶段 2：归属明细记录所用口径（结算 / 发货）。提成方案选用发货口径时，归属明细随提成按发货口径落库。
ALTER TABLE l3_attribution.runs ADD COLUMN IF NOT EXISTS caliber text NOT NULL DEFAULT 'settlement';
