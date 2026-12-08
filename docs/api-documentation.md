# PaySplit REST API Documentation

All authenticated endpoints require `Authorization: Bearer <token>` and enforce user ownership via `req.authUser.id`.

## Health & Config
- `GET /health` — Process liveness check
- `GET /ready` — Database connectivity readiness check
- `GET /api/v1/auth/config` — Public runtime auth mode (`clerk` | `local`) and provider configuration flags

## Authentication & Profile
- `POST /api/v1/auth/register` — Local registration (when Clerk is not configured)
- `POST /api/v1/auth/login` — Local login returning signed Bearer token
- `POST /api/v1/auth/logout` — Session logout
- `GET /api/v1/me` — Authenticated user profile & KYC summary
- `PUT /api/v1/me` — Update profile fields and onboarding status

## Dashboard & Salary Setup
- `GET /api/v1/dashboard` — Reconciled balances, collection account, active rules, recent cycles, recent transactions, and unread notification count
- `GET /api/v1/salary-profile` — Get salary schedule
- `PUT /api/v1/salary-profile` — Update employer, `expectedSalaryKobo`, `payDayOfMonth`, and `autoSplitEnabled`
- `GET /api/v1/collection-accounts` — Retrieve dedicated virtual account
- `POST /api/v1/collection-accounts` — Provision Paystack DVA (`preferred_bank: "test-bank"` in test mode)
- `POST /api/v1/collection-accounts/requery` — Requery DVA or verify an incoming Paystack `providerReference`

## Nigerian KYC (Dojah Sandbox)
- `GET /api/v1/kyc/status` — Masked KYC status and liveness result
- `POST /api/v1/kyc/initiate` — Submit 11-digit NIN, 11-digit BVN, DOB, and live camera selfie base64 to Dojah Sandbox
- `POST /api/v1/kyc/callback` — Refresh verification status from Dojah by `providerReference`

## Beneficiaries, Savings & Allocation Rules
- `GET /api/v1/banks` — Nigerian bank codes
- `GET /api/v1/beneficiaries`, `POST /api/v1/beneficiaries`, `PUT /api/v1/beneficiaries/:id`, `DELETE /api/v1/beneficiaries/:id`
- `GET /api/v1/savings`, `PUT /api/v1/savings`, `GET /api/v1/savings/transactions`
- `GET /api/v1/rules`, `POST /api/v1/rules`, `PUT /api/v1/rules/:id`, `DELETE /api/v1/rules/:id`
- `POST /api/v1/allocations/preview` — Server-side integer-kobo preview for a given `grossSalaryKobo`

## Salary Cycles, Transactions, Receipts & Statements
- `GET /api/v1/salary-cycles`, `GET /api/v1/salary-cycles/:id`
- `POST /api/v1/salary-cycles/:id/process` — Trigger or safely retry split (requires `kycStatus === 'verified'`; returns `403 KYC_NOT_VERIFIED` otherwise)
- `GET /api/v1/transactions` — Filterable by `status`, `txType`, `from`, `to`
- `GET /api/v1/transactions/:id` — Transaction details + double-entry ledger lines
- `GET /api/v1/transactions/:id/receipt` — Structured receipt payload
- `POST /api/v1/transactions/:id/reverse` — Reverse failed transfer back to `collection` balance via balanced ledger entry
- `GET /api/v1/statements` — JSON reconciliation statement or `?format=csv` download

## Notifications, Audit Logs & Webhooks
- `GET /api/v1/notifications`, `POST /api/v1/notifications/:id/read`, `POST /api/v1/notifications/read-all`
- `GET /api/v1/audit-logs`
- `POST /api/v1/webhooks/payments` — Paystack webhook (`x-paystack-signature` HMAC-SHA512 verified)
- `POST /api/v1/webhooks/kyc` — Dojah webhook (`x-dojah-signature` HMAC-SHA256 verified)
