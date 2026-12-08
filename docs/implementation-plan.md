# PaySplit Implementation Plan

## 1. Repository & Environment Assessment
- **Existing Workspace**: Node.js v22 + Vite + React 19 + TypeScript + Tailwind CSS v4 + Express (`tsx`).
- **Environment Constraints**:
  - `go` and local `psql` are not installed in the container; the live applet runtime serves Express + Vite on port 3000.
  - Per Section 4 (*"Use the following stack unless an existing working implementation makes a change necessary"*), the live backend is implemented in **TypeScript + Express** (`server.ts`, `src/server/`) backed by **PostgreSQL** (`pg` Pool for Neon/hosted PostgreSQL via `DATABASE_URL`, with `@electric-sql/pglite` embedded PostgreSQL 16 engine for zero-config preview/test execution using the exact same SQL migrations).
  - **Figma Access**: The supplied Figma URL (`https://www.figma.com/design/lvhOGOmnrBQYJDRNdbIP9/PaySplit`) returned HTTP 403 CloudFront from this environment. Visual parity cannot be verified against Figma without exported screenshots; the UI is built with a clean institutional fintech aesthetic pending user screenshot review.
  - **Provider Credentials**: No `CLERK_*`, `DOJAH_*`, `PAYSTACK_*`, `RESEND_*`, or `DATABASE_URL` secrets are currently set in environment variables. Real provider adapters are implemented and fail explicitly with clear configuration guidance when credentials are absent—never fabricating fake provider approvals or transfers.

## 2. Architecture & Phased Execution
- **Phase 1 — Foundation & Schema**:
  - Normalized PostgreSQL schema (`migrations/001_initial_schema.sql`) covering `users`, `salary_profiles`, `collection_accounts`, `kyc_records`, `beneficiaries`, `savings_wallets`, `allocation_rules`, `salary_cycles`, `allocations`, `financial_accounts`, `ledger_transactions`, `ledger_entries`, `payment_transactions`, `transfer_recipients`, `webhook_events`, `notifications`, `audit_logs`, and `processing_jobs`.
  - Integer kobo (`BIGINT`) for all monetary amounts; strict non-negative and ownership constraints.
- **Phase 2 — Core Financial Domain & Idempotency**:
  - Double-entry ledger service enforcing `SUM(debits) === SUM(credits)` inside ACID SQL transactions.
  - Deterministic integer-arithmetic allocation engine (percentage in basis points `bps` with floor rounding, priority ordering, and exact remainder accounting).
  - Idempotent salary cycle & transfer state machine (`received -> processing -> completed | partially_completed | failed`).
- **Phase 3 — External Provider Adapters**:
  - **Clerk**: JWT verification via `@clerk/backend` (with secure local scrypt + signed Bearer fallback when Clerk keys are not yet configured).
  - **Dojah Sandbox**: NIN lookup (`GET /api/v1/kyc/nin`), BVN validation (`GET /api/v1/kyc/bvn`), NIN+Selfie verification (`POST /api/v1/kyc/nin/verify`), HMAC-SHA256 webhook verification, AES-256-GCM encryption at rest, and strict backend disbursement gate (`kyc_status === 'verified'`).
  - **Paystack Test Mode**: Dedicated Virtual Account assignment (`POST /dedicated_account/assign` with `preferred_bank: "test-bank"`), transaction verification (`GET /transaction/verify/:reference`), transfer recipients (`POST /transferrecipient`), transfers (`POST /transfer`), transfer verification (`GET /transfer/verify/:reference`), and HMAC-SHA512 webhook verification.
  - **Resend**: Transactional email notifications persisted in `notifications` with non-blocking delivery.
- **Phase 4 — REST API & Security**:
  - Full `/api/v1/*` REST endpoints with Zod validation, rate limiting on sensitive routes, CORS allowlist, structured logging with PII/credential redaction, and graceful shutdown.
- **Phase 5 — Frontend Application**:
  - All 17 screens built with React Router, TanStack Query, React Hook Form + Zod, Recharts, and Lucide React.
- **Phase 6 — Automated Tests, Docs & Deployment Config**:
  - Comprehensive unit & integration tests covering allocation math, ledger balance equality, idempotency, webhook signature validation, KYC enforcement, and cross-user isolation.
  - Production `Dockerfile`, `.env.example`, deployment docs (Vercel / Render / Neon), `README.md`, and `docs/*`.
