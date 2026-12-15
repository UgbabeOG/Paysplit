ALTER TABLE users
  ADD COLUMN IF NOT EXISTS date_of_birth DATE;

ALTER TABLE kyc_records
  ADD COLUMN IF NOT EXISTS provider_dob DATE,
  ADD COLUMN IF NOT EXISTS dob_verification_status TEXT NOT NULL DEFAULT 'not_returned'
    CHECK (dob_verification_status IN ('not_returned', 'verified', 'mismatch'));
