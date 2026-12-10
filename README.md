# PaySplit

PaySplit is a React/TypeScript application for configuring salary allocations across beneficiaries and savings. The repository contains a substantial legacy TypeScript/Express API and an in-progress Go backend migration.

> **Migration status:** Go currently provides health/readiness endpoints and an integer-kobo allocation helper, not feature parity. The existing frontend's feature API still runs through the legacy Express application. Do not point production traffic at the Go API or use this repository for live disbursement until the migration and provider funding model are verified.

## Product and architecture

The existing product includes registration/sign-in, profile and salary setup, beneficiaries, allocation rules/previews, savings wallets, KYC, payment history, transactions, statements, notifications, and an admin portal. Some of these are implemented by the legacy Express API; feature migration to Go is incomplete.

Target architecture:

```text
React + TypeScript + Vite → Go REST API (/api/v1) → PostgreSQL
```

Current Go components are in `backend/`; legacy TypeScript server code is in `src/server/`. The React app remains in the project root and `src/`. Database schema migrations live in `migrations/`.

## Technology

- Frontend: React, TypeScript, Vite, Tailwind, React Router, TanStack Query.
- Backend target: Go `net/http`, `pgx`, PostgreSQL, golang-migrate.
- Existing transition backend: TypeScript, Express, PostgreSQL, PGlite for tests/local legacy development.
- Integrations in the legacy implementation: Clerk, Dojah sandbox, Paystack test mode, Resend.
- Package manager: Bun (`bun.lock`).

## Requirements and local setup

- Go version from `go.mod` (currently Go 1.25.11 toolchain line).
- Node.js 24 and Bun for frontend install/scripts.
- PostgreSQL for Go API and PostgreSQL integration checks.

```sh
cp .env.example .env
bun install --frozen-lockfile
go mod download
```

The Go API requires `DATABASE_URL`; it deliberately has no in-memory fallback.

Run the Go service:

```sh
APP_ENV=development DATABASE_URL='postgres://user:password@localhost:5432/paysplit?sslmode=disable' go run ./backend/cmd/api
```

The service applies embedded migrations on startup. It listens on `PORT` (default `8080`), with `/health` for liveness and `/ready` for PostgreSQL readiness. The current API is not yet a replacement for the legacy feature API.

Run the existing frontend and legacy API during migration:

```sh
bun run dev
```

The legacy development server is Express/Vite. `VITE_API_BASE_URL` configures the frontend API origin; leave it unset for same-origin legacy development. Go currently supports only the routes listed below, so do not point production traffic to Go until the remaining feature APIs are migrated.

## Configuration

See [.env.example](./.env.example). It contains placeholders, not credentials. The Go service validates `DATABASE_URL`, `APP_ENV`, `PORT`, and `CORS_ORIGIN`; production additionally requires the listed auth/provider/encryption/admin configuration. Production configuration currently rejects live Paystack keys and only permits test-mode keys while payout funding and segregation remain unverified.

Never put server credentials in `VITE_*` variables. Only frontend-safe public keys and the Go API base URL belong in the browser build.

## Database and migrations

SQL migrations are under `migrations/` and are embedded into the Go executable. The Go migrator records versions in `paysplit_go_schema_migrations` to avoid conflict with the legacy TypeScript migration table. Run against disposable PostgreSQL first; migration compatibility and upgrade/rollback integration tests remain required.

The existing schema uses PostgreSQL `BIGINT` for monetary values. Treat values as integer kobo. Do not store PostgreSQL runtime data in the repository.

## Go API and authentication status

Implemented routes:

- `GET /health`
- `GET /ready`
- `GET /api/v1/auth/config` (Clerk mode only)
- `GET`, `PUT /api/v1/me`
- `GET`, `PUT /api/v1/salary-profile`
- `GET /api/v1/rules`
- `POST /api/v1/allocations/preview`

Protected routes validate Clerk RS256 JWTs against JWKS and enforce issuer, configured audience, expiry, and not-before. Internal user identity is resolved from the verified Clerk subject; request-supplied user IDs are not accepted as identity. The Go API does not yet provision user records, so a valid Clerk account must already have an internal mapping.

Go beneficiary/rule mutations, KYC, payment/webhooks, ledger execution, savings, transactions, notifications, workers, admin, and OpenAPI remain unimplemented. Most frontend feature calls still depend on the legacy API; do not point production frontend traffic at Go until feature parity is implemented. The legacy API route inventory is documented in [API documentation](./docs/api-documentation.md).

## KYC, payments, and financial integrity

The legacy Dojah adapter has been changed to reject missing/malformed verification evidence and to avoid treating an uploaded image as a successful BVN selfie check. Go KYC is not implemented and provider sandbox behavior has not been end-to-end tested.

Legacy payment handling has been hardened for held incoming payments and uncertain transfer outcomes, but the complete flow has not been validated with provider credentials. The existing Paystack transfer source uses the provider's general balance; this does not demonstrate segregated per-user funds. Official Paystack documentation could not be independently retrieved during this work. Live disbursement is blocked until funding, settlement, transfer-status, and reconciliation behavior are confirmed.

See [financial integrity](./docs/financial-integrity.md) and [provider integrations](./docs/provider-integrations.md).

## Tests and checks

```sh
go test ./...
go vet ./...
go build ./...
bun run test
bun run lint
bun run build
```

The test commands above are instructions, not a claim that the current workspace has passed them. See [progress](./docs/progress.md) for actual verification results.

## Docker and CI

The root `Dockerfile` builds a minimal, non-root Go API container with a readiness health check. It does not bundle the frontend or legacy Express server. Build with:

```sh
docker build -t paysplit-api .
```

GitHub Actions runs Go formatting/tests/vet/build, Bun frontend checks, and Docker build on pull requests and pushes to `main`. Configure branch protection for `main` to require these checks, at least one review, and no unresolved review conversations.

## Deployment

Intended split deployment: frontend on Vercel, Go API as a container on Render or similar, PostgreSQL on Neon or similar. Configure `VITE_API_BASE_URL`, `DATABASE_URL`, `CORS_ORIGIN`, and provider secrets in platform secret stores. No live deployment was performed; no deployment credentials or account permissions were available. Do not deploy the current Go API as a feature-complete replacement.

## Documentation

- [Technical audit](./docs/technical-audit.md)
- [Implementation plan](./docs/implementation-plan.md)
- [Migration status](./docs/go-backend-migration.md)
- [Progress](./docs/progress.md)
- [Architecture](./docs/architecture.md)
- [Security](./docs/security.md)
- [Financial integrity](./docs/financial-integrity.md)
- [Provider integrations](./docs/provider-integrations.md)
- [Tool choices](./docs/tool-choices.md)
- [Database design](./docs/database-design.md)
- [API documentation](./docs/api-documentation.md)
- [OpenAPI 3.0 specification](./docs/openapi.yaml)

## Known limitations

- Feature APIs have not yet been migrated to Go; frontend cutover is incomplete.
- No live provider credentials, external sandbox verification, or deployment were available.
- Paystack payout funding/segregation and reconciliation remain unverified.
- Figma returned HTTP 403, so only existing UI could be used as design source of truth.
- Tracked PostgreSQL runtime artifacts require Git index cleanup and repository-history assessment; historical blobs are not removed by `.gitignore`.
