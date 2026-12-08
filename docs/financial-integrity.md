# Financial Integrity

## Current data model and legacy behavior

The existing PostgreSQL schema and TypeScript financial services use integer kobo (`BIGINT`) and ledger transactions/entries. Legacy allocation execution is priority ordered, uses basis-point percentages with floor rounding, and keeps unallocated remainder. These behaviors must be preserved during migration, but they are not yet implemented end-to-end in Go.

## Go allocation foundation

`backend/internal/allocations` calculates allocations using `int64` kobo and basis points, validates rule ranges and bounds, applies deterministic priority/order, and reports skipped rules and remaining funds. Percentage allocations are calculated against gross verified incoming funds; percentage amounts are floored to whole kobo. If a rule cannot be funded, the helper reports it skipped and continues to later rules according to priority. This behavior is a preview/domain calculation only; the Go HTTP API does not execute salary splits.

## Required invariants before money movement

- A payment is credited only after provider verification.
- Money stays in the user-specific internal ledger; a platform-wide provider balance is not evidence of segregated custody.
- KYC-incomplete verified salary remains held and cannot be disbursed.
- Each operation commits balanced, immutable ledger entries in the same PostgreSQL transaction as its state change.
- Corrections use explicit reversal entries, never silent ledger edits/deletes.
- Duplicate webhooks, requests, and worker retries are idempotent.
- An uncertain transfer retains its original provider reference and cannot be retried until definitively resolved.
- No negative user balance and no cross-user funding.

## Known blockers

- The existing Paystack transfer adapter uses provider `balance`; current official docs could not be retrieved for independent verification. Segregated user funds, prefunding, settlement, and reconciliation are unproven. Keep real disbursement disabled.
- Go has no ledger/posting, webhook, payout, reversal, or reconciliation API yet.
- PostgreSQL integration tests for concurrency, crash recovery, uncertain transfers, duplicate events, and reversals remain outstanding.

No financial operation should be described as production-ready until those blockers are resolved.
