-- Add native Gram (GRAM) on TON mainnet and TON testnet.
--
-- gram is accepted by POST /api/payment only with chain_id ton or ton_testnet.
-- The column CHECKs cannot express that pairing; the API does. This migration:
--   1. Adds nullable quote columns (zero-downtime; existing rows stay NULL).
--   2. Widens payment_intents_chain_id_check to include ton_testnet.
--   3. Widens payment_intents_token_check to include gram.
-- USDT/USDC/aUSD and the previously allowed chains stay.
--
-- BEFORE APPLYING:
--   1. Take a backup:
--        pg_dump -Fc -f crypto_payments_pre_gram.dump crypto_payments
--   2. Confirm live constraint names (inline CHECKs are auto-named
--      <table>_<column>_check; a prior manual ALTER may have used another name):
--        SELECT conname, pg_get_constraintdef(oid)
--        FROM pg_constraint
--        WHERE conrelid = 'public.payment_intents'::regclass AND contype = 'c';
--      If the names differ, edit the DROP/ADD statements below to match.
--   3. Apply in one transaction:
--        psql --single-transaction -f supabase/migrations/20261220120000_add_ton_gram.sql
--
-- Nothing in this repo applies supabase/migrations on deploy. The CNPG schema
-- Job (k8s/schema-apply-job.yaml) runs k8s/schema.sql once; a completed Job is
-- not re-run, and CREATE TABLE IF NOT EXISTS does not alter an existing CHECK.
-- Apply this file manually (see k8s/README.md and docs/deploy.md).
--
-- Idempotent: ADD COLUMN IF NOT EXISTS, DROP CONSTRAINT IF EXISTS.
-- Reverse: supabase/rollbacks/20261220120000_add_ton_gram.down.sql

ALTER TABLE payment_intents
  ADD COLUMN IF NOT EXISTS quote_rate numeric,
  ADD COLUMN IF NOT EXISTS quote_rate_source text,
  ADD COLUMN IF NOT EXISTS quote_nanograms text,
  ADD COLUMN IF NOT EXISTS quote_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS quote_amount_usd numeric;

ALTER TABLE payment_intents
  DROP CONSTRAINT IF EXISTS payment_intents_chain_id_check,
  ADD  CONSTRAINT payment_intents_chain_id_check
       CHECK (chain_id IS NULL OR chain_id IN ('base', 'eth', 'ton', 'sol', 'base_sepolia', 'eth_sepolia', 'ton_testnet'));

ALTER TABLE payment_intents
  DROP CONSTRAINT IF EXISTS payment_intents_token_check,
  ADD  CONSTRAINT payment_intents_token_check
       CHECK (token IS NULL OR token IN ('usdt', 'usdc', 'ausd', 'gram'));
