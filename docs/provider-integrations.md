# Provider Integrations

## Ninja

Nigeria uses Ninja's direct identity verification endpoint, `POST /api/identity/identify`, with `idType: "nin"` and `mode: "verify"`. The server sends the user's 11-digit NIN and their PaySplit profile first and last names using the server-only Ninja Secret Key. It does not request lookup data, create hosted links, or perform selfie/liveness checks. The browser sends the NIN only to PaySplit's authenticated API; the Go/TypeScript server forwards it to Ninja and does not log or persist the raw value.

`NINJA_API_KEY` is the canonical Secret Key setting; `NINJA_API_SECRET_KEY` is accepted as an alias. `NINJA_BASE_URL` defaults to `https://api.sandbox.ninja.boucloud.io` outside production and `https://api.ninja.boucloud.io` in production. `NINJA_API_BASE_URL` is accepted as a base-URL alias. Production configuration requires the live URL. The account must have direct NIN verification access; Hosted KYC flow permissions do not necessarily grant or deny access to the direct identity endpoint.

The response is validated before use. `verified` results unlock financial actions, `review` results remain held for compliance review, and non-matches or missing/suspended identities are rejected. The database stores a masked NIN and optional HMAC fingerprint only; no NIN is returned in status APIs. International KYC remains a separate manual document-and-liveness path.

For local Go API development, copy `.env.example` to `.env` and set the Ninja Secret Key and matching sandbox base URL. Existing process environment variables take precedence over `.env`. In Vercel, configure the key and live base URL as server-side variables; never use a `VITE_` prefix for credentials. Do not configure `NINJA_FLOW_ID` for this direct-verification path. External sandbox certification is still pending: test the direct NIN endpoint with an owner-provisioned sandbox account before enabling production KYC. See the [Ninja API documentation](https://www.ninja.ng/docs/) and [Vercel setup](../README.md#deploy-frontend-and-go-api-on-vercel).

## Monnify

The Go and TypeScript APIs use Monnify Reserved Accounts and Disbursements (`MONNIFY_API_KEY`, `MONNIFY_SECRET_KEY`, `MONNIFY_CONTRACT_CODE`; sandbox base URL `https://sandbox.monnify.com` by default). Provisioning a salary collection account creates or reuses a reserved account number (NUBAN) under the configured contract code, keyed by a stable per-user account reference so retries never create duplicate reservations.

Incoming `SUCCESSFUL_TRANSACTION` webhooks (`POST /api/v1/webhooks/monnify`) are authenticated with an HMAC-SHA512 `monnify-signature` over the raw request body whenever a signature is present (required against the live API; sandbox notifications may omit it), then the transaction is independently re-verified through the Monnify API and matched to the user's active NGN collection account before recording a salary cycle. Direct transaction-reference verification follows the same NGN, reserved-account channel, and account-matching checks. Webhook event IDs and provider references are persisted with unique constraints to make retries idempotent.

Beneficiary names are resolved through Monnify name enquiry before a recipient is stored and again immediately before disbursement. Disbursements are initiated via `POST /api/v2/disbursements/single` and reconciled by reference; pending states such as `PENDING_AUTHORIZATION` stay pending rather than being treated as failures. Do not enable live transfers until the funding, settlement, recipient, transfer-status, and reconciliation model is confirmed against official current documentation and tested with the provider. Production end-to-end verification requires an authenticated, email-verified, KYC-approved test user; never bypass these gates or fabricate a successful payment.

**Eligibility / unresolved provider requirements (as of this writing):** current Monnify documentation states that a customer's BVN or NIN must be supplied when creating a reserved account; PaySplit does not send BVN/NIN yet, so sandbox provisioning certification is blocked until the provider confirms sandbox contract behavior or the client is extended. The disbursement-verification endpoint used for reconciliation is likewise unconfirmed against the live API — errors propagate and transfers remain in reconciling states rather than being marked failed. Sandbox deposits are simulated with the Monnify Bank Simulator (real transfers do not post in sandbox); see "Demo instructions" in [README.md](../README.md).

No incoming payment or payout should be fabricated when credentials/capability are unavailable. A verified payment should be durably held if KYC is incomplete.

## Clerk

The Go API verifies Clerk session JWTs (RS256 against JWKS, issuer/expiry/not-before enforced; audience enforced when `CLERK_AUDIENCE` is set — set it in production). Configuration: `CLERK_SECRET_KEY`, `CLERK_ISSUER`, `CLERK_JWKS_URL`, `CLERK_AUDIENCE` (server-only), and the frontend-safe `VITE_CLERK_PUBLISHABLE_KEY`. Unknown verified subjects are provisioned transactionally (internal user, KYC record, salary profile, default wallet, ledger accounts) only on the profile-sync path; frontend-supplied user IDs are never identity proof.

**Google sign-in (owner action, not yet browser-verified):** enable the Google connection under Clerk Dashboard → SSO connections (or User authentication → Social connections), ensure the production Clerk instance is used (not a `pk_test_` development instance), and confirm the redirect/fallback URLs (`/dashboard`, `/onboarding`) are allowed for the production origin. Record the browser verification result in [completion-criteria.md](./completion-criteria.md); until then Google sign-in is *Blocked*, not complete.

## Resend

The Go notifications service sends transactional email via Resend when `RESEND_API_KEY` is configured (`RESEND_FROM_EMAIL` optional sender override) and always persists in-app notifications. Email failures are recorded separately and never change financial transaction outcomes. Verify a sandbox/test send with an owner-provisioned key before production reliance.

## Credentials and external tests

No provider credentials were used for this implementation change or tested against Ninja. Store credentials only in deployment secret stores, never in the frontend or `.env.example`. Provider sandbox integration tests require owner-provisioned accounts and credentials.
