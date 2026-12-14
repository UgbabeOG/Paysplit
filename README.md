# PaySplit

PaySplit is a full-stack automated salary-splitting platform built with React, TypeScript, Vite, Tailwind CSS, a **Go REST API (`backend/`)**, and **PostgreSQL (`migrations/`)**, with a transition Express + PGlite server (`server.ts`, `src/server/`) retained for zero-dependency local/preview execution.

See **[Completion Criteria](./docs/completion-criteria.md)** for the full PRD, Go migration parity, financial integrity, security, and release readiness checklist.

## Target Architecture & Modular Structure

```text
React + TypeScript + Vite (Stateless SPA + Light/Dark CSS Theme)
          │ HTTPS / JSON + Bearer JWT
          ▼
Go REST API (/api/v1/*, backend/cmd/api)   [or Express local bridge: server.ts]
  ├── httpapi/       (Auth/Clerk/Admin isolation, rate limiting, CORS, strict JSON)
  ├── providers/     (Paystack DVA/resolve/transfers, Ninja-hosted NIN/liveness, Resend)
  ├── allocations/   (Zero-float int64 kobo priority engine & percentage-of-gross math)
  ├── ledger/        (Balanced double-entry postings & user balance reconciliation)
  ├── splits/        (ACID salary intake, KYC gates, Run Now, wallet withdrawals, reversals)
  ├── kyc/           (AES-256-GCM PII encryption, HMAC blind indexes, masking)
  ├── worker/        (FOR UPDATE SKIP LOCKED job claims, transfer reconciliation, reminders)
  └── pdf/           (Pure-Go downloadable PDF receipts & statements)
          │ Parameterized SQL + ACID Transactions + Row Locks
          ▼
PostgreSQL (migrations/001..006: BIGINT kobo amounts, immutable ledger_entries, processing_jobs)
```

### Why this structure was selected

1. **ACID atomicity over premature microservices:** Recording incoming salary inflows, reserving funds across clearing accounts, enforcing KYC/one-rule-per-destination constraints, updating wallet projections, and posting balanced double-entry ledger entries must commit or roll back together inside single PostgreSQL transactions.
2. **Clear domain & provider interfaces:** Payment rails, KYC routing (Ninja-hosted Nigerian NIN + liveness vs. International KYC), double-entry accounting, and background workers live behind clean Go packages (`backend/internal/*`) so high-volume workers or webhook processors can scale independently without rewriting business rules.
3. **Zero-precision-loss integer accounting:** Monetary math runs strictly in integer kobo (`BIGINT` in PostgreSQL, `int64` in Go; `1 NGN = 100 kobo`), preventing floating-point rounding drift.

## How scalability is handled

### 1. Stateless API layer & bounded database pooling
- **Stateless JWT + DB revocation:** Clerk RS256 JWKS tokens and local/admin HMAC-SHA256 JWTs validate statelessly and verify live `token_version` in PostgreSQL, requiring no sticky load-balancer sessions.
- **Bounded connection pools:** Production Go uses `pgxpool` (`MaxConns = 15`, `MinConns = 1`); Express uses `pg.Pool` (`max: 15`, `idleTimeoutMillis: 30_000`) to avoid database connection exhaustion under burst traffic.
- **Hot-path composite indexes:** Indexes cover dashboards, filtered transactions, wallet/beneficiary lookups, rule priorities, and worker polling (`idx_salary_cycles_user_received`, `idx_payment_tx_user_created`, `idx_payment_transactions_wallet`, `idx_payment_transactions_beneficiary`, `idx_allocation_rules_user_priority`, `idx_processing_jobs_ready`).

### 2. Concurrency safety, idempotency, and durable background processing
- **Multi-worker safe job queue (`processing_jobs`):** Uses PostgreSQL `SELECT ... FOR UPDATE SKIP LOCKED`, instance-scoped leases (`locked_at`, `locked_by`, 2-minute stale lease recovery), capped retries (`max_attempts = 5`), and exponential backoff. Multiple Go worker instances can poll concurrently without double-claiming jobs.
- **Database-enforced idempotency:** Unique constraints on `webhook_events(provider, provider_event_id)`, `salary_cycles(user_id, provider_reference)`, `allocations(salary_cycle_id, allocation_rule_id)`, `payment_transactions(idempotency_key)`, and `ledger_transactions(reference)` eliminate duplicate credits or payouts across webhook retries and manual **Run Now** clicks.
- **Row-level locking & balance reconciliation:** `SELECT ... FOR UPDATE` row locks prevent race conditions and negative balances while `ReconcileUserBalances` proves `collection + savings + allocation_clearing + external_disbursement == external_funding`.

