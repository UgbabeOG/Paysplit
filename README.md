# PaySplit

PaySplit is a full-stack automated salary-splitting platform built with React, TypeScript, Vite, Tailwind CSS, a **Go REST API (`backend/`)**, and **PostgreSQL (`migrations/`)**. The Go API is the production backend. A transition Express + PGlite server (`server.ts`, `src/server/`) is retained only as a local compatibility preview and test harness; it is not in the production request path.

**Live application:** https://paysplit-rosy.vercel.app/

## Main features

- Clerk authentication (RS256/JWKS-verified in Go) with local-auth fallback for development; mandatory phone collection; profile-name source of truth in PostgreSQL.
- Salary collection into a per-user Monnify reserved account (NUBAN), with provider-verified incoming-payment recording and KYC holds.
- Allocation rules: fixed amounts and percentages (basis points of gross) in deterministic priority order, integer-kobo math, unfundable rules skipped intact.
- Internal savings wallets and external beneficiaries (server-side bank directory + name enquiry), one-rule-per-destination enforcement, wallet-to-collection withdrawals.
- Balanced double-entry ledger with per-user reconciliation identity; compensating reversals for failed transfers; uncertain transfers reconciled by reference before any retry.
- Durable PostgreSQL job queue (`FOR UPDATE SKIP LOCKED`) processed by a dedicated worker; signed Monnify webhooks with deduplication.
- KYC: Ninja direct NIN verification for Nigeria (masked/encrypted at rest, no liveness on that path) and international document/liveness review.
- Separate admin portal (passcode/bootstrap accounts) with audited operations; synthetic test pay-ins available only outside production.
- Transaction history with JSON/CSV/PDF receipts and statements; light/dark themes; global footer.

See **[Completion Criteria](./docs/completion-criteria.md)** for the full PRD, Go migration parity, financial integrity, security, and release readiness checklist, including what is implemented vs. tested vs. blocked on provider certification.

## Target Architecture & Modular Structure

```text
React + TypeScript + Vite (Stateless SPA + Light/Dark CSS Theme)
          │ HTTPS / JSON + Bearer JWT
          ▼
Go REST API (/api/v1/*, backend/cmd/api)   [or Express local bridge: server.ts]
  ├── httpapi/       (Auth/Clerk/Admin isolation, rate limiting, CORS, strict JSON)
  ├── providers/     (Monnify DVA/resolve/transfers, Ninja direct NIN verification, Resend)
  ├── allocations/   (Zero-float int64 kobo priority engine & percentage-of-gross math)
  ├── ledger/        (Balanced double-entry postings & user balance reconciliation)
  ├── splits/        (ACID salary intake, KYC gates, Run Now, wallet withdrawals, reversals)
  ├── kyc/           (AES-256-GCM PII encryption, HMAC blind indexes, masking)
  ├── worker/        (FOR UPDATE SKIP LOCKED job claims, transfer reconciliation, reminders)
  └── pdf/           (Pure-Go downloadable PDF receipts & statements)
          │ Parameterized SQL + ACID Transactions + Row Locks
          ▼
PostgreSQL (migrations/001..009: BIGINT kobo amounts, immutable ledger_entries, processing_jobs)
```

### Why this structure was selected

1. **ACID atomicity over premature microservices:** Recording incoming salary inflows, reserving funds across clearing accounts, enforcing KYC/one-rule-per-destination constraints, updating wallet projections, and posting balanced double-entry ledger entries must commit or roll back together inside single PostgreSQL transactions.
2. **Clear domain & provider interfaces:** Payment rails, KYC routing (direct Nigerian NIN verification vs. International document and liveness review), double-entry accounting, and background workers live behind clean Go packages (`backend/internal/*`) so high-volume workers or webhook processors can scale independently without rewriting business rules.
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
bun install --frozen-lockfile   # CI uses the frozen Bun lockfile; do not rewrite bun.lock with npm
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
2. Add the Go backend's production environment variables in Vercel. Required values include `DATABASE_URL` (prefer Neon's pooled connection string), Clerk production keys and issuer/JWKS URL, an approved Ninja `NINJA_API_KEY` with direct NIN verification access, Monnify sandbox credentials (`MONNIFY_API_KEY`, `MONNIFY_SECRET_KEY`, `MONNIFY_CONTRACT_CODE`), Resend credentials, and strong `SESSION_SECRET`, `KYC_ENCRYPTION_KEY`, `KYC_HMAC_KEY`, and `ADMIN_PASSCODE` values. Set `NINJA_BASE_URL=https://api.ninja.boucloud.io`, `APP_ENV=production`, `APP_URL` and `CORS_ORIGIN` to the production Vercel origin, and `PAYSPLIT_DISABLE_INLINE_WORKER=true` so only the daemon runs the worker. Direct NIN access must be sandbox-certified before production use. Never expose backend secrets with a `VITE_` prefix.
3. Keep `VITE_API_BASE_URL` unset in Vercel: the frontend calls `/api/...` on the same origin and Vercel routes those requests to the Go service. Redeploy after setting environment variables.

