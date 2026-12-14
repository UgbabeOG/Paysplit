# Provider Integrations

## Ninja

Nigeria uses Ninja's direct identity verification endpoint, `POST /api/identity/identify`, with `idType: "nin"` and `mode: "verify"`. The server sends the user's 11-digit NIN and their PaySplit profile first and last names using the server-only Ninja Secret Key. It does not request lookup data, create hosted links, or perform selfie/liveness checks. The browser sends the NIN only to PaySplit's authenticated API; the Go/TypeScript server forwards it to Ninja and does not log or persist the raw value.

`NINJA_API_KEY` is the canonical Secret Key setting; `NINJA_API_SECRET_KEY` is accepted as an alias. `NINJA_BASE_URL` defaults to `https://api.sandbox.ninja.boucloud.io` outside production and `https://api.ninja.boucloud.io` in production. `NINJA_API_BASE_URL` is accepted as a base-URL alias. Production configuration requires the live URL. The account must have direct NIN verification access; Hosted KYC flow permissions do not necessarily grant or deny access to the direct identity endpoint.

The response is validated before use. `verified` results unlock financial actions, `review` results remain held for compliance review, and non-matches or missing/suspended identities are rejected. The database stores a masked NIN and optional HMAC fingerprint only; no NIN is returned in status APIs. International KYC remains a separate manual document-and-liveness path.

For local Go API development, copy `.env.example` to `.env` and set the Ninja Secret Key and matching sandbox base URL. Existing process environment variables take precedence over `.env`. In Vercel, configure the key and live base URL as server-side variables; never use a `VITE_` prefix for credentials. Do not configure `NINJA_FLOW_ID` for this direct-verification path. External sandbox certification is still pending: test the direct NIN endpoint with an owner-provisioned sandbox account before enabling production KYC. See the [Ninja API documentation](https://www.ninja.ng/docs/) and [Vercel setup](../README.md#deploy-frontend-and-go-api-on-vercel).

## Paystack

Legacy code supports a test-mode adapter and verifies webhook signatures over raw request bodies. A test key is enforced in production configuration. The existing transfer source is the provider's general `balance`, which must not be interpreted as segregated user funds. Paystack documentation pages could not be retrieved for independent verification in this audit (403). Do not enable live transfers until the funding, settlement, recipient, transfer-status, and reconciliation model is confirmed against official current documentation and tested with the provider.

No incoming payment or payout should be fabricated when credentials/capability are unavailable. A verified payment should be durably held if KYC is incomplete.

## Clerk

The frontend/legacy server includes Clerk dependencies, but the Go API has not yet implemented JWT/JWKS verification. Go protected routes must reject tokens until signature, issuer, configured audience, expiry, and authorization checks are implemented. Frontend-supplied user IDs are never identity proof.

## Resend

Resend is present in the legacy TypeScript implementation/dependencies. Go notification jobs and delivery are not implemented. Email failures must remain separate from financial transaction outcomes.

## Credentials and external tests

No provider credentials were used for this implementation change or tested against Ninja. Store credentials only in deployment secret stores, never in the frontend or `.env.example`. Provider sandbox integration tests require owner-provisioned accounts and credentials.
