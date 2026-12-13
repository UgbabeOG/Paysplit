ALTER TABLE kyc_records
  ALTER COLUMN provider SET DEFAULT 'ninja';

UPDATE kyc_records
SET provider = 'ninja'
WHERE provider = 'dojah'
  AND status IN ('unverified', 'pending')
  AND COALESCE(provider_reference, '') = '';
