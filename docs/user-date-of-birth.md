# User Date of Birth — Technical Specification & Implementation Plan

## 1. Summary

Feature: Allow an authenticated user to view and update their date of birth (DOB) in their profile settings (`/settings` → Profile & Settings → Personal Details).

Current state: The database column `users.date_of_birth DATE` already exists (migration `008_user_date_of_birth.up.sql`), and the production Go API (`backend/internal/httpapi/user_routes.go`) already accepts and returns `dateOfBirth` on `GET`/`PUT /api/v1/me` with `validateDateOfBirth` (defined in `kyc_routes.go`). What is missing:

- The local Express/PGlite server (`src/server/app.ts`) does not select or persist `date_of_birth` on `GET`/`PUT /api/v1/me`.
- The React profile page (`src/pages/NotificationsAndProfilePages.tsx`) has no DOB input.
- No front-end validation or tests for the user-facing DOB update flow.

This spec completes the end-to-end feature.

## 2. Goals & Non-Goals

### Goals
- Authenticated users can set, edit, or clear their DOB in profile settings.
- Client-side validation: `YYYY-MM-DD`, valid calendar date, not in the future, and a plausible age range (13–120 years at time of writing; configurable).
- Server-side validation mirroring the client (defense in depth), plus the existing Go `validateDateOfBirth`.
- Only the record owner can update their own DOB (authorization via existing auth middleware).
- Audit log entry when DOB changes.
- Consistent behavior across the production Go API and the local Express/PGlite preview server.

### Non-Goals
- DOB verification against identity providers (Ninja returns no DOB; `dob_verification_status` stays `not_returned` per `docs/completion-criteria.md:81`).
- Age-gating product features based on DOB.
- Admin ability to set another user's DOB.

## 3. Data Model

Migration `008_user_date_of_birth.up.sql` (already applied):

```sql
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS date_of_birth DATE;

ALTER TABLE kyc_records
  ADD COLUMN IF NOT EXISTS provider_dob DATE,
  ADD COLUMN IF NOT EXISTS dob_verification_status TEXT NOT NULL DEFAULT 'not_returned'
    CHECK (dob_verification_status IN ('not_returned', 'verified', 'mismatch'));
```

- `users.date_of_birth` — authoritative user-submitted DOB, nullable.
- `kyc_records.provider_dob` / `dob_verification_status` — provider-sourced, not touched by this feature.

No new migration is required.

## 4. API Specification

All endpoints require a valid bearer token (Clerk RS256 JWKS or local HMAC JWT) and resolve to `requestUserID(r)` (Go) / `req.authUser.id` (TS). Users may only read/write their own row.

### 4.1 GET /api/v1/me

**Response addition:**

| Field | Type | Notes |
|---|---|---|
| `dateOfBirth` | `string` | `YYYY-MM-DD` or `""` when unset |

Go (`user_routes.go:getProfile`) already returns `dateOfBirth` from `COALESCE(u.date_of_birth::text, '')`. TS (`src/server/app.ts`) must be updated to select and return it.

### 4.2 PUT /api/v1/me

**Request body (partial update, any subset):**

| Field | Type | Constraint |
|---|---|---|
| `dateOfBirth` | `string \| null` | `YYYY-MM-DD`, valid calendar date, not in future, age 13–120; `null` or `""` clears the value |
| `firstName`, `lastName`, `phone`, `country`, `onboardingCompleted` | existing | unchanged |

**Response:** full `profile` object including updated `dateOfBirth`.

**Errors:**
- `400` — `Invalid date of birth` / `Date of birth must use YYYY-MM-DD` / `Date of birth cannot be in the future` / `You must be at least 13 years old` / `Date of birth implies an impossible age`
- `401` — unauthenticated / revoked session
- `404` — profile not found

Go (`user_routes.go:updateProfile`) already handles `DateOfBirth` and calls `validateDateOfBirth`. The TS route must be updated to match.

## 5. Frontend UI Requirements

Page: `ProfileSettingsPage` in `src/pages/NotificationsAndProfilePages.tsx`, Personal Details card.

### 5.1 Date picker
- Native `<input type="date">` styled with `fieldCls` (no extra dependency; consistent with Tailwind + semantic tokens).
- Label "Date of Birth" (`labelXsCls`), hint text: "Stored as YYYY-MM-DD. Used for age-appropriate account features."
- Shows current value from `me.dateOfBirth` when set.
- Clearing: user can blank the input; submitting an empty value sends `dateOfBirth: ""` (cleared server-side) — alternatively a dedicated "Remove date of birth" button. Keep it simple: empty input clears.

