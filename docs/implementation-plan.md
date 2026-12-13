# Implementation Plan

## Migration order and release gates

1. **Foundation** — audit existing implementation, remove runtime DB artifacts from tracking, establish Go module/config/migrations/server/health, and validate integer-kobo allocation.
2. **Identity and profile** — Clerk JWT/JWKS validation, user mapping, ownership middleware, profile, salary setup, beneficiaries, wallets, rules, and dashboard. Add PostgreSQL integration tests before exposure.
3. **KYC** — integrate Ninja hosted NIN verification, secure provider handoff, explicit review/failure states, and no disbursement until approved.
4. **Financial core** — immutable double-entry postings, verified inbound payment, durable webhook dedupe, held payments, allocation execution, and reversals.
5. **Transfers and recovery** — stable provider references, uncertainty state, provider lookup, reconciliation, leased jobs, retries, and dead-letter monitoring.
6. **Frontend cutover** — migrate endpoint calls incrementally, preserve screens/contracts, add loading/error/empty states, and verify authoritative balances come from Go.
7. **Deployment and decommission** — CI, Docker, provider sandbox validation, PostgreSQL integration testing, deployment, and Express removal only after feature parity.

## Current completion

See [progress.md](./progress.md). Go now has Clerk JWT verification plus profile/salary profile reads and writes, ownership-scoped rule listing, and allocation previews. It is not safe to cut over the feature frontend. Payment-provider custody/settlement verification, full user provisioning and feature parity, external credentials, deployment permissions, and repository-history review remain blockers for release.

## Acceptance discipline

Do not mark features complete because files exist. A feature requires implemented behavior, focused tests, and verification in its required environment. Provider integration claims require sandbox evidence; production financial claims additionally require provider custody/reconciliation validation.
