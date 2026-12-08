-- 002_wallets_countries_admin.up.sql
-- Adds multi-wallet support, max-one-rule-per-destination constraints,
-- email verification & country/international KYC fields, and admin accounts.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS country TEXT NOT NULL DEFAULT 'NG',
  ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS email_verification_code_hash TEXT NOT NULL DEFAULT '';

ALTER TABLE kyc_records
  ADD COLUMN IF NOT EXISTS kyc_region TEXT NOT NULL DEFAULT 'NG' CHECK (kyc_region IN ('NG', 'INTL')),
  ADD COLUMN IF NOT EXISTS document_type TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS document_masked TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS document_encrypted TEXT NOT NULL DEFAULT '';

-- Allow multiple internal wallets per user
ALTER TABLE savings_wallets DROP CONSTRAINT IF EXISTS savings_wallets_user_id_key;

-- Track per-wallet balance via ledger or wallet projection reconciled against ledger savings total
ALTER TABLE savings_wallets
  ADD COLUMN IF NOT EXISTS balance_kobo BIGINT NOT NULL DEFAULT 0 CHECK (balance_kobo >= 0);

-- Enforce max 1 split rule per destination (beneficiary or wallet)
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_rule_per_beneficiary
  ON allocation_rules(user_id, beneficiary_id)
  WHERE beneficiary_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_rule_per_wallet
  ON allocation_rules(user_id, savings_wallet_id)
  WHERE savings_wallet_id IS NOT NULL;

-- Support skipped_insufficient_funds status on allocations
ALTER TABLE allocations DROP CONSTRAINT IF EXISTS allocations_status_check;
ALTER TABLE allocations
  ADD CONSTRAINT allocations_status_check
  CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'reversed', 'skipped_insufficient_funds'));

-- Allow wallet_withdrawal ledger transaction type and payment transaction type
ALTER TABLE ledger_transactions DROP CONSTRAINT IF EXISTS ledger_transactions_tx_type_check;
ALTER TABLE ledger_transactions
  ADD CONSTRAINT ledger_transactions_tx_type_check
  CHECK (tx_type IN ('salary_inflow', 'allocation_reserve', 'savings_allocation', 'wallet_withdrawal', 'beneficiary_disbursement', 'reversal'));

ALTER TABLE payment_transactions DROP CONSTRAINT IF EXISTS payment_transactions_tx_type_check;
ALTER TABLE payment_transactions
  ADD CONSTRAINT payment_transactions_tx_type_check
  CHECK (tx_type IN ('salary_credit', 'beneficiary_transfer', 'savings_transfer', 'wallet_withdrawal', 'reversal'));

-- Separate admin accounts table (admin authentication isolated from user accounts)
CREATE TABLE IF NOT EXISTS admin_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT 'PaySplit Admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

UPDATE savings_wallets sw
SET balance_kobo = fa.balance_kobo
FROM financial_accounts fa
WHERE fa.user_id = sw.user_id
  AND fa.account_type = 'savings'
  AND fa.currency = 'NGN'
  AND sw.balance_kobo = 0
  AND fa.balance_kobo > 0;

