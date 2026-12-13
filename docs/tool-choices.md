# Tool Choices

| Area | Selected | Rationale / status |
|---|---|---|
| Frontend | React, TypeScript, Vite | Existing UI and user experience are to be preserved; no rebuild planned. |
| Frontend package manager | Bun | The repository has `bun.lock`; CI uses frozen Bun installs for consistency. npm should not rewrite or replace that lockfile. |
| Backend | Go `net/http` and `ServeMux` | Standard library reduces dependencies and provides explicit HTTP behavior. Current Go API is only foundation/health; feature migration remains incomplete. Chi or another small router may be evaluated only if route needs justify it. |
| PostgreSQL | PostgreSQL + pgx/pgxpool | Production relational database, parameterized queries, transactions, and pool support; no local fallback in Go. |
| Migrations | golang-migrate | Embeddable migration source and explicit version tracking. Existing schema SQL is embedded; migration compatibility must be integration-tested against PostgreSQL. |
| Money | `int64` kobo + PostgreSQL `BIGINT` | Avoids binary floating-point currency calculations. |
| Logging | Go `log/slog` JSON handler | Structured standard-library logging without adding an external dependency. Sensitive request/provider data is excluded. |
| Authentication | Clerk intended | Existing project uses Clerk packages. Go JWT/JWKS validation is not yet implemented; no fake authentication fallback is acceptable. |
| KYC | Ninja hosted identity flow | Uses the official Hosted KYC API with server-side Secret Key auth, validated NIN/selfie/liveness flow, one-time hosted links, and server-side status polling; sandbox certification remains pending. |
| Payments | Paystack test mode only pending review | Existing adapter must not imply general provider balance is segregated. Official docs were inaccessible during audit; live payouts are blocked until validated. |
| Email | Resend intended | Existing dependency/legacy service; Go retryable notification worker is not implemented. |
| Hosting | Vercel frontend, Render-compatible Go container, Neon-compatible PostgreSQL | Matches frontend/API/database separation and affordable managed services. No deployment has been performed. |
| CI | GitHub Actions | Runs Go formatting/test/vet/build, Bun frontend checks, and Docker build without requiring production credentials. |
| Alternatives | Fiber/Gin; SQLc; hosted queues | Not selected for the initial Go slice to keep dependencies small. Revisit only when feature needs justify them; persistent PostgreSQL jobs are the intended direction. |
