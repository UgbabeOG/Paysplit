# Financial Integrity

This document describes the **implemented** Go production behavior. Testing status is stated separately from implementation status.

## Implemented pipeline

1. **Incoming salary credit.** A Monnify `SUCCESSFUL_TRANSACTION` webhook (signature-verified per [security.md](./security.md)) triggers an independent API re-verification (`GET /api/v1/transactions/{reference}`): paid status, NGN currency, positive amount, destination account matches the user's active reserved account, reserved-account channel. Only then is anything recorded.
2. **Recording.** `RecordIncomingSalaryPayment` runs in one PostgreSQL transaction: balanced ledger credit to the user's `collection` account, `payment_transactions` row with idempotency key `salary:{reference}`, and a `salary_cycles` row unique on `(user_id, provider_reference)`. Duplicate webhooks/references can never double-credit.
3. **KYC hold.** If the user's KYC status is not `verified`, the cycle remains `received` and funds stay held. Processing endpoints return `403 KYC_NOT_VERIFIED`; no disbursement path can be triggered by frontend input.
4. **Allocation calculation** (`backend/internal/allocations`, integer `int64` kobo):
   - Fixed-amount rules apply in priority order (1–10, `created_at`/`id` tie-break).
   - Percentage rules are basis points (10000 bps = 100%) computed against the **original gross** amount, floored to whole kobo, and capped by remaining funds.
   - A fixed rule that cannot be fully funded is skipped intact (`skipped_insufficient_funds`) — no partial fulfillment — and later rules still evaluate.
   - Unallocated remainder stays in the collection account. Worked example (unit-tested): gross ₦600,000 with fixed ₦100k/₦50k/₦200k and a 10% rule allocates ₦410,000 and leaves ₦190,000.
5. **Execution.** Row-locked (`FOR UPDATE`) cycle processing: wallet destinations post internal balanced ledger entries; beneficiary destinations reserve funds in `allocation_clearing` and initiate a Monnify disbursement with a deterministic idempotency `reference` and the persisted recipient (`bankCode:accountNumber`). Name enquiry is re-run immediately before disbursement. Unique constraints on `(salary_cycle_id, allocation_rule_id)` allocations and payment-transaction idempotency keys make manual **Run Now** and worker retries safe against double execution.
6. **Ledger.** Every movement posts balanced entries (`SUM(debit) == SUM(credit)` per transaction) in the same transaction as its state change. `ReconcileUserBalances` proves `collection + savings + allocation_clearing + external_disbursement == external_funding` per user.
7. **Failures, uncertainty, reversals.**
   - A transfer attempt that times out (or returns an uncertain provider error) keeps its original reference and moves to an uncertain state; the worker reconciles via disbursement verification before any retry — funds are never re-sent blindly.
   - `PENDING_AUTHORIZATION` and other non-terminal provider statuses stay pending; they are never treated as success or failure.
   - A definitively failed beneficiary transfer posts a compensating `reversal` ledger transaction returning funds to the collection account (`ReverseFailedTransferToCollection`). Historical entries are immutable — corrections are new entries, never edits.
8. **Wallet withdrawals** preview then atomically move funds wallet → collection with balanced entries and the same KYC gating.

## Tested vs. implemented

| Area | Implemented | Tested |
|---|---|---|
| Allocation engine (fixed/%, priority, skipping, gross base) | Yes | Go unit tests (`TestCalculateMixedRulesAndRemainder`); TS engine tests |
| Ledger balance + reconciliation identity | Yes | TS PGLite financial-integrity suite (recomputes balances); Go ledger tests |
| Duplicate webhook / duplicate salary credit rejection | Yes | TS suite (duplicate delivery, retry claim) |
| Invalid webhook signature rejection | Yes | TS suite; Go `server_test` fail-closed cases |
| KYC hold (recorded but not disbursed) | Yes | TS suite (all non-verified states blocked on process) |
| Failed transfer + reversal path | Yes | TS suite (simulated provider failure/reversal flows) |
| Uncertain timeout → reconcile-before-retry | Yes | TS suite (pending-on-first-attempt reconciles via verify); Go worker logic unit-covered where DB-free |
| PostgreSQL-backed Go integration (ownership, KYC storage, provisioning, local auth) | Yes | Go integration tests gated on `TEST_DATABASE_URL` (run against disposable PostgreSQL in CI-ready procedure; see completion criteria) |
| Monnify sandbox end-to-end (reserved account → simulator deposit → webhook → disbursement settlement) | Implemented against documented API shapes | **Not verified** — no owner-provisioned sandbox credentials exercised yet; BVN/NIN-on-reservation requirement unresolved; disbursement-verification endpoint unconfirmed |

## Invariants

- A payment is credited only after provider API verification — never from webhook payload or frontend input alone.
- Money stays in the user-specific internal ledger; a platform-wide provider balance is not evidence of segregated custody.
- No negative balances, no cross-user funding, no silent history edits.
- Email/notification outcomes never affect financial state.

## Known blockers before real payouts

- Resolve Monnify's reserved-account BVN/NIN requirement and confirm the disbursement-verification endpoint against current official documentation with sandbox credentials.
- Confirm provider funding/settlement semantics (prefunding, balance source) with the provider; do not infer segregated custody from the adapter.
- Complete a sandbox end-to-end run (simulator deposit → split → beneficiary disbursement → reconciliation) and record evidence in [completion-criteria.md](./completion-criteria.md) before enabling production payouts.
