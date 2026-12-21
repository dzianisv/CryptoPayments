# Deployment

The canonical deployment description lives in the AgentPod repo:
**[`docs/crypto.md`](https://github.com/VibeTechnologies/AgentPod/blob/main/docs/crypto.md)**
in [VibeTechnologies/AgentPod](https://github.com/VibeTechnologies/AgentPod).

What lives there: the current architecture and system diagram, the service
URLs (hosted checkout at `https://pay.agentlabs.cc`, backend API at
`https://crypto-payments.agentpod.agentlabs.cc`), the backend's home on the
k3s control-plane cluster, and its Postgres database (CloudNativePG cluster
`crypto-payments-db`, namespace `cryptopayments`). The Azure Static Web Apps /
Supabase Edge / `pay.oclawbox.com` setup this file previously described is
retired and is not the live deployment. The namespace `openclawbot` / `default`
placement described in older copies of this file was superseded by the T4
move (platform #416); the manifests now live in this repo's `k8s/`.

## CryptoPayments-local specifics

- **Pay site (this repo, `web/`):** workflow `.github/workflows/pay-deploy.yml`
  ("Deploy payment SPA to Cloudflare Pages") builds `web/` with pnpm and
  deploys it with Wrangler to the Cloudflare Pages project `agentlabs-pay`,
  which serves `pay.agentlabs.cc`. It runs on pushes to `main` that touch
  `web/**` or `pnpm-lock.yaml`, and on `workflow_dispatch`; pull requests
  build only (the deploy step is skipped).
- **API image (this repo):** workflow `.github/workflows/docker.yml` builds
  the API image and, on pushes to `main`, pushes it to GHCR as
  `ghcr.io/dzianisv/crypto-payments:<commit-sha>` (no `latest` tag; pull
  requests build but do not push).
- **Backend manifest (this repo, `k8s/`):** `k8s/deployment.yaml` —
  Deployment `crypto-payments` in namespace `cryptopayments`, image pinned
  to a CryptoPayments commit SHA (currently
  `ghcr.io/dzianisv/crypto-payments:929f68743a4572d34515e73090e29946c2fa48f8`),
  container port 3003. `docker.yml` publishes a new tag on push to `main`.
  It does not roll the Deployment. Nothing in this repo's workflows, and
  nothing in `VibeTechnologies/infra`, applies `k8s/`. `k8s/kustomization.yaml`
  records that the old AgentPod `deploy.yml` "Deploy crypto-payments" step
  was retired with platform #416. Apply is manual:
  `kubectl kustomize k8s/ | kubectl apply -f -` with the control-plane
  kubeconfig (context `openclaw-k3s-controlplane`;
  `VibeTechnologies/infra` `docs/shared-infra.md` calls this cluster A),
  after substituting `__CONTROLPLANE_IP__` in the IngressRoute. See
  `k8s/README.md`.
  `DATABASE_URL` is built from the CNPG-generated
  `crypto-payments-db-app` secret and points at
  `crypto-payments-db-rw.cryptopayments.svc.cluster.local` (database
  `crypto_payments`). App configuration comes from the
  `crypto-payments-secret` secret in namespace `cryptopayments` (secret
  values are not recorded here).

## Schema changes

`supabase/migrations/` is not applied on deploy. Supabase Edge is retired.
The only schema apply in the live path is the one-shot Job
`crypto-payments-schema-apply` (`k8s/schema-apply-job.yaml`), which runs
`psql --single-transaction -f /schema/schema.sql` from the
`crypto-payments-schema` ConfigMap (`k8s/schema.sql`). A completed Job is
not re-run by a later `kubectl apply`, and `schema.sql` uses
`CREATE TABLE IF NOT EXISTS`, so it does not alter CHECKs on a database
that already exists.

A later migration (for example
`supabase/migrations/20261215120000_add_eth_sepolia_ausd.sql` or
`supabase/migrations/20261220120000_add_ton_gram.sql`) has to be
applied by hand against database `crypto_payments` on CNPG Cluster
`crypto-payments-db`, after a `pg_dump`. Apply with
`psql --single-transaction`. Confirm live CHECK names first (see
`k8s/README.md`). The reverse SQL for Gram is
`supabase/rollbacks/20261220120000_add_ton_gram.down.sql`; it fails if
`gram` or `ton_testnet` rows exist. The reverse SQL for aUSD is
`supabase/rollbacks/20261215120000_add_eth_sepolia_ausd.down.sql`.
`k8s/schema.sql` is updated in the same change so a fresh install matches;
that update does not migrate the live database.

Gram testnet (`chainId: ton_testnet`) needs `WALLET_TON_TESTNET` and
optionally `RPC_TON_TESTNET` (default `https://testnet.toncenter.com/api/v3`).
It must not reuse `WALLET_TON`. Design: `docs/design-gram.md`.

Toncenter API keys are optional. Set `TONCENTER_API_KEY` for mainnet
(`RPC_TON`) and `TONCENTER_TESTNET_API_KEY` for testnet (`RPC_TON_TESTNET`).
When set, the API sends the matching key as the `X-API-Key` header. When
unset, requests stay on the public Toncenter endpoints. The keys stay
separate: testnet does not fall back to `TONCENTER_API_KEY`. These env vars
are listed in `.env.example`. Adding them to the live `crypto-payments-secret`
and Deployment is an operator step and is not done by this repo's workflows.
