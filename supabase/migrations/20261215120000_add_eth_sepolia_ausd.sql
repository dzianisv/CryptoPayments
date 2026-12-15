-- Widen payment_intents checks so Ethereum Sepolia aUSD payments can be stored.
--
-- aUSD (0xfCCfda616e5107AC579712C5A461397f88e8e3f2) is accepted by POST /api/payment
-- only together with chain_id eth_sepolia. The column CHECKs cannot express that
-- pairing; the API does. This migration only adds the two values the insert needs:
-- chain eth_sepolia, token ausd. USDT/USDC and the previously allowed chains stay.
--
-- The inline CHECKs in k8s/schema.sql and supabase/schema.sql are auto-named
-- <table>_<column>_check. DROP + ADD replaces them with the widened set.
-- Fresh installs pick the widened checks up from schema.sql. This file is for a
-- database that already has the old constraints.
--
-- Nothing in this repo applies supabase/migrations on deploy. The CNPG schema
-- Job (k8s/schema-apply-job.yaml) runs k8s/schema.sql once; a completed Job is
-- not re-run, and CREATE TABLE IF NOT EXISTS does not alter an existing CHECK.
-- Apply this file manually (see k8s/README.md and docs/deploy.md).
--
-- Reverse: supabase/rollbacks/20261215120000_add_eth_sepolia_ausd.down.sql

ALTER TABLE payment_intents
  DROP CONSTRAINT IF EXISTS payment_intents_chain_id_check,
  ADD  CONSTRAINT payment_intents_chain_id_check
       CHECK (chain_id IS NULL OR chain_id IN ('base', 'eth', 'ton', 'sol', 'base_sepolia', 'eth_sepolia'));

ALTER TABLE payment_intents
  DROP CONSTRAINT IF EXISTS payment_intents_token_check,
  ADD  CONSTRAINT payment_intents_token_check
       CHECK (token IS NULL OR token IN ('usdt', 'usdc', 'ausd'));
