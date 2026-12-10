-- 005_scope_prd_parity.up.sql
-- Adds wallet descriptions/accent colors, beneficiary payment narrations,
-- split rule lifecycle status (active/paused/draft), notification preferences,
-- and split admin first/last name + phone profile fields.

ALTER TABLE savings_wallets
  ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS accent_color TEXT NOT NULL DEFAULT 'green';

ALTER TABLE beneficiaries
  ADD COLUMN IF NOT EXISTS narration TEXT NOT NULL DEFAULT '';

ALTER TABLE allocation_rules
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'
  CHECK (status IN ('active', 'paused', 'draft'));

UPDATE allocation_rules
SET status = CASE WHEN is_active THEN 'active' ELSE 'paused' END;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS notification_preferences JSONB NOT NULL DEFAULT
    '{"monthlySplitSummaryEmail":true,"upcomingSalaryAlerts":true,"allocationFailureAlerts":true,"walletGoalReminders":true,"inAppActivityUpdates":true}'::jsonb;

ALTER TABLE admin_accounts
  ADD COLUMN IF NOT EXISTS first_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS last_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT '';

UPDATE admin_accounts
SET first_name = COALESCE(NULLIF(split_part(display_name, ' ', 1), ''), 'PaySplit'),
    last_name = COALESCE(NULLIF(trim(substring(display_name from length(split_part(display_name, ' ', 1)) + 2)), ''), 'Admin')
WHERE first_name = '' AND display_name <> '';

CREATE INDEX IF NOT EXISTS idx_payment_transactions_wallet
  ON payment_transactions(savings_wallet_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payment_transactions_beneficiary
  ON payment_transactions(beneficiary_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_allocations_rule
  ON allocations(allocation_rule_id, created_at DESC);
