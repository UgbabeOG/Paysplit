# PaySplit Completion & Release Readiness Criteria

This document defines the verifiable acceptance gates required to declare the **PaySplit** project—including its React/TypeScript frontend, **Go API backend (`backend/`)**, PostgreSQL schema (`migrations/`), and compliance/operations workflows—feature-complete and ready for submission or production cutover.

**Status labels used below:** `[x]` = implemented **and** covered by the automated suites named in §4 (unit/integration), unless an item explicitly says otherwise. Provider-facing behavior is only marked complete where the code path exists; sandbox/production verification against live providers is tracked separately in §4 ("Provider Sandbox Certification") and remains **pending** — a checked box does not mean a provider integration was exercised with real credentials. Items explicitly labelled *Blocked* / *Not implemented* require owner/provider action.

---

## 1. Functional Product Requirements (PRD Parity)

### 1.1 Onboarding, Email Verification & KYC Eligibility
- [x] **Registration & Email Verification:** Users register with email validation, country code, and password (`scrypt` / `Argon2id` verification support), access the dashboard post-registration, and receive clear prompts to complete email verification, profile setup, KYC, and salary account provisioning.
- [x] **Verification Lifecycle & Routing:** Supports all 7 compliance statuses (`unverified`, `in_progress`, `pending`, `requires_review`, `verified`, `rejected`, `reverification_required`) with direct Nigerian NIN/name verification via Ninja (no liveness) and International KYC document + liveness paths, surfacing provider result codes (`providerCode`) and rejection/action notes.
- [x] **Strict Financial Gating:** Backend enforces `403 KYC_NOT_VERIFIED` across DVA provisioning, manual **Run Now** split execution, salary cycle processing, failed-transfer reversal, and Wallet-to-salary movements until KYC status is `verified`. Incoming payments received prior to KYC approval are held durably (`received`) without dropping or auto-splitting.

