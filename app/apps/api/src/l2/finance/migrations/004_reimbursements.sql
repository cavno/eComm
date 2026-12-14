-- FBA 赔偿报告（SP-API GET_FBA_REIMBURSEMENTS_DATA）：一行一笔赔偿 × MSKU；现金赔偿进结算（FBA库存赔偿），库存赔偿只补库存件数
CREATE TABLE l2_finance.reimbursements (
  id bigserial PRIMARY KEY, batch_id bigint NOT NULL REFERENCES platform_ingest.batches(id), fp text NOT NULL, period text NOT NULL,
  scope text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, superseded_by bigint,
  shop text NOT NULL, approval_at timestamp NOT NULL, approval_date date NOT NULL, reimbursement_id text NOT NULL, case_id text NOT NULL DEFAULT '',
  order_id text NOT NULL DEFAULT '', reason text NOT NULL DEFAULT '', msku text NOT NULL DEFAULT '', fnsku text NOT NULL DEFAULT '', asin text NOT NULL DEFAULT '',
  condition text NOT NULL DEFAULT '', currency text NOT NULL DEFAULT '', amount_per_unit numeric(14,2) NOT NULL DEFAULT 0, amount_total numeric(14,2) NOT NULL DEFAULT 0,
  qty_cash int NOT NULL DEFAULT 0, qty_inventory int NOT NULL DEFAULT 0, qty_total int NOT NULL DEFAULT 0,
  original_id text NOT NULL DEFAULT '', original_type text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX reimbursements_active_fp ON l2_finance.reimbursements (fp) WHERE active;
CREATE INDEX reimbursements_period_idx ON l2_finance.reimbursements (period, shop) WHERE active;
CREATE INDEX reimbursements_order_idx ON l2_finance.reimbursements (order_id) WHERE active AND order_id <> '';
CREATE INDEX reimbursements_batch_idx ON l2_finance.reimbursements (batch_id);
