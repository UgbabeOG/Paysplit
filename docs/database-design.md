# PaySplit Database Design

> This documents the existing/legacy schema during migration. The Go service embeds these migrations but does not yet implement the product queries or financial workflows. Migration and upgrade behavior still require PostgreSQL integration testing.

Schema migrations live in `migrations/*.up.sql`. All identifiers are PostgreSQL `UUID`s generated via `gen_random_uuid()`, and monetary columns use `BIGINT` integer kobo with `CHECK` constraints enforcing non-negative values.

## Core Tables

1. **`users`**: Internal user profile mapped uniquely to `auth_provider_id` (`clerk` or `local`) and `email`, storing `country` (ISO-2), `email_verified`, `email_verification_code_hash`, `token_version` (session revocation), and password reset token fields.
2. **`admin_accounts`**: Isolated compliance operator credentials (`email`, `password_hash`, `display_name`, `token_version`, password reset token fields) for the legacy admin portal. Go admin authentication is not yet implemented.
3. **`salary_profiles`**: Informational employer name, `expected_salary_kobo`, `pay_day_of_month` (1–31), `auto_split_enabled`, and `next_expected_date`.
4. **`collection_accounts`**: Dedicated Paystack virtual NUBAN per user with `UNIQUE(provider, account_number)`.
5. **`kyc_records`**: Supports Nigeria (`kyc_region = 'NG'`, `ng_id_type` `'bvn' | 'nin' | 'both'`) and International (`kyc_region = 'INTL'`) KYC state machines across 7 states, `provider_code`, masked display values, encrypted blobs, and `liveness_status`. The legacy application was changed to keyed HMAC fingerprints; corresponding schema/data migration and Go support are not complete.
6. **`beneficiaries` & `transfer_recipients`**: User-owned payout destinations (`UNIQUE(user_id, account_number, bank_code)`) with `category`, `is_verified`, and cached Paystack `recipient_code`s.
7. **`savings_wallets`**: Multi-wallet internal vaults per user (`name`, `category`, optional `target_kobo >= 0`, `balance_kobo >= 0`, `status`), reconciled against the `savings` financial account in the ledger (`SUM(savings_wallets.balance_kobo) = ledgerBalances.savings`).
8. **`allocation_rules`**: Priority-ordered (1–10) fixed (`fixed_amount_kobo > 0`) or percentage (`percentage_bps` 1–10000) rules targeting either a beneficiary or an internal wallet. Enforced via `CHECK` constraints plus partial unique indexes (`uniq_allocation_rules_beneficiary` and `uniq_allocation_rules_wallet`) limiting each destination to at most one rule.
9. **`salary_cycles`**: Tracks each incoming salary credit (`UNIQUE(user_id, provider_reference)`) and lifecycle (`received`, `processing`, `completed`, `partially_completed`, `failed`).
10. **`allocations`**: Materialized per-cycle split instructions (`UNIQUE(salary_cycle_id, allocation_rule_id)`), including `skipped_insufficient_funds` outcomes and explicit `skip_reason`.
11. **`financial_accounts`, `ledger_transactions`, `ledger_entries`**: Immutable double-entry accounting ledger (`ON DELETE RESTRICT` prevents deleting historical financial rows).
12. **`payment_transactions`**: Individual payment legs (`salary_credit`, `beneficiary_transfer`, `savings_transfer`, `wallet_withdrawal`, `fee`, `refund`) with `UNIQUE(idempotency_key)` and `UNIQUE(provider_reference)`.
13. **`webhook_events`**: Deduplicated provider callbacks (`UNIQUE(provider, provider_event_id)`) supporting safe re-processing if a prior attempt recorded `status = 'failed'`.
14. **`notifications`, `audit_logs`, `processing_jobs`**: Persisted notifications with email delivery tracking, actor-attributed audit events (`actor_type`, `actor_email`, `ip_address`), and restart-safe background jobs.
