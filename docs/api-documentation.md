# PaySplit REST API Documentation

Both the **Go REST API (`backend/internal/httpapi`)** and the transition **TypeScript/Express bridge (`src/server/app.ts`)** implement the full `/api/v1/*` contract below.

All authenticated user endpoints require `Authorization: Bearer <user_token>` (`role === 'user'` local JWT in development/test, or Clerk RS256 token in production) with live `token_version` validation. Local password-auth endpoints are disabled when Clerk is active and in production. Admin endpoints require an isolated `role === 'admin'` Bearer token issued by `/api/v1/admin/bootstrap` or `/api/v1/admin/login`. User JWTs are rejected on admin routes (`401`), and admin JWTs are rejected on user routes (`403`).

## Health & Config
- `GET /health` — Process liveness and provider availability summary (`status`, `authMode`, `paystackConfigured`, `ninjaConfigured`, `resendConfigured`)
- `GET /ready` — Database connectivity readiness check (`200 ready` or `503 not_ready`)
- `GET /api/v1/auth/config` — Public runtime auth mode (`clerk` | `local`), Clerk publishable key (when configured), and provider flags

## Authentication, Password Reset, Email Verification & Profile
- `POST /api/v1/auth/register` — Register user (`email`, `password`, `firstName`, `lastName`, `phone`, `country`) and issue 6-digit email verification code
- `POST /api/v1/auth/login` — Local sign-in returning signed Bearer JWT
- `POST /api/v1/auth/forgot-password` — Generate single-use password reset token (dispatched via Resend or non-production sandbox preview)
- `POST /api/v1/auth/reset-password` — Complete password reset (`resetToken` or `token`, optional `email`, `newPassword`) and increment `token_version`
- `POST /api/v1/auth/verify-email` — Verify 6-digit email code
- `POST /api/v1/auth/resend-verification` — Issue and deliver a fresh 6-digit verification code
- `POST /api/v1/auth/logout` — Revoke active user sessions (`token_version + 1`)
- `GET /api/v1/me` — Authenticated user profile, `country`, `emailVerified`, `kycStatus`, `kycRegion`, `livenessStatus`, and `onboardingStatus.nextAction`
- `PUT /api/v1/me` — Update `firstName`, `lastName`, `phone`, `country`, and `onboardingCompleted`
- `PUT /api/v1/me/password` — Change password and rotate active JWT token
- `GET /api/v1/me/notification-preferences`, `PUT /api/v1/me/notification-preferences` — Notification preference toggles and mandatory security alert categories
- `GET /api/v1/me/export` — Export personal profile, rules, and reconciled ledger balances

## Dashboard & Salary Setup
- `GET /api/v1/dashboard` — Reconciled balances (`totalIncomingSalaryKobo`, `periodSalaryReceivedKobo`, `collectionAccountBalanceKobo`, `savingsBalanceKobo`, `totalDistributedKobo`, `ledgerBalanced`), `userFlags`, `salaryProfile`, `kyc`, `collectionAccount`, `wallets`, `activeRules`, `recentCycles`, `recentTransactions`, `recentNotifications`, `unreadNotifications`, and `eligibleManualSplit`
- `GET /api/v1/salary-profile`, `PUT /api/v1/salary-profile` — Informational monthly schedule (`employerName`, `expectedSalaryKobo`, `payDayOfMonth` `1–31` with month-end clamping, `autoSplitEnabled`)
- `GET /api/v1/collection-accounts`, `POST /api/v1/collection-accounts` — Retrieve or provision Paystack Dedicated Virtual Account (`403 KYC_NOT_VERIFIED` until KYC is `verified`)
- `POST /api/v1/collection-accounts/requery` — Requery DVA or verify an incoming Paystack `providerReference` (`channel === 'dedicated_nuban'`)

## Nigeria & International KYC
- `GET /api/v1/kyc/status` — KYC status, provider reference, `providerCode`, and `livenessStatus`
- `POST /api/v1/kyc/initiate` — For Nigeria, create a hosted Ninja NIN verification link (NIN and selfie are entered directly on Ninja); for International KYC, accept `country`, `documentType`, `documentNumber`, `dob`, and `selfieBase64`
- `POST /api/v1/kyc/callback` — Authenticated server-side Ninja status refresh; only an explicit completed/verified result unlocks financial actions

