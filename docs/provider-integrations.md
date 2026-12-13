# Provider Integrations

## Ninja

The Go API starts Ninja's hosted NIN verification flow using server-only `NINJA_API_KEY` and `NINJA_FLOW_ID` credentials. `NINJA_BASE_URL` defaults to `https://api.sandbox.ninja.boucloud.io` outside production and `https://api.ninja.boucloud.io` in production. Configure a Ninja flow that is active, NIN-only, compares the business-supplied first and last names, and requires selfie and liveness checks. The provider flow is validated before a hosted link is created.

The API persists only Ninja's verification ID and the result status; the applicant enters their NIN and completes biometrics on Ninja's hosted page. The API validates the returned link host, polls the verification server-side when the user requests a status refresh, and only unlocks financial actions for an explicit `completed` / `verified` provider result. It does not expose the API key or store the hosted link token.

Ninja's official docs at `https://www.ninja.ng/docs/` could not be reached from this environment during implementation. The endpoint and response contract was based on a public, non-official integration example and must be confirmed against current Ninja documentation and a provider sandbox account before production use. Configure the production flow and verify link creation, return behavior, status outcomes, score semantics, and supported identity rules with Ninja before enabling real-user verification.

## Paystack

Legacy code supports a test-mode adapter and verifies webhook signatures over raw request bodies. A test key is enforced in production configuration. The existing transfer source is the provider's general `balance`, which must not be interpreted as segregated user funds. Paystack documentation pages could not be retrieved for independent verification in this audit (403). Do not enable live transfers until the funding, settlement, recipient, transfer-status, and reconciliation model is confirmed against official current documentation and tested with the provider.

No incoming payment or payout should be fabricated when credentials/capability are unavailable. A verified payment should be durably held if KYC is incomplete.

## Clerk

The frontend/legacy server includes Clerk dependencies, but the Go API has not yet implemented JWT/JWKS verification. Go protected routes must reject tokens until signature, issuer, configured audience, expiry, and authorization checks are implemented. Frontend-supplied user IDs are never identity proof.

## Resend

Resend is present in the legacy TypeScript implementation/dependencies. Go notification jobs and delivery are not implemented. Email failures must remain separate from financial transaction outcomes.

## Credentials and external tests

No sandbox credentials were available or tested. Store credentials only in deployment secret stores, never in the frontend or `.env.example`. Provider sandbox integration tests require owner-provisioned accounts and credentials.
