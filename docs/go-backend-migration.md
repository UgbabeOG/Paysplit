# Go Backend Migration

## Target

React + TypeScript frontend → versioned Go REST API → PostgreSQL. Go is intended to own authentication, authorization, KYC, users, salary setup, beneficiaries, allocation, payments, savings, ledger, notifications, jobs, and administration.

## Current Go implementation

- `backend/cmd/api`: startup, migrations, HTTP server timeouts, signal handling, graceful shutdown, and readiness probe.
- `backend/internal/config`: required database URL, CORS origin and port validation, production configuration checks.
- `backend/internal/database`: pgx connection pool and embedded golang-migrate migrations.
- `backend/internal/auth`: Clerk JWKS-backed RS256 verification, issuer/audience/expiry/not-before validation, cached signing keys, and Clerk server-API user lookup.
- `backend/internal/users`: transactionally provisions Clerk identities and the initial KYC record, salary profile, savings wallet, and per-user financial accounts; rejects identity collisions with local accounts.
- `backend/internal/providers/paystack`: test-mode-only bank directory and NUBAN account resolution adapter; this is not a collection or payout integration.
- `backend/internal/kyc` and `backend/internal/providers/dojah`: AES-256-GCM PII encryption, keyed HMAC fingerprints, masking, and a fail-closed Dojah NIN/BVN/liveness adapter. Live provider results remain blocked unless sandbox credentials and supported endpoint behavior are verified.
- `backend/internal/httpapi`: `/health`, database-backed `/ready`, authenticated Clerk configuration, profile and salary profile APIs, beneficiary and allocation-rule CRUD, ownership-scoped allocation previews, CORS allowlist, security headers, and structured request logs.
- `backend/internal/allocations`: integer-kobo allocation helper and unit tests, including maximum-value arithmetic and response-shape validation.
- `migrations/`: existing PostgreSQL schema is embedded for the Go migrator; it is shared with the legacy TypeScript app during transition.

This is a partial migration, not feature parity. Go now provisions authenticated Clerk users and supports profile/salary settings, beneficiaries, allocation rules, and previews. Go KYC, payment/webhook processing, ledger orchestration, notifications, admin, and workers are not implemented. The frontend is not yet fully integrated with Go. Do not deploy the Go service as a replacement for the feature API.

## Migration sequence

1. Preserve and test existing PostgreSQL schema and Express contracts.
2. Establish Go startup, configuration, migration, health, and allocation-test foundation.
3. Port authentication verification, provisioning, and authorization; prove identity collision and resource ownership with PostgreSQL integration tests.
4. Port profile, salary, beneficiaries, and allocation-rule APIs; continue with wallets and dashboard reads.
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
