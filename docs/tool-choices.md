# Tool Choices

| Area | Selected | Rationale / status |
|---|---|---|
| Frontend | React, TypeScript, Vite | Existing UI and user experience are to be preserved; no rebuild planned. |
| Frontend package manager | Bun | The repository has `bun.lock`; CI uses frozen Bun installs for consistency. npm should not rewrite or replace that lockfile. |
| Backend | Go `net/http` and `ServeMux` | Standard library reduces dependencies and provides explicit HTTP behavior. The Go API is the production backend (all `/api/v1/*` routes); the TypeScript server is retained only as a local preview and test harness. |
| PostgreSQL | PostgreSQL + pgx/pgxpool | Production relational database, parameterized queries, transactions, and pool support; no local fallback in Go. |
| Migrations | golang-migrate | Embeddable migration source and explicit version tracking. Existing schema SQL is embedded; migration compatibility must be integration-tested against PostgreSQL. |
| Money | `int64` kobo + PostgreSQL `BIGINT` | Avoids binary floating-point currency calculations. |
| Logging | Go `log/slog` JSON handler | Structured standard-library logging without adding an external dependency. Sensitive request/provider data is excluded. |
| Authentication | Clerk (production), local auth (dev/test) | Go verifies Clerk RS256 JWTs against JWKS (issuer/expiry/not-before enforced; audience when `CLERK_AUDIENCE` is set). No fake authentication fallback is acceptable in production. |
| KYC | Ninja direct identity verification | Uses the server-only Secret Key to verify NIN and profile names directly; no Nigerian liveness check; sandbox certification remains pending. |
| Payments | Monnify (sandbox default) | Reserved accounts, name enquiry, transaction verification, disbursements with reference-based reconciliation. Sandbox end-to-end remains unverified; the documented BVN/NIN-on-reservation requirement is unresolved, and live payouts stay gated until provider certification. |
| Email | Resend | Go notifications dispatch via Resend when `RESEND_API_KEY` is configured and always persist in-app notifications; email failures never affect financial outcomes. |
| Hosting | Vercel (frontend + Go API services + worker daemon), managed PostgreSQL via `DATABASE_URL` | `vercel.json` routes `/api/*` to the Go service and runs `paysplit-api worker` as a daemon; the root `Dockerfile` builds the same binary for container deployments. Live daemon status must be confirmed in the Vercel dashboard by the owner. |
| CI | GitHub Actions | Runs Go formatting/test/vet/build, Bun frontend checks, and Docker build without requiring production credentials. |
| Alternatives | Fiber/Gin; SQLc; hosted queues | Not selected for the initial Go slice to keep dependencies small. Revisit only when feature needs justify them; persistent PostgreSQL jobs are the intended direction. |
