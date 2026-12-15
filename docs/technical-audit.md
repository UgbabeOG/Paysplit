# Technical Audit

> **Historical document.** This audit was written during the Go migration, before cutover. Findings and the "Current status" column describe the state at that time (notably: Express was then the feature-rich backend and Go was partial). Do not read it as the current architecture — for current state see [architecture.md](./architecture.md), [security.md](./security.md), and [completion-criteria.md](./completion-criteria.md). The final submission audit is in [final-assessment-report.md](./final-assessment-report.md).

## Scope and evidence

Audit of the checked-out `main` branch and repository state during the Go migration. The configured branch list contained local/remote `main`; the checkout already had substantial uncommitted work, including staged removals of PostgreSQL runtime data. Existing changes were preserved. The Figma link was inaccessible (HTTP 403). The complete Git history was not rewritten or scrubbed.

## Existing implementation

- React 19, TypeScript, Vite, Tailwind, React Router and TanStack Query frontend.
- Feature-rich Express 4 API in `src/server/` with PostgreSQL migrations, provider adapters, financial services, and a PGlite test path.
- PostgreSQL schema stores money as `BIGINT` kobo and has ledger, webhook, and job tables.
- Existing UI/API contracts cover onboarding, KYC, salary setup, beneficiaries, wallets, rules, cycles, transactions, statements, notifications, and admin.
- Existing production/container configuration was tied to Express and inconsistent with the Bun lockfile.

## Findings and disposition

| Finding | Evidence / action | Current status |
|---|---|---|
| PostgreSQL runtime data was tracked under `.paysplit-pgdata/` (~887 files, ~35 MB) | Runtime database files are ignored and removal from the Git index is staged. Historical blobs still exist in Git history. | Partial until cleanup commit and repository-side history review |
| KYC provider changed from Dojah | The Nigerian path now sends NIN and profile names to Ninja's direct verify endpoint, stores only masked/HMAC NIN data, and omits liveness; International KYC retains liveness. | Implemented locally; direct endpoint sandbox certification remains pending |
| Ninja sandbox certification | Hosted flow listing was denied with `403 individual_scope`; the implementation switched to direct NIN verification. No direct verification call has been made with owner credentials. | Requires owner-provisioned sandbox API key with direct NIN scope before production use |
| Admin bootstrap without passcode / race | Public production bootstrap is disabled; development bootstrap requires opt-in and uses a database lock. | Improved in legacy API; Go admin/auth is not implemented *(historical — since resolved: Go now has full admin parity with passcode/bootstrap modes; see security.md)* |
| KYC-incomplete incoming salary was discarded | The API records verified inbound salary and leaves it held pending KYC. | Improved; provider certification remains pending |
| Transfer timeout was treated as failure | Legacy transfer service retains the reference and tracks uncertain state instead of blindly retrying. | Improved but needs broader state-machine/integration tests |
| Background jobs could be claimed concurrently or stranded | Legacy worker now atomically claims jobs, uses leases, and retries with a bound. | Improved but needs PostgreSQL crash-recovery tests |
| Monnify transfers draw from provider `balance` | That does not prove user-level segregation. Monnify official docs were inaccessible (403); do not infer per-user custody or production settlement behavior. | Blocking financial/provider risk; live disbursement must remain disabled |
| Go API feature parity | Go now verifies Clerk JWTs, provisions Clerk users, and exposes profile/salary profile, beneficiary CRUD, allocation-rule CRUD, and allocation previews in addition to health/readiness. PostgreSQL integration tests cover provisioning, ownership, rule limits, and guarded deletion. | Not complete at audit time; KYC, payment collection, ledger, jobs, other APIs, and frontend cutover remain *(historical — Go parity has since been completed; remaining gaps are provider sandbox certification items in completion-criteria.md §4)* |
| Deployment and production operation | No provider credentials or deployment account access was available; no live deployment was performed. | Blocked |

## Secret / PII review

The tracked PostgreSQL directory contained database runtime artifacts, including WAL and control files (about 26 MB currently present locally). A regex scan of historical database-file blobs found no email-like values, Nigerian phone-like values, 11-digit identifiers, or common high-confidence provider/cloud key formats. This is not a semantic database inspection and cannot rule out other PII or secrets inside PostgreSQL pages. No PostgreSQL client or running database was available to safely inspect the existing cluster. The index removals are committed separately; historical blobs remain. Have the repository owner review the history with secret scanning and rotate any credentials found; do not rewrite shared history without authorization.

No live provider credentials were supplied. `.env.example` contains placeholders only.

## Branch, tests, and deployment

Only local/remote `main` was present during branch inspection. Do not treat this as proof that no remote branches exist outside the configured remotes. Tests, builds, and deployment status are tracked in [progress.md](./progress.md).

## Priority risks (historical, at audit time)

1. Finish Go auth, ownership, business APIs, financial workflows, and frontend migration before replacing Express.
2. Resolve and independently validate the provider funding/settlement model before enabling payouts.
3. Run PostgreSQL integration tests, including uncertainty, duplicate delivery, reversal, and recovery cases.
4. Remove tracked database blobs from the repository and have an owner review history for sensitive data.
