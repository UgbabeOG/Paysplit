# PaySplit Architecture

## Intended target

```text
React + TypeScript + Vite
          │ HTTPS / JSON
          ▼
Go REST API (/api/v1) ── pgx ── PostgreSQL
          ├── verified authentication and ownership
          ├── KYC and payment provider adapters
          ├── integer-kobo allocation and double-entry ledger
          ├── durable financial and notification jobs
          └── audit and reconciliation
```

## Current state

The React/Vite frontend and substantial TypeScript/Express API remain in the repository as the existing application and migration source. Go currently provides startup/configuration, embedded PostgreSQL migrations, health/readiness, Clerk JWT verification, profile and salary profile APIs, ownership-scoped rule reads and allocation previews, and a tested integer-kobo allocation helper. The rest of the business workflows are not migrated. The Express implementation is a temporary migration bridge, not the intended production backend.

The frontend API client accepts `VITE_API_BASE_URL`. Only the Go routes listed in [API documentation](./api-documentation.md) currently work against it; other feature routes still require the legacy API. Do not perform production cutover until route-by-route migration and verification are complete.

## Financial flow target

1. Receive a signed provider webhook and durably deduplicate it.
2. Verify the payment with the provider before crediting user-specific funds.
3. Post a balanced immutable ledger transaction.
4. Hold funds and notify the user if required KYC is incomplete.
5. Once KYC is explicitly verified, enqueue processing.
6. Lock the cycle, calculate deterministic integer-kobo allocations, and reserve funds.
7. Execute internal savings postings and externally funded beneficiary transfers through idempotent jobs.
8. Track uncertain provider outcomes using the original reference; reconcile before retry.
9. Record reversals as new ledger transactions, and notify independently of financial outcomes.

The flow above is the target design; only parts of the legacy TypeScript implementation and the Go allocation helper exist today. Provider custody/settlement is a release blocker.

## Migration boundary

Go uses PostgreSQL migrations embedded from `migrations/`; the TypeScript migration loader was kept compatible with renamed `.up.sql` files for transition. The Go migrator uses its own migration-version table. Remove Express only after verified feature parity, frontend cutover, and recovery/reconciliation tests.
