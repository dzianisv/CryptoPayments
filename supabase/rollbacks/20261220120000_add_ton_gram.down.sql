-- Reverse of supabase/migrations/20261220120000_add_ton_gram.sql.
-- Restores the checks that k8s/schema.sql and supabase/schema.sql had after
-- the aUSD / eth_sepolia widen, and drops the Gram quote columns.
--
-- Fails if any payment_intents row has chain_id = 'ton_testnet' or token = 'gram'.
-- Do not delete those rows from this file. If gram rows exist:
--   1. Leave the widened checks in place, OR
--   2. Export the gram / ton_testnet rows, move or remove them explicitly,
--      then re-run this file.
-- Quote columns are dropped only after the CHECKs are restored, so a failed
-- CHECK add (because gram rows still exist) leaves the quote data intact.
--
-- Apply with:
--   psql --single-transaction -f supabase/rollbacks/20261220120000_add_ton_gram.down.sql
-- Restore from the pre-migration pg_dump if this rollback cannot proceed.

ALTER TABLE payment_intents
  DROP CONSTRAINT IF EXISTS payment_intents_chain_id_check,
  ADD  CONSTRAINT payment_intents_chain_id_check
       CHECK (chain_id IS NULL OR chain_id IN ('base', 'eth', 'ton', 'sol', 'base_sepolia', 'eth_sepolia'));

ALTER TABLE payment_intents
  DROP CONSTRAINT IF EXISTS payment_intents_token_check,
  ADD  CONSTRAINT payment_intents_token_check
       CHECK (token IS NULL OR token IN ('usdt', 'usdc', 'ausd'));

ALTER TABLE payment_intents
  DROP COLUMN IF EXISTS quote_rate,
  DROP COLUMN IF EXISTS quote_rate_source,
  DROP COLUMN IF EXISTS quote_nanograms,
  DROP COLUMN IF EXISTS quote_expires_at,
  DROP COLUMN IF EXISTS quote_amount_usd;
