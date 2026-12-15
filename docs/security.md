# Security

Last reconciled against the current codebase (Go production API). Historical findings that predate the Go cutover are preserved in [technical-audit.md](./technical-audit.md) and labelled there.

## Implemented controls

### Authentication and authorization
- **Clerk user auth (Go):** RS256 pinned; signature verified against cached JWKS keys selected by `kid`; issuer must match exactly; `exp` is required and enforced; `nbf` is enforced when present; `aud` is enforced when `CLERK_AUDIENCE` is configured (**set `CLERK_AUDIENCE` in production** — tokens pass audience checks only when it is set). Handlers derive the internal user ID from the verified subject mapping; unknown subjects are never auto-fabricated on protected routes.
- **Local auth** (email/password) is development/test only; production requires Clerk plus an explicit `SESSION_SECRET` (≥32 chars). Passwords use `scrypt`; local session JWTs are checked against `token_version` for revocation.
- **Admin:** separate JWT role (`role: "admin"`), rejected on user routes (`403`) and required on `/api/v1/admin/*` (`401` otherwise). Production admin login is via the server-only `ADMIN_PASSCODE` env secret (≥32 chars); public bootstrap is disabled in production, and development bootstrap requires `DEV_ADMIN_BOOTSTRAP=true` with a non-production `APP_ENV`. `GET /api/v1/admin/status` intentionally returns only `{bootstrapped, configured}` booleans for the pre-login admin screen — no secret-presence details.
- **Ownership scoping:** all user queries filter by the authenticated internal user ID. Cross-user access tests exist in both suites (TypeScript: user B cannot delete user A's beneficiary, `404`; Go integration: ownership-scoped beneficiary/rule/KYC queries against PostgreSQL).

### API hardening
- Strict JSON decoding everywhere (`DisallowUnknownFields`, exactly one JSON object): default body cap 16 KiB, webhook cap 1 MiB, larger caps only for KYC document payloads via an explicit limit.
- CORS: exact single configured origin only; unknown/missing `Origin` is rejected on preflight.
- Response headers (Go API): `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `Strict-Transport-Security`, and `Content-Security-Policy: default-src 'none'` (API serves JSON only). Vercel additionally applies a restrictive CSP to the frontend.
- Server timeouts: read 15s, write 30s, idle 60s. All SQL is parameterized.
- **Rate limiting:** per-IP in-memory limiter on auth/webhook/admin-sensitive endpoints (`429`). **Limitation:** counters are per-instance and reset on restart — acceptable for the current single-service deployment, but a shared store (e.g. Redis/PostgreSQL-backed) is required before multi-instance scaling.
- Logging: `log/slog` JSON with method/path/status/duration only — no bodies, tokens, NIN/BVN, dates of birth, or provider payloads. Client error responses are generic messages/codes; internal errors are not returned.

### Payment webhook security
- Raw-body HMAC-SHA512 `monnify-signature` verification with constant-time comparison. Signatures are **required** against the live Monnify API; sandbox/localhost notifications may omit the header (Monnify does not sign sandbox events), but a present-but-invalid signature always fails closed (`401`).
- **No credit from payload trust:** every incoming payment is re-verified via `GET /api/v1/transactions/{reference}` (paid status, NGN, positive kobo amount, destination account == user's active reserved account, reserved-account channel) before recording.
- Deduplication: `webhook_events(provider, provider_event_id)` unique insert + `salary_cycles(user_id, provider_reference)` unique constraint; duplicate deliveries return `duplicate: true` without re-crediting. Failed-event retry claims are status-gated.
- Raw webhook payloads are retained in `webhook_events.payload` for audit/debugging — see retention limitation below.

### Financial integrity
- Integer kobo (`BIGINT`/`int64`) everywhere; balanced double-entry ledger postings in the same transaction as state changes; accounting identity enforced by `ReconcileUserBalances`.
- Idempotency keys on payment transactions and unique allocation constraints prevent double splits/payouts; uncertain transfers keep their provider reference and are reconciled before any retry (no blind re-send).
- Reversals are new compensating `reversal` ledger transactions; historical entries are never edited or deleted.
- KYC-incomplete funds are held (`received`) and cannot trigger disbursements (`403 KYC_NOT_VERIFIED` on processing, run-now, provisioning, and wallet withdrawals).

### KYC / PII
- NIN/BVN/document data: AES-256-GCM encrypted at rest (`nin_encrypted`, `bvn_encrypted`, `document_encrypted`), HMAC blind index for lookup (`nin_hash`/`bvn_hash`), masked values only in API responses (`nin_masked` etc.). Raw NIN is forwarded server-to-server to Ninja and never persisted or logged.
- Provider-returned DOB is never fabricated: `provider_dob` stays null and `dob_verification_status='not_returned'` because the Ninja direct NIN API returns no DOB. User-submitted DOB is validated (`YYYY-MM-DD`, real date, not future) and stored distinctly from provider verification state.
- The Ninja NIN path performs **no liveness check**; international KYC document/liveness remains a separate manual-review path. Do not claim liveness for Nigerian NIN verification.

### Admin test pay-in
- Requires admin auth, a KYC-verified target user, and an active collection account; every invocation is recorded in `admin_test_runs` with an `adm_payin_` synthetic reference and cannot itself call the provider.
- **Disabled in production:** both the Go API and the TypeScript preview server return `403 TEST_PAYIN_DISABLED` when `APP_ENV=production` / `NODE_ENV=production`. Use it only in local/staging environments for split-engine verification.

## Known limitations and residual risks
- Per-instance in-memory rate limiting (see above).
- `CLERK_AUDIENCE` unset ⇒ audience claim not enforced; set it in production.
- Webhook raw payload retention in `webhook_events.payload` — apply a retention/redaction policy before processing real personal data at scale.
- Monnify integration is **sandbox-implemented but not sandbox-verified**: current Monnify docs state reserved-account creation requires customer BVN/NIN (not yet sent by our client) and the disbursement-verification endpoint is unconfirmed, so live payout behavior remains unproven. Keep production payouts behind credential/config readiness and provider certification.
- Clerk must be a production instance in production (test publishable keys are for development only).
- Repository history contains older artifacts (removed PostgreSQL runtime data; one live-format test-token string in an old `config_test.go` visible only in history). History was **not** rewritten; the owner should confirm that token was a fixture and rotate/revoke any real credential it represented (see final assessment report).

## Operational requirements
- Inject secrets only via the hosting secret store; never commit `.env*` files (`.gitignore` covers `.env`, `.env.*` except `.env.example`/`.env.template`, keys/certs, local databases, and logs). `.env.example` contains names and placeholders only; backend secrets must never use a `VITE_` prefix.
- Use TLS everywhere, least-privilege database roles, backups, and a credential-rotation/incident process. Rotate any credential ever committed to Git.
