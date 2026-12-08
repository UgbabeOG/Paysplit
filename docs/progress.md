# Implementation Progress

Status reflects work performed in this workspace; checked boxes indicate source/configuration changes, not live deployment or provider certification.

## Completed and verified in this workspace

- [x] Inspected the project tree, available Git branches, frontend/backend structure, migrations, tests, and deployment configuration.
- [x] Added Go API foundation: configuration, pgx pool, embedded golang-migrate setup, graceful shutdown, HTTP timeouts, health/readiness, CORS/security headers, and structured request logs.
- [x] Added Clerk RS256/JWKS authentication with issuer, audience, expiry, and not-before validation.
- [x] Added authenticated Go endpoints for profile and salary profile read/update, ownership-scoped rule listing, and allocation previews.
- [x] Added integer-kobo allocation engine and focused unit tests, including maximum-value arithmetic and nullable preview fields.
- [x] Added Dojah fail-closed handling and real documented selfie endpoint usage to the legacy TypeScript adapter; removed the length-only fake success path.
- [x] Improved legacy TypeScript admin bootstrap, held-payment recording/reprocessing, transfer uncertainty handling, and background-job claiming/recovery.
- [x] Updated the legacy financial workflow test to assert that a verified salary received during incomplete KYC is persisted as held, not discarded.
- [x] Added `VITE_API_BASE_URL` support to frontend API fetch helpers.
- [x] Added Go Dockerfile, GitHub Actions workflow, and migration/status/security/provider documentation.
- [x] Added ignore rules for PostgreSQL runtime directories.
- [x] Installed Bun and restored dependencies from the existing Bun lockfile to run frontend checks.

## Verification results

- Go: `gofmt`, `go test ./...`, `go vet ./...`, and `go build ./...` passed after the Go API changes.
- Frontend: `bun run lint` passed; `bun run build` passed with existing Vite `__dirname` and large-chunk warnings.
- Frontend tests: the full suite initially exposed a stale assertion expecting KYC-incomplete verified salary to be ignored. The test was corrected to require a held/recorded payment, and the complete `bun run test` suite passed (13 tests).
- Docker: `docker build -t paysplit-api:local .` passed.
- PostgreSQL: started a disposable PostgreSQL 17 container, confirmed Go migrations reached version 4 and the four core tables exist, and verified `/health` and `/ready`; the temporary service was stopped and removed.

## Pending / incomplete

- [ ] Rerun the complete `bun run test` suite after the held-payment assertion update.
- [ ] Complete repository-owner review of historical database blobs. Index cleanup is committed; historical blobs remain unless separately remediated.
- [ ] Verify TypeScript/PGlite migration compatibility and all legacy behavioral changes.
- [ ] Implement Go Clerk user provisioning, beneficiary and rule mutations, KYC, ledger, payment/webhook, jobs, notifications, and admin.
- [ ] Complete frontend API cutover to Go and verify all screens.
- [ ] Obtain provider sandbox credentials and test actual supported Dojah/Paystack/Resend behaviors.
- [ ] Validate Paystack funds source, settlement, segregation, and reconciliation; live payouts remain blocked.
- [ ] Run PostgreSQL integration tests for migrations, ownership, webhook handling, ledger recovery, and transfers.
- [ ] Deploy Vercel/Go/PostgreSQL and verify live health only after credentials/permissions are supplied.

## Current release status

**PARTIAL / NOT READY FOR PRODUCTION CUTOVER.** Go now has a small authenticated product API but does not provide feature parity. No deployment or live provider tests were performed. See [technical-audit.md](./technical-audit.md) and [go-backend-migration.md](./go-backend-migration.md).
