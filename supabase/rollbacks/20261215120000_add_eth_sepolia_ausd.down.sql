-- Reverse of supabase/migrations/20261215120000_add_eth_sepolia_ausd.sql.
-- Restores the checks that k8s/schema.sql and supabase/schema.sql had before
-- aUSD / eth_sepolia were added.
--
-- Fails if any payment_intents row has chain_id = 'eth_sepolia' or token = 'ausd'.
-- Do not delete those rows from this file. Move or remove them explicitly, then
-- re-run, or leave the widened checks in place.

ALTER TABLE payment_intents
  DROP CONSTRAINT IF EXISTS payment_intents_chain_id_check,
  ADD  CONSTRAINT payment_intents_chain_id_check
       CHECK (chain_id IS NULL OR chain_id IN ('base', 'eth', 'ton', 'sol', 'base_sepolia'));

ALTER TABLE payment_intents
  DROP CONSTRAINT IF EXISTS payment_intents_token_check,
  ADD  CONSTRAINT payment_intents_token_check
       CHECK (token IS NULL OR token IN ('usdt', 'usdc'));
