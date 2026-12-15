# Final Assessment Report — Submission Preparation

Date: 2026-12-15 · Scope: repository `main` (incl. uncommitted working-tree changes from this pass), production deployment at https://paysplit-rosy.vercel.app/, Vercel/Docker/CI configuration, Git history (all refs), migrations `001`–`009`, Go + TypeScript implementations, and documentation.

Status labels: **COMPLETE** = implemented and verified · **PARTIAL** = implemented, not fully verified · **BLOCKED** = requires external provider/owner action · **NOT STARTED** = not implemented.

| Phase | Status |
|---|---|
| 1. Repository & security audit | COMPLETE |
| 2. `.env` tracking removal & secret protection | COMPLETE |
| 3. Security hardening | PARTIAL (shared rate-limit store and production `CLERK_AUDIENCE` are owner/infra actions) |
| 4. Documentation reconciliation | COMPLETE (provider-certification gaps documented as BLOCKED in §11) |
| 5. Deployment/configuration hardening | PARTIAL (repo config + local Docker verification complete; live Vercel daemon/env confirmation is an owner action) |
| 6. Automated tests | COMPLETE (all suites executed 2026-12-15, incl. Docker + PostgreSQL integration) |
| 7. Final report | COMPLETE (this document) |

## 1. Security findings and severity

No Critical or High vulnerabilities were confirmed. Findings are evidence-based; unexecuted checks are labelled as such.