### 1.2 Virtual Salary Account & Expected Monthly Salary Date
- [x] **Dedicated Virtual Account (DVA) Provisioning:** Verified users can provision a Monnify reserved collection account, view/copy account details, and trigger account requery or reference verification. *(Implemented against Monnify's documented sandbox API shapes; live sandbox provisioning is **not yet verified** — see §4 provider certification and the BVN/NIN item below.)*
- [x] **Duplicate Webhook Protection:** Payment webhook processing verifies HMAC-SHA512 on the raw request body, persists deduplicated events in `webhook_events(provider, provider_event_id)`, and rejects duplicate incoming salary credits via `salary_cycles(user_id, provider_reference)`.
- [x] **Expected Salary Date Behavior:** Supports days `1–31` with month-end clamping (`28/29/30/31`). Expected dates drive informational schedule metadata and payday reminders only—never triggering automatic splits without confirmed incoming funds.

### 1.3 Wallets, Beneficiaries & Destination Controls
- [x] **Internal Wallets:** Supports all 8 categories (`Savings`, `Emergency`, `Rent`, `Bills`, `Education`, `Travel`, `Investment`, `Other`), accent colors (`green`, `coral`, `purple`, `blue`), and optional goal targets (`targetKobo >= 0`).
- [x] **External Beneficiaries:** Supports categories (`Family`, `Personal`, `Rent`, `Utilities`, `Education`, `Bills`, `Friends`, `Business`, `Other`), server-side Monnify bank lookup & NUBAN account resolution (`isVerified`), and masked inspection in admin views.
- [x] **One-Rule-Per-Destination & Safe Deletion:** PostgreSQL unique partial indexes (`idx_unique_rule_per_beneficiary`, `idx_unique_rule_per_wallet`) and HTTP handlers return `409 RULE_ALREADY_EXISTS` with `existingRuleId` to redirect reconfiguration. Deleting a funded wallet returns `409 WALLET_HAS_BALANCE`; deleting an active destination linked to a rule returns `409 DESTINATION_IN_USE` unless explicitly confirmed (`?force=true`).
- [x] **Wallet-to-Salary Movements:** Supports preview (`GET`/`POST /api/v1/wallets/:id/withdraw-preview`) and atomic idempotent transfers (`POST /api/v1/wallets/:id/withdraw`) returning net funds to the collection account inside balanced double-entry ledger transactions.

### 1.4 Split Rules & Integer-Kobo Execution Engine
- [x] **Rule Calculation & Ordering:** Fixed-amount and percentage rules operate strictly in `int64` kobo (`1 NGN = 100 kobo`). Active percentage rules are validated at creation/update not to exceed `10000 bps` (`100%`) combined; priority ordering enforces ascending `1–10` with earlier `created_at` (and `id`) tie-breakers.
- [x] **Percentage Base & Insufficient-Funds Skipping:** Percentage allocations are computed against the **original confirmed gross salary base**, not remaining balance after earlier rules. Unfundable fixed-amount rules are skipped intact (`skipped_insufficient_funds`, no partial fulfillment) with explicit `skipReason`, allowing remaining lower-priority rules to continue evaluating. Unallocated remainder stays in the `collection` ledger account.
- [x] **Automatic, Manual "Run Now" & Safe Retries:** Confirmed salary webhooks enqueue/run automatic splits when `autoSplitEnabled` is on and KYC is verified; manual **Run Now** uses cycle row locks (`FOR UPDATE`) and unique allocation/transaction constraints (`allocations(salary_cycle_id, allocation_rule_id)`, `payment_transactions(idempotency_key)`) so funds cannot be double-split.
- [x] **Cycle Outcomes:** Cycles accurately reflect `received`, `processing`, `completed` (Successful), `partially_completed` (Partially Completed), and `failed`.

### 1.5 Dashboard, Records, Receipts, Statements & Theme
- [x] **Dashboard Metrics & Visual System:** Displays reconciled salary collection balance, period salary received, total allocated, total wallet balance, remaining balance, expected dates, recent cycles/transactions, and global light/dark theme switching via CSS variables aligned with `docs/design/`.
- [x] **Filtered History, Receipts & Statements:** Full filtering (`q`, `scope`, `status`, `txType`, `from`, `to`), printable/downloadable JSON & PDF transaction receipts, and ledger-reconciled JSON / CSV / PDF account statements.

### 1.6 Isolated Compliance Admin Console
- [x] **Separate Admin Authentication:** Admin JWTs (`role: "admin"`) are strictly isolated from user endpoints (`403` on user routes, `401` for user JWTs on admin routes) with support for `ADMIN_PASSCODE` or bootstrapped `admin_accounts`, password reset, logout session revocation (`token_version`), and self-service profile updates.
- [x] **Operations, Test Pay-Ins & Auditability:** Admin overview KPIs, searchable user directory with explicit `isEligibleForTestPayin` flags, masked user detail inspection, compliance KYC status transitions, auditable `test-payin` execution exercising the full incoming salary + split pipeline, and `admin_test_runs` + `audit_logs` records. *(Test pay-in is disabled in production — `403 TEST_PAYIN_DISABLED` in both Go and TS servers; local/staging only.)*

---

## 2. Go Backend Migration Parity (`backend/`)

- [x] **Complete Route & Contract Parity:** Every endpoint defined in `docs/api-documentation.md` (health/readiness, local auth + Clerk RS256 JWKS auth, profile/notifications/audit, salary profile & Monnify DVA, Nigeria/Intl KYC & Ninja status refresh, banks & beneficiaries, multi-wallets & legacy `/savings` aliases, split rules & `run-now`, salary cycles/transactions/receipts/CSV/PDF statements, and admin portal) is implemented in `backend/internal/httpapi/`.
- [x] **SQL Schema Parity (`migrations/001`–`009`):** All Go SQL queries match PostgreSQL table names, column names, and `CHECK` constraints (`006_go_runtime_parity.up.sql` adds `users.role`, `auth_tokens`, `admin_test_runs`, and extended beneficiary categories; worker queries match `next_run_at` and `status = 'running'`).
- [x] **Concurrent Worker Parity:** `backend/internal/worker` executes `FOR UPDATE SKIP LOCKED` job claims, stale 2-minute lease recovery, exponential backoff retries, uncertain Monnify transfer reconciliation (`unknown`, `processing`, `reconciliation_required`), and informational payday reminders.
- [x] **Pure-Go PDF & Notification Parity:** `backend/internal/pdf` generates downloadable PDF receipts and account statements directly in Go; `backend/internal/notifications` dispatches Resend emails when configured and records in-app notifications safely otherwise.
- [x] **Container Parity:** Root `Dockerfile` builds `golang:1.26-alpine` (matching `go.mod`) into a non-root `distroless` image (`PORT=8080`, `HEALTHCHECK` calling `/app/paysplit-api healthcheck`).
- [x] **Go Cutover Verification Against Live PostgreSQL (2026-12-11):** Built binary (`go build ./backend/cmd/api`) ran against a standalone PostgreSQL 17.12 instance; migrations `001`–`006` applied by the binary (migrations `007`–`009` added since) and `GET /ready` returned `200 {"status":"ready"}`. API smoke flows exercised end-to-end against the Go server: register → sandbox email verification → login → `GET /me`, salary profile update, wallets list, savings-rule creation, allocation preview, dashboard, transactions, JSON/CSV/PDF statements, admin bootstrap + login + KYC approval. Go-specific behaviors confirmed: beneficiary creation fails closed (`503`) without Monnify config (no TS-style sandbox fallback); DVA provisioning gates `403` pre-email / `403 KYC_NOT_VERIFIED` pre-KYC / `503 PROVIDER_CREDENTIALS_MISSING` without credentials; KYC initiate returns `503` when secure storage is unconfigured and never marks users verified; Monnify webhook returns `503` (fail-closed) when the provider is unconfigured; admin JWT on user routes returns `403` per §1.6. UI wiring verified: Vite served with `VITE_API_BASE_URL` pointing at the Go API (env injected into `src/lib/api.ts`, index `200`) and the Go server answered CORS preflight `204` for the Vite origin.
- [ ] **Interactive Browser Cutover Smoke:** Repeat the §2 flows through a real browser session (register → verify → dashboard → beneficiaries/rules) against the Go API before production cutover — API-level and wiring checks above do not substitute for interactive UI verification.
- [x] **Docker Runtime Verification (2026-12-15):** Built the root `Dockerfile` (`docker build -t paysplit-api:ci .`), ran the API container against PostgreSQL 17 with production-mode env: embedded migrations `001`–`009` applied at startup, `GET /ready` and `GET /health` returned `200`, container `HEALTHCHECK` reported `healthy`, and the `worker` subcommand started polling (`worker_started`). The full Go PostgreSQL integration suite (below) also passed against the same disposable PostgreSQL.

---

## 3. Financial Integrity & Security Gates

- [x] **Double-Entry Accounting Equation:** Balanced `ledger_entries` (`SUM(debit) == SUM(credit)` per transaction) and accounting identity verified in `ledger.ReconcileUserBalances` (`collection + savings + allocation_clearing + external_disbursement == external_funding`).
- [x] **Zero-Floating-Point Money Math:** All amounts across database columns (`BIGINT`), Go (`int64`), TypeScript, and PDF/CSV formatters execute in integer kobo.
- [x] **Cryptographic Hygiene:**
  - PII encrypted at rest via AES-256-GCM (`internal/kyc`) with keyed HMAC-SHA256 blind indexes and masked API outputs.
  - Passwords hashed and verified via `scrypt` (`Go`) and `Argon2id`/`scrypt` (`Node`), verified with constant-time comparisons; JWT sessions checked against `token_version` on every request for instant revocation.
  - Monnify webhooks fail closed on invalid signatures (`monnify-signature` SHA-512) using raw request bytes. Signatures are required against the live API; sandbox/localhost notifications may omit them (Monnify does not sign sandbox events), but every credit is still independently re-verified through the Monnify transactions API before recording.
  - Unknown JSON fields rejected on mutation payloads (`DisallowUnknownFields`), strict CORS allowlisting, security headers (`nosniff`, `DENY`, `no-referrer`, `no-store`), and rate limiting (`429`) on auth/webhook endpoints.

---

## 4. Automated Verification & Build Gates

All checks below must pass without error before submission or cutover:

- [x] `gofmt -l backend migrations/embed.go` produces zero diff.
- [x] `go test ./...` passes all unit packages (`allocations`, `auth`, `config`, `httpapi`, `kyc`, `ledger`, `providers/ninja`, `providers/monnify`).
- [x] `go vet ./...` and `go build ./backend/cmd/api` succeed cleanly.
- [x] `npm test` (TypeScript/Express + financial integrity + Ninja provider tests) passes.
- [x] Frontend build (`npm run build` / `compile_applet`) and static lint (`npm run lint` / `lint_applet`) succeed cleanly.
- [x] **Full PostgreSQL Integration Suite (2026-12-11):** `TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/paysplit_test go test ./backend/...` against a disposable live PostgreSQL 17.12 database — all packages pass, including `httpapi` integration tests (Clerk provisioning collisions, beneficiary/rule ownership and allocation limits, KYC encrypted/masked PII storage and fail-closed behavior without a verified provider, webhook/rate-limiter fail-closed, typed-nil provider clients not reported configured, and the local register → login → `/me` flow). Re-run 2026-12-15 against Docker PostgreSQL 17 (`TEST_DATABASE_URL=... go test ./backend/...`): all packages pass.
- [ ] **Provider Sandbox Certification & Cutover Sign-off:** Supply test credentials (`MONNIFY_API_KEY`/`MONNIFY_SECRET_KEY`/`MONNIFY_CONTRACT_CODE` (Monnify sandbox), `NINJA_API_KEY`, `RESEND_API_KEY`) to verify external reserved-account assignment, bank-transfer verification/reconciliation, direct Ninja NIN verification, and email delivery before enabling production payouts. Provider certification remains pending owner-provisioned sandbox accounts and confirmation against current provider documentation.
- [ ] **Monnify Reserved-Account BVN/NIN Requirement (Blocked):** Current Monnify documentation states BVN or NIN must be supplied when reserving an account; the client does not send either yet. Confirm sandbox/contract behavior with the provider and implement if required before provisioning can be certified.
- [ ] **Google Sign-In via Clerk (Blocked — owner dashboard action):** Enable the Google connection in the Clerk Dashboard and verify the full browser sign-in → dashboard flow; do not substitute the local-auth path as evidence.
- [ ] **Provider DOB Verification (Not implemented — blocked by provider):** The Ninja direct NIN API returns no date of birth, so `provider_dob` remains null and `dob_verification_status='not_returned'`. Never fabricate a DOB match from user-submitted data.