The Go API applies database migrations at startup. The daemon runs one worker instance in `iad1`, starts with the production deployment, and is subject to Vercel Daemons beta availability and usage quotas. Vercel preview deployments do not start daemons; the Go API also enforces an exact CORS origin, so previews require a matching `CORS_ORIGIN` before authenticated browser calls can work.

## Environment configuration

Copy [`.env.example`](./.env.example) to `.env` locally (`.env*` files are git-ignored; only `.env.example` is tracked, with placeholders only). Inject real values through the hosting secret store in production. Backend secrets must **never** use a `VITE_` prefix.

| Variable | Required | Exposure |
|---|---|---|
| `DATABASE_URL` | Yes (Go API) | Backend secret |
| `APP_ENV`, `APP_URL`, `CORS_ORIGIN` | Yes in production | Non-secret config |
| `CLERK_SECRET_KEY`, `CLERK_ISSUER`, `CLERK_JWKS_URL` | Yes for Clerk auth | Backend secret |
| `CLERK_AUDIENCE` | Recommended in production | Backend secret |
| `VITE_CLERK_PUBLISHABLE_KEY` | Yes for Clerk frontend | **Frontend-public** |
| `VITE_API_BASE_URL` | No (same-origin on Vercel) | **Frontend-public** |
| `MONNIFY_API_KEY`, `MONNIFY_SECRET_KEY`, `MONNIFY_CONTRACT_CODE` | Yes for payments | Backend secret |
| `MONNIFY_BASE_URL` | No (defaults to sandbox; use `https://api.monnify.com` live) | Backend config |
| `NINJA_API_KEY` (+ live `NINJA_BASE_URL` in production) | Yes for KYC | Backend secret |
| `RESEND_API_KEY` | Yes for email | Backend secret |
| `KYC_ENCRYPTION_KEY`, `KYC_HMAC_KEY` | Yes | Backend secret |
| `SESSION_SECRET` | Yes in production (≥32 chars) | Backend secret |
| `ADMIN_PASSCODE` | Yes in production (≥32 chars) | Backend secret |
| `DEV_ADMIN_BOOTSTRAP`, `TEST_DATABASE_URL`, `WORKER_INTERVAL_MS` | No (dev/tests/tuning) | Backend config |

## Demo instructions (synthetic test data only)

Never use a real identity, BVN/NIN, or real money in demo/testing. Use a synthetic user (email-verified, KYC `verified` via the test flow) and Monnify **sandbox** credentials.

**Path A — full Monnify loop (verifies webhook + verification):**
1. Configure the Monnify dashboard (sandbox) webhook URL as `https://<your-domain>/api/v1/webhooks/monnify` (locally: expose the Go API via a tunnel such as ngrok).
2. As the test user, complete onboarding/KYC, then Salary Settings → create the Monnify collection account and copy the reserved account number and bank.
3. Open the [Monnify Bank Simulator](https://websim.sdk.monnify.com/#/bankingapp) (real bank transfers do not post in sandbox), choose **Transfer**, select the reserved account's bank, enter the reserved account number and an amount (e.g. ₦600,000), and submit.
4. The webhook is API-verified and a salary cycle is recorded. With allocation rules configured, enable auto-split or process the cycle, then verify allocations, wallet credits, and beneficiary disbursement states under Cycles/Transactions. (Sandbox disbursements may remain `pending`/`PENDING_AUTHORIZATION` pending reconciliation.)

**Path B — split-engine only (skips Monnify; non-production only):** Admin Portal (`/admin`) → user → **Test Pay-In** (or `POST /api/v1/admin/users/{id}/test-payin` with `{"amountKobo":60000000,"triggerAutoSplit":true}`). This endpoint is disabled in production (`403 TEST_PAYIN_DISABLED`) and requires a KYC-verified user with an active collection account.

## Known limitations

- **Provider sandbox certification pending:** Monnify reserved-account provisioning, disbursement settlement, and the disbursement-verification endpoint are implemented against documented API shapes but not yet verified end-to-end with owner-provisioned sandbox credentials. Monnify docs also state reserved accounts require customer BVN/NIN, which the client does not send yet — see [provider-integrations.md](./docs/provider-integrations.md). Do not enable real payouts until certified.
- **No DOB from Ninja:** the direct NIN API returns no date of birth; provider DOB verification stays `not_returned` and is never fabricated. The NIN path has no liveness check.
- **Rate limiting is per-instance in-memory** (resets on restart, not shared across replicas) — externalize before multi-instance scaling.
- **Webhook payloads are retained** raw in `webhook_events` for audit/debugging; apply a retention policy before processing real personal data.
- **Clerk audience** is enforced only when `CLERK_AUDIENCE` is set — set it in production, and use a production Clerk instance (not `pk_test_` development keys) for the live deployment.
- **Vercel worker daemon** is configured in `vercel.json` (beta) — confirm it is running in the Vercel dashboard; preview deployments do not start daemons.
- Repository history predates the current tree and still contains older artifacts (removed database runtime files; one live-format token string in an old test file). History was not rewritten — see [final-assessment-report.md](./docs/final-assessment-report.md) for rotation/review actions.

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
- [Final Assessment Report](./docs/final-assessment-report.md)
- [Tool Choices](./docs/tool-choices.md)
- [OpenAPI 3.0 Specification](./docs/openapi.yaml)
