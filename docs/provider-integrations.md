# Provider Integrations

## Dojah

The legacy TypeScript Dojah adapter is configured for the sandbox and no longer treats a long Base64 image as successful verification. Its BVN selfie flow uses the documented `POST /api/v1/kyc/bvn/verify` route; NIN selfie verification uses the documented `POST /api/v1/kyc/nin/verify` route. Required result fields must be explicit and malformed status responses fail as provider errors. Secrets and identity payloads must not be logged.

This does not establish a complete, production-grade Go KYC workflow. Provider sandbox credentials and end-to-end tests are unavailable. Confirm request/response semantics, review thresholds, supported liveness capabilities, and current API documentation with Dojah before enabling real-user verification. Unsupported checks must remain blocked or review-required.

## Paystack

Legacy code supports a test-mode adapter and verifies webhook signatures over raw request bodies. A test key is enforced in production configuration. The existing transfer source is the provider's general `balance`, which must not be interpreted as segregated user funds. Paystack documentation pages could not be retrieved for independent verification in this audit (403). Do not enable live transfers until the funding, settlement, recipient, transfer-status, and reconciliation model is confirmed against official current documentation and tested with the provider.

No incoming payment or payout should be fabricated when credentials/capability are unavailable. A verified payment should be durably held if KYC is incomplete.

## Clerk

The frontend/legacy server includes Clerk dependencies, but the Go API has not yet implemented JWT/JWKS verification. Go protected routes must reject tokens until signature, issuer, configured audience, expiry, and authorization checks are implemented. Frontend-supplied user IDs are never identity proof.

## Resend

Resend is present in the legacy TypeScript implementation/dependencies. Go notification jobs and delivery are not implemented. Email failures must remain separate from financial transaction outcomes.

## Credentials and external tests

No sandbox credentials were available or tested. Store credentials only in deployment secret stores, never in the frontend or `.env.example`. Provider sandbox integration tests require owner-provisioned accounts and credentials.
