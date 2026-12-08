# PaySplit — Automated Nigerian Salary Allocation & Double-Entry Ledger

PaySplit is a full-stack Nigerian fintech application that automatically distributes incoming salaries across designated beneficiaries and savings wallets based on user-configured fixed and percentage allocation rules, backed by a double-entry integer-kobo PostgreSQL ledger and provider sandbox integrations.

> **Sandbox Notice:** All KYC checks and payment movements operate exclusively against provider sandbox/test environments (Dojah Sandbox and Paystack Test Mode). No real money is moved.

---

## Problem Statement

Salaried professionals often manually split monthly pay across family support, rent/utilities, and savings after payday—leading to missed obligations, inconsistent savings, and poor visibility into net discretionary funds. PaySplit automates this distribution deterministically upon verified salary arrival while enforcing Nigerian KYC compliance and strict double-entry accounting invariants.

---

## Key Features

1. **User Authentication, Country & Email Verification**: Clerk JWT verification (`@clerk/backend` + `@clerk/clerk-react`) with an automatic cryptographic `scrypt` + HS256 Bearer session fallback, country/phone profile setup, and 6-digit email verification codes.
2. **Nigeria & International KYC + Liveness Gate**: Nigerian NIN/BVN + live WebRTC selfie verification via Dojah Sandbox and International ID/passport + selfie submission, AES-256-GCM encryption at rest, masked UI/log display, and strict backend disbursement blocking until status reaches `verified`.
3. **Dedicated Collection Account (Paystack Test Mode)**: Assigns a dedicated NUBAN via Paystack (`preferred_bank: "test-bank"`), verifies inbound `charge.success` webhooks (`channel === 'dedicated_nuban'`) via HMAC-SHA512 + `GET /transaction/verify/:reference`, and provides copyable employer payroll details.
4. **Multi-Wallet Vaults & Verified Beneficiaries**: Create multiple internal wallets (with optional target amounts) and move eligible wallet funds back to the salary collection account; resolve and verify beneficiary NUBAN account names via Paystack; enforce a maximum of one split rule per destination (`409` + DB unique index).
5. **Deterministic Integer-Kobo Allocation Engine**: Supports fixed NGN amounts and basis-point percentages (`bps`), priority ordering (`priority ASC`), floor rounding (`Math.floor((gross * bps) / 10000)`), priority-ordered insufficient-funds skipping (`skipped_insufficient_funds`) while keeping lower-priority fundable rules active, and exact unallocated remainder retention.
6. **Double-Entry Financial Ledger & Idempotent Execution**: Immutable `ledger_transactions` and `ledger_entries` enforcing `SUM(debits) === SUM(credits)` inside PostgreSQL transactions, plus deduplicated `webhook_events`, per-allocation `idempotency_key`, manual `"Run Now"` execution without duplicates, and balanced reversal entries.
7. **Receipts, Statements, Notifications & Compliance Admin Portal**: Printable receipts, downloadable CSV & printable PDF statements, in-app + Resend email alerts, and an isolated `/admin` portal for KYC approvals, destination/split inspection, and sandbox test salary pay-ins for verified users.

---

## Technology Stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, React Router, TanStack Query, React Hook Form, Zod, Recharts, Lucide React
- **Backend**: Node.js 22, Express 4, TypeScript (`tsx`)
- **Database**: PostgreSQL (`pg` Pool for Neon/hosted PostgreSQL; `@electric-sql/pglite` embedded PostgreSQL 16 engine for zero-config local execution)
- **Integrations**: Clerk (Auth), Dojah Sandbox (KYC/Liveness), Paystack Test Mode (Dedicated Virtual Accounts & Transfers), Resend (Transactional Email)
- **Testing**: `node:test` (`tsx --test`) + `tsc --noEmit` + `vite build`

---

## Local Setup

### 1. Prerequisites
- Node.js 20+ (tested on Node v22)
- Optional for live sandbox testing: Clerk, Dojah Sandbox, Paystack Test Mode, Resend, and Neon PostgreSQL keys.

### 2. Environment Variables
Copy `.env.example` to `.env` and fill in your sandbox keys (never commit `.env`):
```bash
cp .env.example .env
```

### 3. Install Dependencies & Run
```bash
npm install
npm run dev
```
The Express + Vite server listens on `http://localhost:3000`. Database migrations in `migrations/001_initial_schema.sql` execute automatically on startup against `DATABASE_URL` (or embedded PGlite when `DATABASE_URL` is omitted).

### 4. Running Tests & Checks
```bash
npm test          # Allocation engine unit tests + PostgreSQL integration & security tests
npm run lint      # TypeScript strict type-checking (tsc --noEmit)
npm run build     # Production Vite frontend bundle
```

---

## Deployment Guide (Free-Tier Targets)

- **PostgreSQL (Neon)**: Create a free Neon project, copy the pooled connection string into `DATABASE_URL`.
- **Full-Stack / API (Render)**: Deploy using the included `Dockerfile` (`PORT=3000`, `NODE_ENV=production`, `npm start`). Configure all secret env vars (`DATABASE_URL`, `CLERK_SECRET_KEY`, `PAYSTACK_SECRET_KEY`, `DOJAH_APP_ID`, `DOJAH_SECRET_KEY`, `RESEND_API_KEY`, `KYC_ENCRYPTION_KEY`, `APP_URL`).
- **Frontend (Vercel, optional split)**: Deploy `dist/` from `npm run build` with `VITE_CLERK_PUBLISHABLE_KEY` if hosting the SPA separately from Render, and set `CORS_ORIGIN` on Render to the Vercel domain.
- **Webhooks**: Point Paystack webhook URL to `https://<your-backend-domain>/api/v1/webhooks/payments` and Dojah webhook URL to `https://<your-backend-domain>/api/v1/webhooks/kyc`.
- **Free-Tier Hosting Limitation**: Free Render web services sleep after 15 minutes of inactivity. Persistent `processing_jobs` records allow safe re-triggering via manual UI retry or external cron pings to `/health` without risking duplicate payouts.

---

## Known Limitations & Design Notes

1. **Figma Link Access**: The supplied Figma design URL returned HTTP 403 CloudFront in this environment; visual parity against the Figma frames should be reviewed once design screenshots are shared.
2. **Backend Runtime Adaptation**: The workspace runtime environment runs Node.js/TypeScript/Express on port 3000 without a Go compiler installed; the backend was built cleanly in modular TypeScript (`src/server/`) with PostgreSQL SQL migrations so it compiles, runs live, and executes automated tests in this environment.
3. **External Sandbox Credentials**: Live Paystack DVA assignment, Paystack transfers, Dojah KYC checks, and Resend email delivery require configuring sandbox keys in `.env`. When absent, provider adapters throw explicit `503 PROVIDER_CREDENTIALS_MISSING` errors rather than fabricating responses.

---

## Documentation Index
- `docs/architecture.md` — System components, ledger flow, and automatic/manual split pipeline
- `docs/database-design.md` — Normalized schema, constraints, and double-entry model
- `docs/api-documentation.md` — REST API endpoints and webhook contracts
- `docs/security.md` — Threat model, encryption, masking, auth, and idempotency controls
- `docs/tool-choices.md` — Detailed rationale for every language, library, provider, and host
- `docs/implementation-plan.md` & `docs/progress.md` — Phased execution plan and status