## Beneficiaries, Internal Wallets & Allocation Rules
- `GET /api/v1/banks` — Active Nigerian bank codes from Paystack
- `POST /api/v1/beneficiaries/resolve` — Server-side Paystack 10-digit NUBAN resolution
- `GET /api/v1/beneficiaries`, `GET /api/v1/beneficiaries/{id}`, `POST /api/v1/beneficiaries`, `PUT /api/v1/beneficiaries/{id}`, `DELETE /api/v1/beneficiaries/{id}` — Ownership-scoped beneficiary CRUD with categories, server-side NUBAN validation, and `409 DESTINATION_IN_USE` delete guard (`?force=true` to cascade)
- `GET /api/v1/wallets`, `GET /api/v1/wallets/{id}`, `POST /api/v1/wallets`, `PUT /api/v1/wallets/{id}`, `DELETE /api/v1/wallets/{id}` — Multi-wallet vaults with `category`, optional `targetKobo`, `accentColor` (`green` | `coral` | `purple` | `blue`), `409 WALLET_HAS_BALANCE`, and `409 DESTINATION_IN_USE` guards
- `GET /api/v1/wallets/{id}/withdraw-preview`, `POST /api/v1/wallets/{id}/withdraw-preview` — Preview wallet-to-collection account return amount and remaining wallet balance
- `POST /api/v1/wallets/{id}/withdraw` — Atomic, idempotent Wallet-to-collection movement (`403 KYC_NOT_VERIFIED` if not verified)
- `GET /api/v1/savings`, `PUT /api/v1/savings`, `PUT /api/v1/savings/target`, `POST /api/v1/savings/withdraw`, `GET /api/v1/savings/transactions` — Legacy savings vault aliases
- `GET /api/v1/rules`, `GET /api/v1/rules/{id}`, `POST /api/v1/rules`, `PUT /api/v1/rules/{id}`, `DELETE /api/v1/rules/{id}` — One rule per destination (`409 RULE_ALREADY_EXISTS`), priority `1–10`, active percentage sum `<= 10000 bps`
- `POST /api/v1/allocations/preview`, `GET /api/v1/allocations/eligible`, `POST /api/v1/allocations/run-now` — Integer-kobo split preview, eligible unsplit cycle inspection, and KYC-gated manual `"Run Now"` execution

## Salary Cycles, Transactions, Receipts & Statements
- `GET /api/v1/salary-cycles`, `GET /api/v1/salary-cycles/{id}`, `POST /api/v1/salary-cycles/{id}/process`
- `GET /api/v1/transactions` — Paginated ledger-backed transactions (`?q=`, `?scope=`, `?status=`, `?txType=`, `?from=`, `?to=`, `?limit=`, `?offset=`)
- `GET /api/v1/transactions/{id}`, `POST /api/v1/transactions/{id}/reverse` — Detailed transaction view with double-entry `ledgerEntries` and safe reversal of failed payouts back to collection balance
- `GET /api/v1/transactions/{id}/receipt` — Printable JSON receipt or `?format=pdf` downloadable PDF receipt
- `GET /api/v1/statements` — Ledger-reconciled JSON statement, `?format=csv`, or `?format=pdf` downloadable PDF statement (`?from=`, `?to=`)

## Compliance Admin Portal (Isolated Auth)
- `GET /api/v1/admin/status` — Reports `passcodeEnvConfigured`, `bootstrapped`, and `devBootstrapEnabled`
- `POST /api/v1/admin/bootstrap`, `POST /api/v1/admin/login`, `POST /api/v1/admin/logout`
- `POST /api/v1/admin/forgot-password`, `POST /api/v1/admin/reset-password`
- `GET /api/v1/admin/me`, `PUT /api/v1/admin/me`
- `GET /api/v1/admin/overview` — Platform KPIs, recent signups, and recent salary payments
- `GET /api/v1/admin/users`, `GET /api/v1/admin/users/{id}` — Search (`?q=`, `?kycStatus=`), `isEligibleForTestPayin`, masked beneficiaries/identities, rules, reconciled balances, and cycles
- `POST /api/v1/admin/users/{id}/kyc`, `PUT /api/v1/admin/users/{id}/kyc` — Compliance status transition with reason validation and held-cycle re-enqueueing
- `GET /api/v1/admin/transactions`, `GET /api/v1/admin/test-runs`, `POST /api/v1/admin/users/{id}/test-payin` — Platform transaction search and KYC-gated sandbox salary pay-in execution

## Notifications, Audit Logs & Webhooks
- `GET /api/v1/notifications`, `POST /api/v1/notifications/{id}/read`, `PUT /api/v1/notifications/{id}/read`, `POST /api/v1/notifications/read-all`, `PUT /api/v1/notifications/read-all`
- `GET /api/v1/audit-logs` — User/admin audit events
- `POST /api/v1/webhooks/payments` — Signed Paystack webhook (`x-paystack-signature` HMAC-SHA512)
