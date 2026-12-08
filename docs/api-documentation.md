# PaySplit REST API Documentation

> **Migration status:** Routes explicitly listed under “Go API implemented” are implemented by Go. All other routes below describe the legacy Express API and are not Go feature parity. Keep the frontend on the migration bridge until the remaining contracts have been migrated and verified.

## Go API currently implemented

- `GET /health` — process liveness, returns `{"status":"ok"}`.
- `GET /ready` — PostgreSQL readiness, returns `{"status":"ready"}` or `503`.
- `GET /api/v1/auth/config` — exposes the Clerk publishable key only when JWT verification and the Clerk user directory are configured; reports unsupported provider capabilities as unavailable.
- `GET /api/v1/banks` — authenticated Paystack test-mode bank directory; unavailable when test credentials are not configured.
- `GET /api/v1/kyc/status`, `POST /api/v1/kyc/initiate`, `POST /api/v1/kyc/callback` — authenticated KYC status and submission. NIN/BVN values are encrypted at rest and exposed only in masked form. Provider-backed matches require explicit provider evidence and liveness; missing provider credentials store a pending/review-safe state. Callback status lookup is intentionally `501` until a supported Dojah endpoint is documented and verified.
- `POST /api/v1/webhooks/payments` — public Paystack webhook with raw-body HMAC-SHA512 verification, durable event de-duplication, provider-side transaction verification, held salary recording, and transactionally balanced salary-inflow ledger entries. Live payout/transfer execution is not enabled.
- `GET /api/v1/beneficiaries`, `POST /api/v1/beneficiaries`, `PUT /api/v1/beneficiaries/{id}`, `DELETE /api/v1/beneficiaries/{id}` — authenticated, ownership-scoped beneficiary operations. Creation and bank-detail changes require successful server-side Paystack NUBAN resolution; client-supplied bank/account names are not trusted. Deletion returns `409 DESTINATION_IN_USE` unless `?force=true` confirms removing linked rules.
- `POST /api/v1/beneficiaries/resolve` — server-side account resolution from Paystack; requires test credentials.
- `GET /api/v1/me`, `PUT /api/v1/me` — authenticated Clerk user profile read/update. User identity is resolved from the verified token and database mapping, never a request-supplied user ID.
- `GET /api/v1/salary-profile`, `PUT /api/v1/salary-profile` — authenticated salary profile read/update with integer-kobo bounds.
- `GET /api/v1/rules`, `POST /api/v1/rules`, `PUT /api/v1/rules/{id}`, `DELETE /api/v1/rules/{id}` — authenticated, ownership-scoped rule listing and mutations. One rule per destination; priority is `1..10`; active percentage rules cannot exceed 100% combined.
- `POST /api/v1/allocations/preview` — authenticated, server-calculated integer-kobo preview using stored rules.

On first authenticated API use, the Go API retrieves the Clerk user from Clerk's server API and transactionally provisions the internal user, KYC record, salary profile, savings wallet, and financial accounts. A subject already owned by a non-Clerk user is rejected. Clerk directory access requires `CLERK_SECRET_KEY`; valid authentication without the needed configuration fails closed.

The Go API still lacks payment collection accounts, incoming payment/webhook handling, KYC, ledger orchestration, savings/wallet routes, transactions, receipts/statements, notifications, workers, and admin routes. Paystack's implemented Go surface is limited to the bank directory and account resolution. It does not establish dedicated-account or segregated-funds capability, and transfers are not enabled in Go.

The remainder of this document is a migration inventory for the legacy API, not a claim of Go feature parity.

All authenticated user endpoints require `Authorization: Bearer <user_token>` and enforce user ownership via `req.authUser.id` (`role === 'user'`) plus live `token_version` validation. Admin endpoints require an isolated `role === 'admin'` Bearer token issued by `/api/v1/admin/bootstrap` or `/api/v1/admin/login`.

## Health & Config
- `GET /health` — Process liveness check
- `GET /ready` — Database connectivity readiness check
- `GET /api/v1/auth/config` — Public runtime auth mode (`clerk` | `local`) and provider configuration flags

## Authentication, Password Reset, Email Verification & Profile
- `POST /api/v1/auth/register` — Local registration accepting `email`, `password`, `firstName`, `lastName`, `phone`, `country`, generating a 6-digit email verification code
- `POST /api/v1/auth/login` — Local login returning signed Bearer token
- `POST /api/v1/auth/forgot-password` — Generate single-use password reset token (delivered via email / sandbox preview)
- `POST /api/v1/auth/reset-password` — Complete password reset and revoke prior sessions
- `POST /api/v1/auth/verify-email` — Verify 6-digit email code
- `POST /api/v1/auth/resend-verification` — Issue and deliver a fresh 6-digit verification code
- `POST /api/v1/auth/logout` — Revoke current session (`token_version + 1`)
- `GET /api/v1/me` — Authenticated user profile, `country`, `emailVerified`, `kycRegion`, & KYC summary
- `PUT /api/v1/me` — Update `firstName`, `lastName`, `phone`, `country`, and `onboardingCompleted`
- `GET /api/v1/me/export` — Download portable JSON archive of personal data, masked KYC, destinations, rules, and ledger cycles

## Dashboard & Salary Setup
- `GET /api/v1/dashboard` — Reconciled balances (including `periodSalaryReceivedKobo`), `userFlags`, `wallets`, collection account, active rules, recent cycles, recent transactions, and unread notification count
- `GET /api/v1/salary-profile`, `PUT /api/v1/salary-profile` — Informational employer schedule (`employerName`, `expectedSalaryKobo`, `payDayOfMonth` 1–31, `autoSplitEnabled`)
- `GET /api/v1/collection-accounts`, `POST /api/v1/collection-accounts` — Retrieve or provision Paystack dedicated virtual account (blocked with `403 KYC_NOT_VERIFIED` until KYC is `verified`)
- `POST /api/v1/collection-accounts/requery` — Requery DVA or verify an incoming Paystack `providerReference` (requires `kycStatus === 'verified'` and `channel === 'dedicated_nuban'`)

