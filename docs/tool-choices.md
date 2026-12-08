# PaySplit Tool Choices & Technical Rationale

Only tools, libraries, and services actually integrated into this codebase are documented below.

| Category | Tool Chosen | Why It Was Chosen |
| :--- | :--- | :--- |
| **Language & Runtime** | **TypeScript + Node.js 22 (`tsx`)** | Matches the existing repository toolchain in this container (where `go` is not installed), shares domain types cleanly between server and client, and provides strict compile-time safety (`tsc --noEmit`). |
| **Backend Framework** | **Express 4** | Lightweight, explicit HTTP routing with raw-body capture (`verify` hook) essential for cryptographic webhook HMAC signature verification, plus clean middleware composition for auth, CORS, and rate limiting. |
| **Frontend Framework** | **React 19 + Vite + Tailwind CSS v4** | Fast SPA bundling, component modularity, utility-first responsive layout, and zero-runtime CSS compilation. |
| **Routing & State** | **React Router + TanStack Query** | Declarative protected client-side routing across all 17 screens paired with declarative server-state caching, loading/error states, and automatic invalidation after financial mutations. |
| **Forms & Validation** | **React Hook Form + Zod** | Shared schema validation philosophy across frontend forms and Express API endpoints, ensuring invalid inputs are caught before hitting database transactions. |
| **Charts & Icons** | **Recharts + Lucide React** | Clean responsive SVG salary-cycle bar charts and allocation distribution pie charts without heavy canvas dependencies, paired with consistent stroke icons. |
| **Database** | **PostgreSQL (`pg` + `@electric-sql/pglite`)** | Relational integrity with `BIGINT` integer kobo, `UUID` primary keys, `CHECK` constraints, `UNIQUE` idempotency keys, and `FOR UPDATE` row locks. Uses `pg` Pool for Neon in production and embedded PostgreSQL 16 (`@electric-sql/pglite`) so identical SQL migrations run reliably in local preview and CI tests. |
| **Authentication** | **Clerk (`@clerk/backend`, `@clerk/clerk-react`)** | Managed registration, login, and JWKS/JWT verification with a built-in cryptographic `scrypt` + HS256 fallback so the app remains testable before Clerk secrets are provisioned. |
| **Nigerian KYC** | **Dojah Sandbox** | Official Nigerian BVN demographic matching, NIN + live selfie facial verification, and HMAC-SHA256 webhook callbacks. |
| **Payments** | **Paystack Test Mode** | Supports Nigerian Dedicated Virtual Accounts (`preferred_bank: "test-bank"`), NUBAN transfer recipients, test payouts, transaction/transfer verification, and HMAC-SHA512 webhooks behind a clean `PaymentProvider` interface. |
| **Transactional Email** | **Resend** | Simple server-side REST SDK for transactional welcome, KYC, and salary split alerts with non-blocking delivery logging. |
| **Testing** | **Node.js Test Runner (`node:test` via `tsx --test`)** | Zero-overhead native TypeScript test execution verifying allocation math, double-entry ledger balance, idempotency, retries, and API security against real PostgreSQL. |
| **Hosting Targets** | **Render (Docker) + Neon (PostgreSQL) + Vercel (optional SPA)** | Free-tier compatible architecture using standard `Dockerfile` health checks, pooled PostgreSQL, and environment-based configuration. |
