-- Add explicit uncertain transfer states and recoverable worker leases.

ALTER TABLE payment_transactions DROP CONSTRAINT IF EXISTS payment_transactions_status_check;
ALTER TABLE payment_transactions
  ADD CONSTRAINT payment_transactions_status_check
  CHECK (status IN (
    'pending',
    'processing',
    'unknown',
    'reconciliation_required',
    'successful',
    'failed',
    'reversed'
  ));

ALTER TABLE processing_jobs
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS locked_by TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts > 0);

CREATE INDEX IF NOT EXISTS idx_processing_jobs_ready
  ON processing_jobs(status, next_run_at, locked_at);
