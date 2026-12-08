# PaySplit System Architecture

## 1. High-Level Topology

```
[ React 19 SPA (Vite + Tailwind + TanStack Query) ]
                     │  HTTPS + Bearer JWT
                     ▼
[ Express REST API & Webhook Gateway (server.ts / src/server/app.ts) ]
   ├── Auth Middleware (Clerk @clerk/backend JWT | scrypt + HS256 fallback)
   ├── Domain Services
   │     ├── AllocationEngine (pure integer-kobo & bps math)
   │     ├── LedgerService (ACID double-entry transactions & reconciliation)
   │     └── SalarySplitService (idempotent cycle state machine & retries)
   ├── Provider Adapters
   │     ├── PaystackProvider (PaymentProvider interface: DVA, transfers, HMAC-SHA512)
   │     ├── DojahKycProvider (BVN, NIN+Selfie liveness, HMAC-SHA256)
   │     └── NotificationService (Persisted alerts + Resend transactional email)
   └── PostgreSQL Storage (pg Pool for Neon | embedded PGlite 16)
```

## 2. Double-Entry Ledger Flow

Every movement in NGN is stored in **integer kobo** (`BIGINT`). Five financial account types exist per user:

| Account Type | Normal Balance | Purpose |
| :--- | :--- | :--- |
| `collection` | Debit (+) | Available funds inside the user's dedicated collection account |
| `savings` | Debit (+) | User's internal PaySplit savings vault |
| `allocation_clearing` | Debit (+) | Funds reserved during active split/transfer execution |
| `external_disbursement` | Debit (+) | Settled payouts sent externally to beneficiaries |
| `external_funding` | Credit (+) | Total verified incoming salary deposits |

Invariant verified on every transaction and by `reconcileUserBalances()`:
```
collection + savings + allocation_clearing + external_disbursement === external_funding
SUM(ledger_entries.debit) === SUM(ledger_entries.credit)
```

## 3. Unified Automatic & Manual Split Pipeline

Both incoming Paystack `charge.success` webhooks and manual `POST /api/v1/salary-cycles/:id/process` calls route through `SalarySplitService.processSalaryCycle()`:
1. Verify `kyc_records.status === 'verified'` (rejects with `403 KYC_NOT_VERIFIED` otherwise).
2. Lock `salary_cycles` row (`FOR UPDATE`). If `status === 'completed'`, return idempotently.
3. If `status === 'received'`, run `calculateAllocations()` on active rules, verify `collection` balance, reserve total allocated kobo (`DEBIT allocation_clearing`, `CREDIT collection`), and insert `allocations` + `payment_transactions` with deterministic `idempotency_key = "alloc:" + allocation.id`.
4. Iterate unfinished `payment_transactions`:
   - Skip any row already marked `successful`.
   - Settle `savings_transfer` internally (`DEBIT savings`, `CREDIT allocation_clearing`).
   - For `beneficiary_transfer`: if a prior `provider_reference` is `pending`/`processing`, call `verifyTransfer()` first before initiating a new transfer; otherwise ensure `transfer_recipient` and call `initiateTransfer()`.
5. Derive cycle state (`completed`, `partially_completed`, `failed`, or `processing`), reconcile balances, and send non-blocking notifications.
