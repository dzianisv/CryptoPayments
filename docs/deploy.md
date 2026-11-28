# Deployment

The canonical deployment description lives in the AgentPod repo:
**[`docs/crypto.md`](https://github.com/VibeTechnologies/AgentPod/blob/main/docs/crypto.md)**
in [VibeTechnologies/AgentPod](https://github.com/VibeTechnologies/AgentPod).

What lives there: the current architecture and system diagram, the service
URLs (hosted checkout at `https://pay.agentlabs.cc`, backend API at
`https://crypto-payments.agentpod.agentlabs.cc`), the backend's home on the
k3s cluster, and its Postgres database (CloudNativePG cluster
`crypto-payments-db`, namespace `openclawbot`). The Azure Static Web Apps /
Supabase Edge / `pay.oclawbox.com` setup this file previously described is
retired and is not the live deployment.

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
- **Backend manifest (AgentPod repo):**
  `k8s/crypto-payments/deployment.yaml` — Deployment `crypto-payments` in
  namespace `default`, image pinned to a CryptoPayments merge-commit SHA,
  container port 3003. Its `DATABASE_URL` is built from the CNPG-generated
  `crypto-payments-db-app` secret and points at
  `crypto-payments-db-rw.openclawbot.svc.cluster.local` (database
  `crypto_payments`); app configuration comes from the
  `crypto-payments-secret` secret in namespace `default` (secret values are
  not recorded here).
