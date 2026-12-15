-- Collection/disbursement payments now run through Monnify reserved
-- accounts; align provider column defaults with the active provider.
ALTER TABLE collection_accounts
  ALTER COLUMN provider SET DEFAULT 'monnify';

ALTER TABLE transfer_recipients
  ALTER COLUMN provider SET DEFAULT 'monnify';

ALTER TABLE payment_transactions
  ALTER COLUMN provider SET DEFAULT 'monnify';
