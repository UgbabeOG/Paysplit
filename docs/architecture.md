# PaySplit Architecture

## Current state (production)

- **Frontend:** React + TypeScript + Vite SPA on Vercel (`frontend` service in `vercel.json`); all non-API paths route to the SPA.
- **Production API:** Go REST API (`backend/cmd/api`) deployed as a Vercel service; `/api/*`, `/health`, and `/ready` rewrite to it. The Go API owns all production backend logic, including allocation, ledger, webhook, KYC, and admin handling.
- **Local preview / test harness:** `server.ts` + `src/server/` is a TypeScript (Express/PGlite) compatibility server used for zero-dependency local preview (`npm run dev`, port 3000) and for the `bun run test` contract/financial-integrity suite. It is **not** in the production request path. Vercel never routes traffic to it.
- **Database:** PostgreSQL (production: managed via `DATABASE_URL`, Neon-compatible pooled connection). Migrations `001`–`009` are embedded in the Go binary and applied at startup; version state is tracked in `paysplit_go_schema_migrations`.
- **Background processing:** PostgreSQL-backed `processing_jobs` with `FOR UPDATE SKIP LOCKED` claims, leases, and bounded retries. Production runs a dedicated worker daemon (`vercel.json` `daemons.worker`, Dockerfile entrypoint `paysplit-api worker`, `PAYSPLIT_DISABLE_INLINE_WORKER=true`); the API process can also run the worker inline when not disabled (local/dev).
- **Auth:** Clerk (RS256/JWKS) for production user sessions; local email/password and passcode admin auth are development-only paths. Admin is a separate JWT role (`role: "admin"`), never accepted on user routes.
- **Providers:** Monnify (reserved collection accounts, transaction verification, disbursements), Ninja (direct NIN verification; international document/liveness review), Resend (transactional email).

```mermaid
flowchart LR
    subgraph Client["Browser"]
        SPA["React + Vite SPA"]
    end
    subgraph Vercel["Vercel project"]
        FE["frontend service<br/>(static SPA)"]
        API["api service<br/>Go REST API"]
        WK["worker daemon<br/>paysplit-api worker"]
    end
    PG[("PostgreSQL<br/>migrations 001-009")]
    CLERK["Clerk<br/>RS256 JWKS"]
    MON["Monnify<br/>reserved accounts · disbursements"]
    NINJA["Ninja<br/>NIN verification"]
    RESEND["Resend<br/>email"]
    BANK["Depositor's bank<br/>(transfer to reserved NUBAN)"]

    SPA --> FE
    SPA -->|"HTTPS /api/v1 + Bearer JWT"| API
    FE -->|"rewrite /api/*"| API
    API -->|"verify JWT (JWKS)"| CLERK
    API -->|"parameterized SQL, ACID txns"| PG
    WK -->|"claim jobs (SKIP LOCKED)"| PG
    API -->|"provision / verify / disburse"| MON
    API -->|"NIN + name verify"| NINJA
    API -->|"send mail"| RESEND
    BANK -->|"salary transfer"| MON
    MON -->|"signed webhook<br/>POST /api/v1/webhooks/monnify"| API
    API -->|"GET /transactions/{ref} re-verify"| MON
    WK -->|"reconcile transfers"| MON
```

## Salary allocation pipeline

1. **Receive:** Monnify sends a `SUCCESSFUL_TRANSACTION` webhook. The Go handler reads the raw body (1 MiB cap), verifies the `monnify-signature` HMAC-SHA512 when present (required in live mode; sandbox notifications may omit it), and inserts into `webhook_events` with `ON CONFLICT (provider, provider_event_id) DO NOTHING` for deduplication.
2. **Verify:** The transaction is re-fetched from Monnify (`GET /api/v1/transactions/{reference}`) and checked for paid status, NGN currency, positive amount, and that the destination account matches the user's active reserved account. Nothing is credited from webhook payload data alone.
3. **Record:** A balanced double-entry ledger transaction credits the user's collection account and a `salary_cycles` row is created (unique on `(user_id, provider_reference)`). If KYC is not `verified`, the cycle stays `received` (held) and no disbursement occurs.
4. **Allocate:** When auto-split is enabled or the user/admin processes the cycle, the allocation engine (`backend/internal/allocations`) applies rules in priority order using `int64` kobo: fixed amounts first by priority, percentages against the **gross** amount in basis points (floored, never exceeding remaining funds), unfundable rules skipped intact. Wallet destinations post internal ledger entries; beneficiary destinations initiate Monnify disbursements with idempotency keys and provider references.
5. **Reconcile:** The worker polls uncertain transfers (`pending`/`processing`/`reconciliation_required`) and verifies them by reference before any retry. Failed beneficiary transfers post a compensating `reversal` ledger transaction back to the collection account — historical ledger entries are never edited.
6. **Notify:** Resend email and in-app notifications are recorded independently; email failures never change financial outcomes.

## Invariants

- Money is integer kobo end-to-end (PostgreSQL `BIGINT`, Go `int64`); no floating-point money math in the core engine.
- Every financial state change commits with its balanced ledger entries in one PostgreSQL transaction.
- Per-user accounting identity: `collection + savings + allocation_clearing + external_disbursement == external_funding` (`ledger.ReconcileUserBalances`).
- All user-scoped queries filter by the authenticated internal user ID; admin endpoints require the separate admin role.
