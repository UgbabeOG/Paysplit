# Provider Integrations

## Ninja

The Go API follows Ninja's [official Hosted KYC API](https://www.ninja.ng/docs/), using server-only `NINJA_API_KEY` (Secret Key) and `NINJA_FLOW_ID` credentials. It sends the Secret Key as `Authorization: Bearer ...`; it never sends it to the browser. `NINJA_BASE_URL` defaults to `https://api.sandbox.ninja.boucloud.io` outside production and `https://api.ninja.boucloud.io` in production. Sandbox keys and flow IDs must be used with the sandbox base URL; live credentials and flow IDs must be used with the live base URL. Production configuration requires the live URL.

For compatibility with existing `.env` files, `NINJA_API_SECRET_KEY` and `NINJA_API_BASE_URL` are accepted aliases; when both a canonical name and alias are set, the canonical value takes precedence.

Provision the PaySplit flow through Ninja's API instead of relying on a dashboard flow-creation control. From the repository root, configure a Ninja Secret Key and matching `NINJA_BASE_URL` in the local `.env`, then run:

```sh
go run ./backend/cmd/api provision-ninja-flow
```

The explicit one-time command lists existing flows, reuses a single valid flow named `PaySplit NIN Verification`, or creates one with NIN-only verification, business-supplied first/last-name matching, selfie, and liveness. It validates the returned flow before printing `NINJA_FLOW_ID=vf_...`. It refuses duplicate or invalid existing PaySplit flows rather than silently creating another. The API never provisions a flow at startup. If `APP_URL` is set, the flow redirects to its `/kyc` route; the redirect must be HTTPS, except localhost during development.

Run the command once with the sandbox key and `NINJA_BASE_URL=https://api.sandbox.ninja.boucloud.io`, then save the printed ID as `NINJA_FLOW_ID` for local testing. After sandbox testing and business approval, run it with the live Secret Key and `NINJA_BASE_URL=https://api.ninja.boucloud.io` to provision the distinct live flow. Configure that returned live ID and matching live key in Vercel. The API key alone is insufficient to enable KYC, and sandbox credentials/flow IDs must never be mixed with live credentials/flow IDs.

Before creating a hosted link, the API reads `GET /api/flows?limit=100` and requires exactly one matching active flow configured for NIN only, business-supplied first and last names, selfie, and liveness. It creates a link with `POST /api/flows/{flow_id}/links`, validates the returned verification ID, expiry, environment, and `https://www.ninja.ng/kyc/` URL, and gives that one-time URL to the applicant. The applicant enters their NIN and completes verification on Ninja; PaySplit does not receive or store the NIN or the link token.

The status refresh calls `GET /api/verifications/{verification_id}` from the server and checks that the returned flow and customer reference match the stored KYC record. Ninja documents this server-side lookup as an alternative source of truth to its signed webhook. PaySplit currently uses status polling; it does not consume Ninja webhooks. Only `completed` with outcome `verified` unlocks financial actions. Ninja's `review` outcome remains a separate manual-review state, while mismatch, not-found, underage, face-mismatch, and liveness-failed outcomes are rejected. Incomplete, cancelled, and expired sessions are also rejected.

For local Go API development, copy `.env.example` to `.env`, provision the sandbox flow as above, and set its returned ID in `NINJA_FLOW_ID`. The Go API loads `.env` locally, while existing process environment variables take precedence. In Vercel, configure the matching environment's values as server-side environment variables and redeploy; never use a `VITE_` prefix for Ninja credentials. Use the live Secret Key, live flow ID, and `NINJA_BASE_URL=https://api.ninja.boucloud.io` only after Ninja approves the business for live hosted KYC. See the [Ninja sandbox guidance](https://www.ninja.ng/docs/#kyc-sandbox) and the [Vercel setup](../README.md#deploy-frontend-and-go-api-on-vercel).

The implementation contract is aligned with the official documentation, but external sandbox certification still requires owner-provisioned credentials and a configured sandbox flow. Before live use, test link creation and completion against that sandbox account, then provision a distinct live flow with the approved live key (or use Ninja's dashboard-only **Copy to Live** action) and configure its live ID and key.

## Paystack

Legacy code supports a test-mode adapter and verifies webhook signatures over raw request bodies. A test key is enforced in production configuration. The existing transfer source is the provider's general `balance`, which must not be interpreted as segregated user funds. Paystack documentation pages could not be retrieved for independent verification in this audit (403). Do not enable live transfers until the funding, settlement, recipient, transfer-status, and reconciliation model is confirmed against official current documentation and tested with the provider.

No incoming payment or payout should be fabricated when credentials/capability are unavailable. A verified payment should be durably held if KYC is incomplete.

## Clerk

The frontend/legacy server includes Clerk dependencies, but the Go API has not yet implemented JWT/JWKS verification. Go protected routes must reject tokens until signature, issuer, configured audience, expiry, and authorization checks are implemented. Frontend-supplied user IDs are never identity proof.

## Resend

Resend is present in the legacy TypeScript implementation/dependencies. Go notification jobs and delivery are not implemented. Email failures must remain separate from financial transaction outcomes.

## Credentials and external tests

No sandbox credentials were available or tested. Store credentials only in deployment secret stores, never in the frontend or `.env.example`. Provider sandbox integration tests require owner-provisioned accounts and credentials.
