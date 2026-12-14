-- 非报告类接口（如 Customer Feedback API）按 ASIN × 站点拆成子任务，参数放 params
ALTER TABLE platform_connector.jobs ADD COLUMN params jsonb;
