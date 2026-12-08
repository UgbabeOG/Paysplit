-- 003_prd_completion.up.sql
-- Adds expanded KYC states & BVN/NIN choice, wallet/beneficiary categories,
-- beneficiary verification flags, skip_reason on allocations, fee/refund tx types,
-- token revocation & password reset fields, and admin audit actor metadata.

-- 1. Expanded KYC statuses + BVN/NIN choice + provider error code tracking
ALTER TABLE kyc_records DROP CONSTRAINT IF EXISTS kyc_records_status_check;
ALTER TABLE kyc_records
  ADD CONSTRAINT kyc_records_status_check
  CHECK (status IN (
    'unverified',
    'in_progress',
    'pending',
    'requires_review',
    'verified',
    'rejected',
    'reverification_required'
  ));

ALTER TABLE kyc_records
  ADD COLUMN IF NOT EXISTS ng_id_type TEXT NOT NULL DEFAULT 'both' CHECK (ng_id_type IN ('bvn', 'nin', 'both')),
  ADD COLUMN IF NOT EXISTS provider_code TEXT NOT NULL DEFAULT '';

-- 2. Wallet categories
ALTER TABLE savings_wallets
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'Savings'
  CHECK (category IN ('Savings', 'Emergency', 'Rent', 'Bills', 'Education', 'Travel', 'Investment', 'Other'));

-- 3. Beneficiary categories & verification status
ALTER TABLE beneficiaries
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'Other'
  CHECK (category IN ('Family', 'Personal', 'Rent', 'Utilities', 'Education', 'Bills', 'Other')),
  ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE beneficiaries SET is_verified = TRUE WHERE account_name <> '' AND is_verified = FALSE;

-- 4. Skip reason persistence on skipped allocations
ALTER TABLE allocations
  ADD COLUMN IF NOT EXISTS skip_reason TEXT NOT NULL DEFAULT '';

-- 5. Fee & refund transaction/ledger types
ALTER TABLE ledger_transactions DROP CONSTRAINT IF EXISTS ledger_transactions_tx_type_check;
ALTER TABLE ledger_transactions
  ADD CONSTRAINT ledger_transactions_tx_type_check
  CHECK (tx_type IN (
    'salary_inflow',
    'allocation_reserve',
    'savings_allocation',
    'wallet_withdrawal',
    'beneficiary_disbursement',
    'reversal',
    'fee',
    'refund'
  ));

ALTER TABLE payment_transactions DROP CONSTRAINT IF EXISTS payment_transactions_tx_type_check;
ALTER TABLE payment_transactions
  ADD CONSTRAINT payment_transactions_tx_type_check
  CHECK (tx_type IN (
    'salary_credit',
    'beneficiary_transfer',
    'savings_transfer',
    'wallet_withdrawal',
    'reversal',
    'fee',
    'refund'
  ));

-- 6. Token revocation & password reset on users & admin_accounts
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS password_reset_token_hash TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS password_reset_expires_at TIMESTAMPTZ;

ALTER TABLE admin_accounts
  ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS password_reset_token_hash TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS password_reset_expires_at TIMESTAMPTZ;

-- 7. Audit log actor attribution
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS actor_type TEXT NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user', 'admin', 'system')),
  ADD COLUMN IF NOT EXISTS actor_email TEXT NOT NULL DEFAULT '';