## Nigeria & International KYC
- `GET /api/v1/kyc/status` — Masked KYC status across all 7 states (`unverified`, `in_progress`, `pending`, `requires_review`, `verified`, `rejected`, `reverification_required`), `ngIdType`, `providerCode`, and liveness result
- `POST /api/v1/kyc/initiate` — Submit Nigeria KYC (`ngIdType: 'bvn' | 'nin' | 'both'`, `nin`, `bvn`, `dob`, `selfieBase64`) or International KYC (`country`, `documentType`, `documentNumber`, `dob`, `selfieBase64`)
- `POST /api/v1/kyc/callback` — Refresh verification status from Dojah by `providerReference`

## Legacy API migration inventory: Beneficiaries, Internal Wallets & Allocation Rules
- Legacy `GET /api/v1/banks` — Nigerian bank codes
- Legacy `POST /api/v1/beneficiaries/resolve` — Resolve/verify 10-digit NUBAN account holder name via Paystack
- Legacy `GET /api/v1/beneficiaries`, `POST /api/v1/beneficiaries`, `PUT /api/v1/beneficiaries/:id`, `DELETE /api/v1/beneficiaries/:id` — Existing contract includes `category`, `isVerified`, NUBAN resolution, and a linked-rule delete guard.
- `GET /api/v1/wallets`, `POST /api/v1/wallets`, `PUT /api/v1/wallets/:id`, `DELETE /api/v1/wallets/:id` — Multi-wallet vaults with `category`, optional `targetKobo`, `409 WALLET_HAS_BALANCE`, and `409 DESTINATION_IN_USE` guards
- `POST /api/v1/wallets/:id/withdraw` — Move eligible funds back to salary collection account (strictly requires `kycStatus === 'verified'`)
- `GET /api/v1/savings`, `PUT /api/v1/savings`, `GET /api/v1/savings/transactions` — Backwards-compatible wallet endpoints
- Legacy `GET /api/v1/rules`, `POST /api/v1/rules`, `PUT /api/v1/rules/:id`, `DELETE /api/v1/rules/:id` — Existing contract enforces max 1 split rule per destination, priority `1..10`, and active percentage cap `<= 100%`.
- `POST /api/v1/allocations/preview` — Server-side integer-kobo preview returning `items`, `skippedItems` (`skipped_insufficient_funds`), and `remainingBalanceKobo`

## Salary Cycles, Transactions, Receipts & Statements
- `GET /api/v1/salary-cycles`, `GET /api/v1/salary-cycles/:id`
- `POST /api/v1/salary-cycles/:id/process` — Manual `"Run Now"` or safe retry split with in-process lock + atomic SQL leg claim (requires `kycStatus === 'verified'`)
- `GET /api/v1/transactions` — Searchable (`?q=`) & paginated (`?limit=`, `?offset=`) transaction ledger returning `{ transactions, total, limit, offset }`, filterable by `status`, `txType` (`salary_credit`, `beneficiary_transfer`, `savings_transfer`, `wallet_withdrawal`, `fee`, `refund`), `from`, `to`
- `GET /api/v1/transactions/:id`, `POST /api/v1/transactions/:id/reverse`
- `GET /api/v1/transactions/:id/receipt` — JSON receipt or `?format=pdf` downloadable PDF receipt
- `GET /api/v1/statements` — JSON reconciliation statement, `?format=csv`, or `?format=pdf` downloadable PDF statement (`?from=`, `?to=`)

## Compliance Admin Portal (Isolated Auth)
- `GET /api/v1/admin/status` — Reports `passcodeEnvConfigured` and `bootstrapped` state
- `POST /api/v1/admin/bootstrap`, `POST /api/v1/admin/login`, `POST /api/v1/admin/logout` — Isolated `role === 'admin'` auth lifecycle
- `POST /api/v1/admin/forgot-password`, `POST /api/v1/admin/reset-password`, `GET /api/v1/admin/me`, `PUT /api/v1/admin/me` — Admin self-service profile & password management
- `GET /api/v1/admin/overview` — Platform KPIs (`totalUsers`, `verifiedUsers`, `unverifiedUsers`, `pendingReviewUsers`, `totalSalaryPaidKobo`, `totalCycles`)
- `GET /api/v1/admin/users`, `GET /api/v1/admin/users/:id` — Searchable/filterable inspection (`?q=`, `?kycStatus=`) with `isEligibleForTestPayin`, masked beneficiary numbers (`accountNumberMasked`), rules, ledger balances, and split outcomes
- `POST /api/v1/admin/users/:id/kyc` — Set any of the 7 KYC statuses (`verified`, `requires_review`, `rejected`, `reverification_required`, `pending`, `in_progress`, `unverified`)
- `POST /api/v1/admin/users/:id/test-payin` — Execute sandbox salary pay-in (`403 KYC_NOT_VERIFIED` if user KYC is not verified)

## Notifications, Audit Logs & Webhooks
- `GET /api/v1/notifications`, `POST /api/v1/notifications/:id/read`, `POST /api/v1/notifications/read-all`
- `GET /api/v1/audit-logs` — Includes `actor_type`, `actor_email`, and `ip_address`
- `POST /api/v1/webhooks/payments` — Paystack webhook (`x-paystack-signature` HMAC-SHA512 verified; failed events retryable)
- `POST /api/v1/webhooks/kyc` — Dojah webhook (`x-dojah-signature` HMAC-SHA256 verified)
