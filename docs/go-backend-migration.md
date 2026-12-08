# Go Backend Migration

## Target

React + TypeScript frontend → versioned Go REST API → PostgreSQL. Go is intended to own authentication, authorization, KYC, users, salary setup, beneficiaries, allocation, payments, savings, ledger, notifications, jobs, and administration.

## Current Go implementation

- `backend/cmd/api`: startup, migrations, HTTP server timeouts, signal handling, graceful shutdown, and readiness probe.
- `backend/internal/config`: required database URL, CORS origin and port validation, production configuration checks.
- `backend/internal/database`: pgx connection pool and embedded golang-migrate migrations.
- `backend/internal/auth`: Clerk JWKS-backed RS256 verification, issuer/audience/expiry/not-before validation, and cached signing keys.
- `backend/internal/httpapi`: `/health`, database-backed `/ready`, Clerk-only auth configuration, authenticated profile and salary profile APIs, ownership-scoped rule listing/allocation preview, CORS allowlist, security headers, structured request logs.
- `backend/internal/allocations`: integer-kobo allocation helper and unit tests, including maximum-value arithmetic and response-shape validation.
- `migrations/`: existing PostgreSQL schema is embedded for the Go migrator; it is shared with the legacy TypeScript app during transition.

This is a partial migration, not feature parity. Go authentication and a small set of user-owned APIs exist, but Go user provisioning, beneficiary and rule mutations, KYC, payment/webhook, ledger orchestration, notifications, admin, and workers are not implemented. The frontend is not yet fully integrated with Go. Do not deploy the Go service as a replacement for the feature API.

## Migration sequence

1. Preserve and test existing PostgreSQL schema and Express contracts.
2. Establish Go startup, configuration, migration, health, and allocation-test foundation.
3. Port authentication verification and authorization; prove ownership using PostgreSQL integration tests.
4. Port profile, salary, beneficiaries, rules, wallets, and dashboard read APIs.
5. Port KYC with fail-closed provider adapters and held-payment behavior.
6. Port ledger, inbound verification, webhook durability, idempotent transfer state machine, and reconciliation.
7. Port persistent job workers and notifications.
8. Move frontend calls and tests to Go, endpoint by endpoint; remove Express only after verified feature parity.
9. Run migration compatibility, security, and end-to-end checks before cutover.

## Compatibility and schema notes

- SQL migrations were given `.up.sql` names for golang-migrate; the legacy TypeScript loader was updated to consume them.
- Go uses `paysplit_go_schema_migrations` rather than the legacy `schema_migrations`, whose version representation differs.
- The legacy API remains in the source tree only as a migration bridge. It is not proof of Go behavior.
- `VITE_API_BASE_URL` is supported by the frontend client; the default remains same-origin for legacy/local use. Setting it to Go today will not provide the legacy API routes.

## Cutover gate

Do not remove the legacy API or point production frontend traffic at Go until endpoint contracts, authorization, data ownership, money movement, idempotency, job recovery, and relevant PostgreSQL integration tests pass. Production transfer enablement additionally requires verified provider segregation and reconciliation evidence.
