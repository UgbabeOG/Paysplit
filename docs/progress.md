# Implementation Progress

Status reflects work performed and verified in this workspace. Checked boxes indicate implemented source code and locally runnable checks; live third-party sandbox runs and external PostgreSQL integration execution depend on external infrastructure/credentials.

## Completed in This Workspace

- [x] **Frontend SPA & Visual System:** Complete React/TypeScript/Tailwind SPA matching the design screenshots in `docs/design/`, with a global CSS-variable light/dark `ThemeToggle`, onboarding & email verification flows, dashboard KPIs/charts, multi-wallets, beneficiaries, 1-rule-per-destination split rules & preview, salary cycles, filtered transaction history, printable/PDF receipts, CSV/PDF statements, notifications/security profile, and isolated Compliance Admin portal.
- [x] **Go Backend Feature Parity (`backend/`):**
  - [x] Config, bounded `pgxpool` connection pool, embedded `golang-migrate` runner (`migrations/001`–`007`), graceful shutdown, and `/health` + `/ready` probes.
  - [x] Dual Clerk RS256/JWKS + local `scrypt`/JWT authentication, `token_version` session revocation, fail-closed CORS/security headers, strict JSON decoding (`DisallowUnknownFields`), and rate limiting (`429`).
  - [x] AES-256-GCM KYC encryption for international IDs, HMAC-SHA256 blind indexes, masked responses, all 7 KYC statuses, direct Ninja NIN/name verification without liveness, and International KYC path.
  - [x] Double-entry accounting engine (`internal/ledger`), integer-kobo split calculator (`internal/allocations`), and ACID split orchestrator (`internal/splits`) enforcing KYC gates, gross-base percentage math, insufficient-funds skipping, 1-rule-per-destination, safe deletion guards, Wallet-to-collection movements, and failed-transfer reversals.
  - [x] Monnify test-mode provider client (banks, NUBAN resolve, DVA creation/requery, incoming transaction verify, transfer recipient, initiate transfer with uncertain-timeout detection, transfer verification, raw-body HMAC-SHA512 webhooks).
  - [x] Multi-worker safe `processing_jobs` background runner (`FOR UPDATE SKIP LOCKED`), stale lease recovery, uncertain transfer reconciliation, and informational payday reminders.
  - [x] Pure-Go PDF receipt/statement generator (`internal/pdf`), CSV statements, Resend/in-app notification dispatcher (`internal/notifications`), and isolated Compliance Admin endpoints.
- [x] **PostgreSQL Schema Parity (`migrations/001`–`006`):** Added `006_go_runtime_parity.up.sql` aligning `users.role`, `auth_tokens`, `admin_test_runs`, `processing_jobs` (`next_run_at`, `running`), `notifications` (`read_at`), `collection_accounts` (`provider_customer_code`, `bank_slug`), and beneficiary categories across both runtimes.
- [x] **Docker & Completion Criteria:** Updated `Dockerfile` to `golang:1.26-alpine` matching `go.mod` and created **[Completion Criteria](./completion-criteria.md)** documenting all PRD, Go parity, financial, security, and submission gates.

## Pending External Infrastructure / Credentials

- [ ] **External PostgreSQL Integration Test Run:** Execute `TEST_DATABASE_URL=postgres://... go test -v ./backend/...` against a live PostgreSQL 15+ instance (no standalone Postgres daemon runs inside the preview container; DB-backed integration tests skip cleanly when `TEST_DATABASE_URL` is unset).
- [ ] **Live Sandbox Provider Certification:** Supply `MONNIFY_API_KEY`/`MONNIFY_SECRET_KEY`/`MONNIFY_CONTRACT_CODE` (Monnify sandbox), direct-verification-enabled `NINJA_API_KEY`, and `RESEND_API_KEY` to validate external sandbox calls end-to-end.
- [ ] **Production Deployment & Cutover:** Deploy frontend (Vercel), Go API container (`Dockerfile`), and managed PostgreSQL (e.g. Neon), verify `/health` and `/ready`, and validate Monnify payout fund segregation before enabling live mode.
