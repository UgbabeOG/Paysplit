-- 006_go_runtime_parity.up.sql
-- Ensures full schema parity between PostgreSQL migrations and the Go runtime API:
-- users.role, auth_tokens (email verification & password reset), admin_test_runs audit log,
-- and extended beneficiary categories ('Friends', 'Business').

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';

CREATE TABLE IF NOT EXISTS auth_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_type TEXT NOT NULL CHECK (token_type IN ('email_verification', 'password_reset')),
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auth_tokens_lookup
  ON auth_tokens(user_id, token_type, expires_at DESC);

CREATE TABLE IF NOT EXISTS admin_test_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  admin_email TEXT NOT NULL DEFAULT '',
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  provider_reference TEXT NOT NULL,
  auto_split_triggered BOOLEAN NOT NULL DEFAULT TRUE,
  resulting_cycle_status TEXT NOT NULL DEFAULT '',
  failure_reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_test_runs_created
  ON admin_test_runs(created_at DESC);

ALTER TABLE beneficiaries DROP CONSTRAINT IF EXISTS beneficiaries_category_check;
ALTER TABLE beneficiaries
  ADD CONSTRAINT beneficiaries_category_check
  CHECK (category IN ('Family', 'Personal', 'Rent', 'Utilities', 'Education', 'Bills', 'Friends', 'Business', 'Other'));
