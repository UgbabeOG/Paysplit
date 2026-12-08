-- PaySplit PostgreSQL Schema (001_initial_schema.up.sql)
-- All financial amounts are stored in integer kobo (BIGINT). 1 NGN = 100 kobo.
-- Uses built-in PostgreSQL 13+ gen_random_uuid() for UUID generation.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_provider TEXT NOT NULL DEFAULT 'local',
  auth_provider_id TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS salary_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  employer_name TEXT NOT NULL DEFAULT '',
  expected_salary_kobo BIGINT NOT NULL DEFAULT 0 CHECK (expected_salary_kobo >= 0),
  pay_day_of_month INTEGER NOT NULL DEFAULT 25 CHECK (pay_day_of_month BETWEEN 1 AND 31),
  auto_split_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  next_expected_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS collection_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'paystack',
  provider_customer_code TEXT NOT NULL DEFAULT '',
  provider_account_id TEXT NOT NULL DEFAULT '',
  account_number TEXT NOT NULL,
  account_name TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  bank_slug TEXT NOT NULL DEFAULT 'test-bank',
  currency TEXT NOT NULL DEFAULT 'NGN',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'pending')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, account_number)
);

CREATE TABLE IF NOT EXISTS kyc_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'unverified' CHECK (status IN ('unverified', 'pending', 'verified', 'rejected', 'requires_review')),
  nin_masked TEXT NOT NULL DEFAULT '',
  nin_encrypted TEXT NOT NULL DEFAULT '',
  nin_hash TEXT NOT NULL DEFAULT '',
  bvn_masked TEXT NOT NULL DEFAULT '',
  bvn_encrypted TEXT NOT NULL DEFAULT '',
  bvn_hash TEXT NOT NULL DEFAULT '',
  dob TEXT NOT NULL DEFAULT '',
  liveness_status TEXT NOT NULL DEFAULT 'not_started' CHECK (liveness_status IN ('not_started', 'submitted', 'passed', 'failed')),
  liveness_confidence NUMERIC(5,2),
  provider TEXT NOT NULL DEFAULT 'dojah',
  provider_reference TEXT NOT NULL DEFAULT '',
  rejection_reason TEXT NOT NULL DEFAULT '',
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS transfer_recipients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'paystack',
  recipient_code TEXT NOT NULL,
  account_name TEXT NOT NULL,
  account_number TEXT NOT NULL,
  bank_code TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'NGN',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, provider, account_number, bank_code)
);

CREATE TABLE IF NOT EXISTS beneficiaries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  transfer_recipient_id UUID REFERENCES transfer_recipients(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  relationship TEXT NOT NULL DEFAULT '',
  bank_code TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  account_number TEXT NOT NULL,
  account_name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, account_number, bank_code)
);

CREATE TABLE IF NOT EXISTS savings_wallets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Primary Savings Vault',
  target_kobo BIGINT NOT NULL DEFAULT 0 CHECK (target_kobo >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS allocation_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  destination_type TEXT NOT NULL CHECK (destination_type IN ('beneficiary', 'savings')),
  beneficiary_id UUID REFERENCES beneficiaries(id) ON DELETE CASCADE,
  savings_wallet_id UUID REFERENCES savings_wallets(id) ON DELETE CASCADE,
  rule_type TEXT NOT NULL CHECK (rule_type IN ('fixed', 'percentage')),
  fixed_amount_kobo BIGINT CHECK (fixed_amount_kobo IS NULL OR fixed_amount_kobo > 0),
  percentage_bps INTEGER CHECK (percentage_bps IS NULL OR (percentage_bps > 0 AND percentage_bps <= 10000)),
  priority INTEGER NOT NULL DEFAULT 1 CHECK (priority >= 1),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (destination_type = 'beneficiary' AND beneficiary_id IS NOT NULL AND savings_wallet_id IS NULL)
    OR
    (destination_type = 'savings' AND savings_wallet_id IS NOT NULL AND beneficiary_id IS NULL)
  ),
  CHECK (
    (rule_type = 'fixed' AND fixed_amount_kobo IS NOT NULL AND percentage_bps IS NULL)
    OR
    (rule_type = 'percentage' AND percentage_bps IS NOT NULL AND fixed_amount_kobo IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS salary_cycles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  collection_account_id UUID NOT NULL REFERENCES collection_accounts(id) ON DELETE RESTRICT,
  provider_reference TEXT NOT NULL,
  sender_name TEXT NOT NULL DEFAULT '',
  sender_bank TEXT NOT NULL DEFAULT '',
  gross_amount_kobo BIGINT NOT NULL CHECK (gross_amount_kobo > 0),
  allocated_amount_kobo BIGINT NOT NULL DEFAULT 0 CHECK (allocated_amount_kobo >= 0),
  remaining_amount_kobo BIGINT NOT NULL DEFAULT 0 CHECK (remaining_amount_kobo >= 0),
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processing', 'completed', 'partially_completed', 'failed')),
  failure_reason TEXT NOT NULL DEFAULT '',
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, provider_reference)
);