### 3. Traffic protection & scaling path
- Per-IP rate limiting protects auth and webhook endpoints (`429 Too Many Requests`), CORS enforces explicit origin allowlists, and security headers (`X-Content-Type-Options`, `X-Frame-Options: DENY`, `Cache-Control: no-store`) wrap all API responses.
- For multi-node horizontal scale, externalize rate-limit counters to Redis, run `backend/internal/worker` in dedicated worker replicas, and configure `VITE_API_BASE_URL` on the React SPA to target the containerized Go API (`Dockerfile`, `PORT=8080`).

## Local Setup & Commands

```sh
cp .env.example .env
npm install
go mod download
```

### Run the local full-stack preview (Vite + Express/PGlite on port 3000)
```sh
npm run dev
```

### Run the Go REST API against PostgreSQL
```sh
APP_ENV=development \
DATABASE_URL='postgres://user:password@localhost:5432/paysplit?sslmode=disable' \
SESSION_SECRET='replace-with-32-plus-char-development-secret' \
KYC_ENCRYPTION_KEY='replace-with-32-plus-char-encryption-key' \
CORS_ORIGIN='http://127.0.0.1:3000' \
go run ./backend/cmd/api
```

### Build & Test Verification
```sh
go test ./...
go vet ./...
go build ./backend/cmd/api
npm test
npm run lint
npm run build
docker build -t paysplit-api .
```

## Deploy frontend and Go API on Vercel

The root `vercel.json` configures one Vercel project with a static Vite frontend, the Go API service, and a Go worker daemon. Requests to `/api/*` go to the Go service; all other paths go to the SPA. The worker daemon keeps the queue polling independently of API traffic. Vercel Services and Daemons are currently public beta products.

1. Connect the repository to the Vercel `paysplit` project and deploy from the `main` branch.
2. Add the Go backend's production environment variables in Vercel. Required values include `DATABASE_URL` (prefer Neon's pooled connection string), Clerk production keys and issuer/JWKS URL, live Ninja `NINJA_API_KEY` and active `NINJA_FLOW_ID`, a Paystack `sk_test_` key, Resend credentials, and strong `SESSION_SECRET`, `KYC_ENCRYPTION_KEY`, `KYC_HMAC_KEY`, and `ADMIN_PASSCODE` values. Provision the live Ninja flow with the `provision-ninja-flow` command described in [Provider Integrations](./docs/provider-integrations.md) using the approved live key before setting its ID. Set `NINJA_BASE_URL=https://api.ninja.boucloud.io`, `APP_ENV=production`, `APP_URL` and `CORS_ORIGIN` to the production Vercel origin, and `PAYSPLIT_DISABLE_INLINE_WORKER=true` so only the daemon runs the worker. Never expose backend secrets with a `VITE_` prefix.
3. Keep `VITE_API_BASE_URL` unset in Vercel: the frontend calls `/api/...` on the same origin and Vercel routes those requests to the Go service. Redeploy after setting environment variables.

The Go API applies database migrations at startup. The daemon runs one worker instance in `iad1`, starts with the production deployment, and is subject to Vercel Daemons beta availability and usage quotas. Vercel preview deployments do not start daemons; the Go API also enforces an exact CORS origin, so previews require a matching `CORS_ORIGIN` before authenticated browser calls can work.

## Documentation

- **[Completion Criteria](./docs/completion-criteria.md)**
- [Go Backend Migration Status](./docs/go-backend-migration.md)
- [Progress](./docs/progress.md)
- [Architecture](./docs/architecture.md)
- [Security](./docs/security.md)
- [Financial Integrity](./docs/financial-integrity.md)
- [Provider Integrations](./docs/provider-integrations.md)
- [Database Design](./docs/database-design.md)
- [API Documentation](./docs/api-documentation.md)
- [Technical Audit](./docs/technical-audit.md)
- [Tool Choices](./docs/tool-choices.md)
- [OpenAPI 3.0 Specification](./docs/openapi.yaml)