| Severity | Finding | Evidence / disposition |
|---|---|---|
| Medium (config) | Production serves a Clerk **development** publishable key (`pk_test_…clerk.accounts.dev`) | Observed 2026-12-15 via unauthenticated `GET /api/v1/auth/config`. Switch the Vercel env to the production Clerk instance keys (`pk_live_…`, matching secret/issuer/JWKS). Owner action — cannot be fixed from the repo. |
| Medium (verification gap) | Monnify integration is implemented against documented shapes but **not sandbox-verified**; current Monnify docs require customer BVN/NIN on reserved-account creation (not sent by our client) and the disbursement-verification endpoint is unconfirmed | Do not enable live payouts until sandbox certification (§11). Code fails closed and reconciles by reference in the meantime. |
| Low — **fixed** | Admin synthetic test pay-in was reachable in production by any admin | Now `403 TEST_PAYIN_DISABLED` when `APP_ENV=production` (Go) / `NODE_ENV=production` (TS preview server), before any DB/provider access; unit-tested. |
| Low — **fixed** | `GET /api/v1/admin/status` disclosed `passcodeEnvConfigured` / `devBootstrapEnabled` to unauthenticated callers | Response minimized to `{bootstrapped, configured}` booleans (all the pre-login UI needs) in Go and TS servers. |
| Low — **fixed** | Vercel CSP `script-src` SHA-256 pin did not match the inline theme-bootstrap script in `index.html` (browser would block it) | Pin corrected in `vercel.json` to the actual script hash. |
| Low (limitation) | Rate limiter is per-instance in-memory; counters reset on restart and are not shared across replicas | Documented in `docs/security.md` / README. Externalize (Redis/PostgreSQL) before multi-instance scaling. Not changed in this pass. |
| Low (limitation) | Raw Monnify webhook payloads are retained in `webhook_events.payload` | Needed for audit/deduplication; apply a retention/redaction policy before processing real personal data. Documented. |
| Info | Clerk `aud` claim is enforced only when `CLERK_AUDIENCE` is set | Set `CLERK_AUDIENCE` in production (issuer, signature, `exp`, `nbf` are always enforced). Owner env action. |
| Info | Stale remote branch `origin/feat/ninja-kyc-provider` (superseded by main's Ninja implementation) | Owner decision to delete; not deleted in this pass (no branch deletion without approval). |

Verified controls (spot-checked in code and by tests/probes): Clerk RS256/JWKS signature + issuer/expiry/not-before validation; per-user ownership scoping on all user queries; admin role isolation (`401`/`403` separation); strict JSON decoding with body caps (16 KiB default, 1 MiB webhook); exact-origin CORS; Go security headers incl. newly added HSTS + JSON-only CSP; parameterized SQL; slog logging without bodies/tokens/PII; Monnify webhook HMAC-SHA512 on raw body (required live; sandbox-unsigned events still API-verified before crediting); webhook/cycle/transfer deduplication via unique constraints; integer-kobo balanced ledger; compensating reversals; KYC encryption (AES-256-GCM) + HMAC blind index + masking; fail-closed production config validation.

## 2. Files removed from Git tracking

**None required.** Audit found no tracked `.env`, `.env.local`, `*.pem`, or `*.key` files — the only tracked env file is `.env.example` (before and after), and no local `.env` exists in the working tree. Nothing was `git rm --cached`.

## 3. `.gitignore` changes

Appended a secrets/data block: `.env`, `.env.*` (with `!.env.example`, `!.env.template`), `*.db`/`*.sqlite`/`*.sqlite3`, `.pgdata/`, `.paysplit-pgdata/`, `*.pem`/`*.key`/`*.p12`/`*.pfx`, `logs/`, `tmp/` (`*.log` already present). Verified with `git check-ignore` for `.env`, `.env.local`, `.env.production`, `server.pem`, `tls.key`, `data.db`, `logs/app.log` (all ignored) and `.env.example` (not ignored, still tracked).

## 4. `.env.example` changes

Added a header classifying variables (mandatory in production / optional / frontend-public / backend-secret), removed the placeholder-password `DATABASE_URL` value (now empty with a format comment), and replaced the commented test-DB example with a credential-free form. Re-scanned: zero credential-pattern hits. No real credentials were copied into it.

## 5. Secrets in Git history?

Method: pattern scan (live/test secret-key prefixes, publishable keys, Resend keys, AWS keys, private-key blocks, password-bearing DB URLs, generic secret assignments) over all HEAD-tracked files and over every added line in `git log --all`. Only path/category/count were recorded; no values were printed.

- **HEAD:** all hits are obvious fixtures/placeholders (test passwords, `example` hosts, dummy keys in `*_test.go`, PGLite test secrets). No real credentials found at HEAD.
- **History:** one distinct live-format token (`sk_live_…`, 18-char suffix) appears in old `backend/internal/config/config_test.go` revisions (commits `08e5d89d`, `e7c5475d`); it is not present at HEAD. Its metrics are consistent with a short test fixture, but that cannot be proven from the scan alone.
- **History (prior audit):** PostgreSQL runtime-data blobs under `.paysplit-pgdata/` were removed from the index in an earlier cleanup but remain in history as blobs. A prior regex review found no email/phone/identifier/key patterns in those blobs; that is not a semantic inspection.

## 6. Credential rotation recommendations

1. Confirm whether the historical live-format token was a real Paystack credential. If it was (or cannot be ruled out), **revoke/rotate it immediately** with the provider — it remains reachable in history despite removal at HEAD. (Paystack is no longer used, but a live restricted key should still be disabled.)
2. Have the owner review the historical `.paysplit-pgdata` blobs with GitHub secret scanning / `gitleaks` and rotate anything found (database credentials in particular).
3. History was **not** rewritten and no force-push was performed. If the owner decides a rewrite is necessary: use `git filter-repo` on a mirror clone (remove the token/data paths), expire reflogs, force-push all branches/tags, notify collaborators to re-clone, and rotate every credential that was ever in the removed blobs regardless — rewritten history must be treated as still compromised. This requires explicit owner approval as a separate exercise.

## 7. Security controls implemented in this pass

- Admin test pay-in disabled in production (Go + TS), gated before DB/provider access, with a Go unit test (`TestAdminTestPayInDisabledInProduction`).
- `/api/v1/admin/status` minimized (Go + TS).
- Go API security headers: added `Strict-Transport-Security` and `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`.
- Vercel CSP inline-script hash pin corrected.
- Fixed a pre-existing Go integration test whose KYC payload predated mandatory DOB validation (test now sends the handler's `dob` field; production validation unchanged).
- `.gitignore` hardened; `.env.example` cleaned and classified.

Pre-existing controls verified (not newly introduced): see §1 "Verified controls".

## 8. Documentation updated

- `README.md` — live URL, main features, production-vs-preview server distinction, env-configuration table, demo instructions (Monnify simulator + non-prod test pay-in), known limitations, Bun frozen-lockfile install, migrations `001–009`.
- `docs/architecture.md` — rewritten current-state architecture with Mermaid diagram, salary pipeline, and invariants.
- `docs/security.md` — rewritten to current controls, incl. limitations (rate limiter, audience, payload retention, test pay-in gate).
- `docs/financial-integrity.md` — rewritten: implemented pipeline separated from tested vs. sandbox-unverified status.
- `docs/completion-criteria.md` — status-label legend; migration range `001–009`; webhook-signature claim corrected for sandbox; test pay-in production gate noted; Docker verification checked with evidence; new BLOCKED items (Monnify BVN/NIN, Google sign-in browser verification, provider DOB).
- `docs/provider-integrations.md` — Clerk section corrected (Go JWKS verification + Google owner steps), Resend section corrected, Monnify eligibility/unresolved requirements documented.
- `docs/technical-audit.md` — labelled historical with pointers to current docs; stale rows annotated.
- `docs/tool-choices.md` — backend/auth/payments/email/hosting rows corrected to current state.
- `docs/go-backend-migration.md` — migrations `001–009`, Monnify adapter description corrected (no requery endpoint; sandbox signature behavior).
- This report (`docs/final-assessment-report.md`).

## 9. Tests executed and actual results (2026-12-15)

| Command | Result |
|---|---|
| `gofmt -l backend migrations/embed.go` | Clean (no output) |
| `go vet ./...` | Pass |
| `go test ./...` (no DB env; integration tests self-skip) | Pass (12 packages `ok`) |
| `go build ./...` | Pass |
| `TEST_DATABASE_URL=postgres://…@localhost:55433/paysplit_test go test ./backend/...` (Docker PostgreSQL 17) | **Pass — all packages**, incl. httpapi integration (ownership, KYC masking/encryption, provisioning, local auth). One pre-existing test payload was fixed (`dob` field) to reach its assertion; production validation unchanged. |
| `bun install --frozen-lockfile` | Pass (no changes) |
| `bun run lint` (`tsc --noEmit`) | Pass |
| `bun run test` (`tsx --test tests/*.test.ts`) | **19/19 pass** (financial integrity, cross-user isolation, webhook signature/idempotency/KYC-hold/reversal flows, allocation engine, PRD parity) |
| `bun run build` (`vite build`) | Pass |
| `docker build -t paysplit-api:ci .` | Pass |
| API container (production env, PostgreSQL 17): migrations + `GET /ready`, `GET /health` | Pass (`200`, `{"status":"ready"}`); container `HEALTHCHECK` = `healthy` |
| Worker container (`paysplit-api worker`) | Pass — logged `worker_started` and polled jobs |
| GitHub Actions | Not re-run from here; identical commands are defined in `.github/workflows/ci.yml` (gofmt/test/vet/build, Bun lint/test/build, Docker build) — owner to confirm green on push |

No test result above is claimed beyond what was executed in this session.

## 10. Deployment verification

- `vercel.json`: frontend service (Vite), Go `api` service, worker daemon (`paysplit-api worker`, 1× `iad1`), rewrites `/health`, `/ready`, `/api/*` → Go service, catch-all → frontend, edge CSP header. The repo-side defect found (CSP hash pin) is fixed in this pass.
- Production probes (unauthenticated, read-only): `GET /` → `200`; `GET /health` → `ok` with `monnifyConfigured/ninjaConfigured/resendConfigured: true`; `GET /ready` → `ready`; `GET /api/v1/auth/config` → `authMode: clerk`, `databaseMode: postgres`. The deployed build predates this pass's changes (test-payin gate, headers, CSP pin fix) — deploy by committing/pushing `main` and letting Vercel redeploy.
- **Not verifiable from the repository (owner confirmation required):** that the Vercel worker daemon is actually running (vs. merely configured), preview-deployment daemon behavior, and the full production env set in the Vercel dashboard (incl. swapping the Clerk `pk_test_` key for production keys, setting `CLERK_AUDIENCE`, `PAYSPLIT_DISABLE_INLINE_WORKER=true`, live Monnify base URL when going live). Background processing is therefore **PARTIAL**, not claimed production-verified.
- Graceful shutdown, startup migrations, `/health` + `/ready`, and the container `healthcheck` subcommand are implemented (verified locally via Docker, §9).

## 11. Remaining risks and BLOCKED items

- **BLOCKED — Monnify sandbox certification:** reserved-account BVN/NIN requirement unresolved; disbursement-verification endpoint unconfirmed; no end-to-end sandbox run (simulator deposit → webhook → split → beneficiary disbursement → reconciliation) has been executed with owner credentials. Live payouts must remain disabled until certified.
- **BLOCKED — Google sign-in:** Clerk Google connection enablement + browser verification is an owner dashboard action.
- **BLOCKED — Ninja sandbox certification:** direct NIN verification needs an owner-provisioned key with direct scope; sandbox certification pending. Provider DOB is **not implemented** (API returns none; never fabricated).
- **PARTIAL — Clerk production configuration:** live deployment currently presents a development (`pk_test_`) publishable key; switch to the production instance.
- **PARTIAL — platform hardening:** shared rate limiting, webhook-payload retention policy, and live daemon/env confirmation remain infra/owner items (§1, §10).
- **NOT STARTED — history rewrite:** deliberately not performed; requires separate owner approval (§6).

## 12. Manual actions required from the project owner

1. Review/commit the working-tree changes from this pass (they are **not committed**), push `main`, confirm GitHub Actions green and the Vercel deployment updated (health/config probes in §10).
2. In Vercel env: switch Clerk to the **production instance** (`pk_live_…` + matching secret/issuer/JWKS), set `CLERK_AUDIENCE`, confirm `PAYSPLIT_DISABLE_INLINE_WORKER=true`, `APP_ENV=production`, exact `CORS_ORIGIN`/`APP_URL`, live `NINJA_BASE_URL`.
3. Confirm in the Vercel dashboard that the **worker daemon** is running (not just configured) and that jobs are being processed; check daemon logs/quota (beta).
4. Confirm/rotate the historical live-format token (§5–6) and review historical `.paysplit-pgdata` blobs with secret scanning; rotate any real credential found. Decide on the stale `feat/ninja-kyc-provider` branch (delete or archive).
5. Provision Monnify **sandbox** credentials; resolve the BVN/NIN-on-reservation question with Monnify; run the simulator end-to-end demo (README § Demo instructions) and record evidence in `docs/completion-criteria.md` before enabling any live payout path.
6. Provision a Ninja sandbox key with direct NIN scope; certify direct verification; never enable liveness claims for the NIN path.
7. Enable Google sign-in in the Clerk Dashboard and verify the browser flow to `/dashboard`.
8. Set a webhook-payload retention policy and plan shared rate limiting before scaling beyond a single instance.

*No secrets are included in this report. Historical token values were classified by pattern/length only and never printed.*