CREATE TABLE IF NOT EXISTS allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salary_cycle_id UUID NOT NULL REFERENCES salary_cycles(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  allocation_rule_id UUID REFERENCES allocation_rules(id) ON DELETE SET NULL,
  rule_name TEXT NOT NULL,
  destination_type TEXT NOT NULL CHECK (destination_type IN ('beneficiary', 'savings')),
  beneficiary_id UUID REFERENCES beneficiaries(id) ON DELETE SET NULL,
  savings_wallet_id UUID REFERENCES savings_wallets(id) ON DELETE SET NULL,
  rule_type TEXT NOT NULL CHECK (rule_type IN ('fixed', 'percentage')),
  percentage_bps INTEGER,
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  priority INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'reversed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (salary_cycle_id, allocation_rule_id)
);

CREATE TABLE IF NOT EXISTS financial_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  account_type TEXT NOT NULL CHECK (account_type IN ('collection', 'savings', 'allocation_clearing', 'external_disbursement', 'external_funding')),
  currency TEXT NOT NULL DEFAULT 'NGN',
  balance_kobo BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, account_type, currency)
);

CREATE TABLE IF NOT EXISTS ledger_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  salary_cycle_id UUID REFERENCES salary_cycles(id) ON DELETE RESTRICT,
  reference TEXT NOT NULL UNIQUE,
  tx_type TEXT NOT NULL CHECK (tx_type IN ('salary_inflow', 'allocation_reserve', 'savings_allocation', 'beneficiary_disbursement', 'reversal')),
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ledger_transaction_id UUID NOT NULL REFERENCES ledger_transactions(id) ON DELETE RESTRICT,
  financial_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  direction TEXT NOT NULL CHECK (direction IN ('debit', 'credit')),
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  salary_cycle_id UUID REFERENCES salary_cycles(id) ON DELETE RESTRICT,
  allocation_id UUID REFERENCES allocations(id) ON DELETE RESTRICT,
  beneficiary_id UUID REFERENCES beneficiaries(id) ON DELETE SET NULL,
  savings_wallet_id UUID REFERENCES savings_wallets(id) ON DELETE SET NULL,
  tx_type TEXT NOT NULL CHECK (tx_type IN ('salary_credit', 'beneficiary_transfer', 'savings_transfer', 'reversal')),
  destination_label TEXT NOT NULL,
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  currency TEXT NOT NULL DEFAULT 'NGN',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'successful', 'failed', 'reversed')),
  idempotency_key TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL DEFAULT 'paystack',
  provider_reference TEXT UNIQUE,
  provider_transfer_code TEXT NOT NULL DEFAULT '',
  failure_reason TEXT NOT NULL DEFAULT '',
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  ledger_transaction_id UUID REFERENCES ledger_transactions(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  signature_valid BOOLEAN NOT NULL DEFAULT FALSE,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processed', 'ignored', 'failed')),
  error_message TEXT NOT NULL DEFAULT '',
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, provider_event_id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  read_at TIMESTAMPTZ,
  email_status TEXT NOT NULL DEFAULT 'not_requested' CHECK (email_status IN ('not_requested', 'pending', 'sent', 'failed', 'skipped_no_key')),
  email_provider_id TEXT NOT NULL DEFAULT '',
  email_error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS processing_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_beneficiaries_user ON beneficiaries(user_id);
CREATE INDEX IF NOT EXISTS idx_allocation_rules_user_priority ON allocation_rules(user_id, is_active, priority);
CREATE INDEX IF NOT EXISTS idx_salary_cycles_user_received ON salary_cycles(user_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_allocations_cycle ON allocations(salary_cycle_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_tx ON ledger_entries(ledger_transaction_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_account ON ledger_entries(financial_account_id);
CREATE INDEX IF NOT EXISTS idx_payment_tx_user_created ON payment_transactions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created ON audit_logs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_processing_jobs_pending ON processing_jobs(status, next_run_at);
