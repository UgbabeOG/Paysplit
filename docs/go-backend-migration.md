# Go Backend Migration

## Target

React + TypeScript SPA (`src/`) → Versioned Go REST API (`backend/`) → PostgreSQL (`migrations/`).

## Migration Status: Feature Parity Implemented in `backend/`

All core domain logic and HTTP `/api/v1/*` routes have been ported from the transition TypeScript/Express server (`src/server/`) into Go under `backend/`:

- **`backend/cmd/api`**: HTTP server startup, automatic embedded migrations (`001`–`009`), graceful shutdown, background worker lifecycle, and `/app/paysplit-api healthcheck` subcommand for container health checks.
- **`backend/internal/config`**: Fail-closed configuration validation (`DATABASE_URL`, `APP_ENV`, `PORT`, `CORS_ORIGIN`, encryption/session secrets, Clerk/Monnify/Ninja/Resend credentials, and live-mode payout guardrails).
- **`backend/internal/database`**: Bounded `pgxpool` connection pool (`MaxConns=15`, `MinConns=1`) and embedded `golang-migrate` runner recording versions in `paysplit_go_schema_migrations`.
- **`backend/internal/security`**: `scrypt` password hashing, HMAC-SHA256 JWT signing/verification with `token_version` revocation, SHA-256 hashing, identity masking, and currency formatting.
- **`backend/internal/auth` & `backend/internal/users`**: Dual Clerk RS256/JWKS + local email/password authentication, fail-closed subject isolation, and transactional provisioning of KYC, salary profile, default savings wallet, and 5 double-entry financial accounts.
- **`backend/internal/kyc` & `backend/internal/providers/ninja`**: encrypted international KYC storage and direct Ninja NIN/name verification with masked/HMAC-only NIN storage; International KYC retains document and liveness review.
- **`backend/internal/providers/monnify`**: Monnify adapter (sandbox base URL by default) for the banks directory, NUBAN name enquiry/resolution, reserved-account creation/reuse (no requery endpoint exists — credits are API-verified), incoming transaction verification, disbursement initiation with uncertain-timeout handling and reference-based status reconciliation, and raw-body HMAC-SHA512 webhook verification (required in live mode; optional for unsigned sandbox events, which are still API-verified before crediting).
- **`backend/internal/allocations` & `backend/internal/ledger`**: Zero-float `int64` kobo allocation calculation (`1–10` priority with creation tie-break, percentage calculated against gross salary base, skipping unfundable fixed rules) and balanced double-entry ledger posting (`ReconcileUserBalances`).
- **`backend/internal/splits`**: Atomic incoming salary recording, KYC-held cycles, `FOR UPDATE` split execution, per-destination 1-rule enforcement, manual `"Run Now"`, failed transfer reversals, and Wallet-to-collection withdrawals.
- **`backend/internal/worker`**: Multi-instance safe `processing_jobs` polling (`FOR UPDATE SKIP LOCKED`), stale lease recovery (`locked_at` > 2m), uncertain transfer status reconciliation, and informational payday reminders.
- **`backend/internal/pdf` & `backend/internal/notifications`**: Pure-Go PDF receipt/statement generator, CSV statement writer, Resend email delivery, and notification persistence.
- **`backend/internal/httpapi`**: Full REST API parity with the Express bridge (`auth_routes`, `user_routes`, `wallet_routes`, `beneficiary_routes`, `kyc_routes`, `payment_webhook`, `allocation_routes`, `rule_mutations`, `cycle_tx_routes`, `admin_routes`), plus CORS allowlisting, security headers, strict JSON decoding (`DisallowUnknownFields`), and per-IP rate limiting.

## Compatibility Notes

- SQL migrations `001` through `009` under `migrations/` are embedded into the Go binary (`migrations/embed.go`). Migration `006_go_runtime_parity.up.sql` guarantees full table/column parity (`users.role`, `auth_tokens`, `admin_test_runs`, extended beneficiary categories) across both Go and Node/PGlite runners; `007`–`009` add the Ninja KYC provider columns, user date of birth, and the Monnify provider default.
- The local preview environment (`npm run dev` / `server.ts`) still launches Vite + Express/PGlite on port `3000` so the project runs out-of-the-box without requiring an external PostgreSQL daemon in the dev container.
- Setting `VITE_API_BASE_URL` points the React SPA directly at the Go API server (`PORT=8080` or container endpoint).

## Cutover Gate

See **[Completion Criteria](./completion-criteria.md)** for the full checklist before retiring the legacy Express bridge in production (specifically running `TEST_DATABASE_URL=... go test ./backend/...` against PostgreSQL 15+ and executing sandbox Monnify/Ninja/Resend checks with real credentials).
