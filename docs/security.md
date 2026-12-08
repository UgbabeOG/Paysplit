# PaySplit Security Design

1. **Authentication & Session Boundaries**:
   - Supports Clerk JWT verification (`@clerk/backend` `verifyToken`) on every protected `/api/v1/*` route.
   - Local fallback mode uses per-user random 16-byte salts with `crypto.scrypt` password hashing, `crypto.timingSafeEqual` verification, and HMAC-SHA256 Bearer tokens held exclusively in React JS memory (never `localStorage` or `sessionStorage`).
2. **Authorization & Tenant Isolation**:
   - User IDs are derived solely from the verified token claims (`req.authUser.id`), never from request bodies or query parameters.
   - Every SQL query on user-owned tables includes `WHERE ... AND user_id = $uid`.
3. **Nigerian KYC Enforcement & Data Protection**:
   - Disbursements (`processSalaryCycle`) verify `kyc_records.status === 'verified'` on the server inside the orchestration layer and reject unverified requests with HTTP `403 KYC_NOT_VERIFIED` plus an `audit_logs` entry.
   - Raw NIN and BVN numbers are encrypted at rest with AES-256-GCM (`KYC_ENCRYPTION_KEY`), hashed with SHA-256, masked (`*******6789`) in responses, and automatically stripped by `logger.ts` so they never appear in logs.
4. **Webhook & Payment Integrity**:
   - Paystack webhooks require valid HMAC-SHA512 signatures computed over the raw request buffer (`x-paystack-signature` / `paystack-signature`).
   - Dojah webhooks require valid HMAC-SHA256 signatures (`x-dojah-signature`).
   - `charge.success` events are cross-verified with Paystack's `GET /transaction/verify/:reference` before crediting the ledger.
   - All provider keys (`PAYSTACK_SECRET_KEY`, `DOJAH_SECRET_KEY`, `CLERK_SECRET_KEY`, `RESEND_API_KEY`) remain strictly server-side.
5. **Transport, CORS, Rate Limiting & SQL Safety**:
   - All PostgreSQL queries use parameterized `$1, $2, ...` bindings.
   - CORS allows only configured `CORS_ORIGIN` / `APP_URL` / localhost origins—no wildcard `*` on authenticated routes.
   - Sliding-window rate limiting protects auth, KYC, collection-account creation, and disbursement endpoints.
   - Centralized error handling suppresses stack traces and internal provider payloads from API responses.
