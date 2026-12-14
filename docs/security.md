# Security

## Implemented foundation

- Go startup requires an explicit `DATABASE_URL`; it has no in-memory or local-database production fallback.
- Clerk JWT validation in Go pins RS256, verifies the signature against cached JWKS keys, and checks issuer, configured audience, expiration, and not-before. User-specific handlers derive the internal user ID from the verified subject mapping.
- Local password authentication is limited to development and test. Production requires Clerk authentication and an explicitly configured `SESSION_SECRET` of at least 32 characters for server-side session signing; it never generates a production fallback.
- CORS accepts the configured origin only; HTTP responses include `nosniff`, frame denial, referrer, and no-store headers.
- Vercel applies a Content Security Policy to frontend and API routes, allowing only same-origin resources plus the documented Clerk and Google Fonts origins; the inline theme bootstrap is pinned by its SHA-256 hash.
- Go HTTP logs contain method, path, status, and duration, not request bodies, tokens, or provider payloads.
- Production configuration requires provider/auth/encryption/admin settings, insists on a strong admin passcode, and locks Paystack to test-mode keys while transfer safety is unresolved.
- Nigerian NINs are submitted through PaySplit's authenticated API and forwarded server-to-server to Ninja for direct identity verification; PaySplit persists only a masked value and optional HMAC fingerprint, and does not collect liveness for this path. International KYC retains its document/liveness flow. Public production admin bootstrap is disabled.

## Not yet implemented in Go

- Clerk user provisioning and initial internal user mapping. The API does not fabricate a user if a verified Clerk subject is unknown.
- Admin roles and authorization, and audit enforcement.
- Endpoint-specific rate limits or shared rate-limit storage.
- KYC data encryption, HMAC fingerprints, masking, and KYC state machine.
- Signed webhook verification, persistent event ingestion, ledger, transfer idempotency, job workers, and reconciliation.
- OpenAPI contracts and remaining product APIs.

Only the implemented Go profile, salary profile, and allocation-read/preview routes are protected today. Do not claim full authentication parity, user isolation across all existing features, or financial authorization is complete until the remaining routes are migrated and tested. Keep all secrets server-side; `.env.example` contains placeholders only.

## Operational requirements

- Configure production secret stores; do not use committed `.env` files.
- Use Clerk production-instance keys and configure the required KYC provider credentials before enabling production onboarding or financial workflows.
- Rotate credentials if repository history or the tracked database artifacts are found to contain them. The initial local scan was not sufficient to rule this out.
- Remove tracked database artifacts from the Git index and assess historical exposure. Do not rewrite shared history without authorization.
- Use TLS, restrictive database roles/network rules, backups, audit retention, monitoring, and an incident/rotation process before deployment.
