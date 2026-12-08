# PaySplit Database Design

Schema migrations live in `migrations/001_initial_schema.sql`. All identifiers are PostgreSQL `UUID`s generated via `gen_random_uuid()`, and all monetary columns use `BIGINT` integer kobo with `CHECK` constraints enforcing non-negative values.

## Core Tables

1. **`users`**: Internal user profile mapped uniquely to `auth_provider_id` (`clerk` or `local`) and `email`.
2. **`salary_profiles`**: Employer name, `expected_salary_kobo`, `pay_day_of_month` (1–31), `auto_split_enabled`, and `next_expected_date`.
3. **`collection_accounts`**: Dedicated Paystack virtual NUBAN per user with `UNIQUE(provider, account_number)`.
4. **`kyc_records`**: Nigerian KYC state machine (`unverified`, `pending`, `verified`, `rejected`, `requires_review`), masked display values (`nin_masked`, `bvn_masked`), AES-256-GCM encrypted blobs (`nin_encrypted`, `bvn_encrypted`), SHA-256 lookup hashes, and `liveness_status`.
5. **`beneficiaries` & `transfer_recipients`**: User-owned payout destinations (`UNIQUE(user_id, account_number, bank_code)`) linked to cached Paystack `recipient_code`s.
6. **`savings_wallets`**: User savings vault configuration (`target_kobo`, `status`). Balance is derived strictly from the `savings` financial account in the ledger.
7. **`allocation_rules`**: Priority-ordered fixed (`fixed_amount_kobo > 0`) or percentage (`percentage_bps` 1–10000) rules targeting either a beneficiary or the savings wallet. Enforced via `CHECK` constraints so a rule cannot reference both or have mixed types.
8. **`salary_cycles`**: Tracks each incoming salary credit (`UNIQUE(user_id, provider_reference)`) and lifecycle (`received`, `processing`, `completed`, `partially_completed`, `failed`).
9. **`allocations`**: Materialized per-cycle split instructions (`UNIQUE(salary_cycle_id, allocation_rule_id)`).
10. **`financial_accounts`, `ledger_transactions`, `ledger_entries`**: Immutable double-entry accounting ledger (`ON DELETE RESTRICT` prevents deleting historical financial rows).
11. **`payment_transactions`**: Individual payment legs with `UNIQUE(idempotency_key)` and `UNIQUE(provider_reference)`.
12. **`webhook_events`**: Deduplicated provider callbacks (`UNIQUE(provider, provider_event_id)`).
13. **`notifications`, `audit_logs`, `processing_jobs`**: Persisted notifications with email delivery tracking, security audit events, and restart-safe outbox jobs.