### 5.2 Validation (client)
Implemented with `zod` (already a dependency) and enforced on submit:
1. Required format: `^\d{4}-\d{2}-\d{2}$`.
2. Valid calendar date (rejects 2000-02-30, month 13, etc.).
3. Not in the future.
4. Age between 13 and 120 years inclusive (computed against today's date in the user's local timezone).

Error message shown inline under the field (`alertErrorCls`) and in the profile message banner on API failure.

### 5.3 Submission
- Reuse existing `saveProfileMutation` (`PUT /api/v1/me`), extended to send `dateOfBirth`.
- On success: `updateSessionUser({ dateOfBirth })`, invalidate `['me']` query, show "Date of birth updated."
- Loading state disables submit; errors render banner.

### 5.4 Accessibility
- Associated `<label htmlFor>` with `id`.
- Keyboard navigable (native date input).
- Error text announced via `aria-describedby` + `aria-invalid`.

## 6. Security Considerations

| Concern | Control |
|---|---|
| Authentication | Existing `requireAuth` (Go) / `createAuthMiddleware` (TS); Clerk JWKS or local JWT verification; `401` otherwise. |
| Authorization | Endpoint filters `WHERE id = $1` with the token's resolved user ID — users can only touch their own row. No admin override in this feature. |
| Session fixation / revocation | Local mode checks `token_version`; password change bumps it. DOB change does not invalidate sessions (non-sensitive), but is audited. |
| Rate limiting | `PUT /api/v1/me` sits under existing sensitive/general rate limiters in both runtimes. |
| Input validation | Defense in depth: zod client-side + zod/Go server-side; `DisallowUnknownFields` on Go decode; body size capped (`16 KB`, `5 MB` Express). |
| Audit logging | Insert into `audit_logs` (`action = 'date_of_birth_updated'`, `resource_type = 'user'`) whenever `date_of_birth` actually changes; record actor email + IP. No DOB value written to logs (PII minimization). |
| PII exposure | DOB only in authenticated `GET /api/v1/me`; excluded from public endpoints and data-export minimization review. DOB never logged in plaintext. |

## 7. Data Validation Rules

Shared by client (zod) and server (Go `validateDateOfBirth` + TS equivalent):

1. **Format:** `YYYY-MM-DD` exactly (zero-padded).
2. **Calendar validity:** real date (rejects Feb 30, non-leap Feb 29).
3. **Not future:** must be <= today (UTC date boundary).
4. **Plausible age:** age in [13, 120] at evaluation time. Rationale: PaySplit is a salary product (13 = minimum working/consent age in most supported regions; 120 = maximum plausible lifespan). Errors must be generic enough to avoid enumeration but specific enough to remediate.
5. **Clearable:** empty string / null resets to NULL.

## 8. Implementation Plan

### Phase 1 — TS server parity (local preview)
1. `src/server/app.ts` `GET /api/v1/me`: add `COALESCE(u.date_of_birth::text, '')` to the SELECT and return `dateOfBirth`.
2. `src/server/app.ts` `PUT /api/v1/me`: add `dateOfBirth: z.string().optional()` to the zod schema; validate format/calendar/future/age; add `date_of_birth = COALESCE($N, date_of_birth)` to the UPDATE; return it; write audit log on change.

### Phase 2 — Frontend UI
3. `src/pages/NotificationsAndProfilePages.tsx`: add `dateOfBirth` state seeded from `me.dateOfBirth`; render date input in Personal Details card with label, hint, inline error; add validation on submit; extend `saveProfileMutation` body with `dateOfBirth`; handle success/error messages; update `updateSessionUser` on success.

### Phase 3 — Tests & verification
4. TS test (`tests/`): exercise `PUT /api/v1/me` with valid DOB, future date, bad format, clearing, and `GET /api/v1/me` round-trip against the Express app with PGlite.
5. Run `npm run lint` (`tsc --noEmit`), `npm test`, and `go test ./...` / `go vet ./...`.

### Phase 4 — Rollout
6. Apply migration `008` (already present; verify applied on target environments).
7. Deploy Go API (no code change needed on Go side — already implemented).
8. Deploy frontend + TS preview parity.

## 9. Rollback

- Frontend: feature-flag-gated render of the DOB field (or remove the input) — server continues accepting the field.
- Server: if issues arise, the TS route can ignore `dateOfBirth` and return stored value; DB column remains nullable and harmless.
- No data loss: clearing DOB sets NULL; prior value can be re-entered.

## 10. Open Questions (deferred)
- Whether DOB changes should require email/password re-verification (step-up auth) — decided: no, consistent with name/phone updates.
- Whether KYC `provider_dob` mismatch should block or warn — decided: out of scope; user-submitted DOB is independent of provider DOB per completion criteria.
