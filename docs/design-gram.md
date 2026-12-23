# DESIGN: Native Gram payments on TON

This note is the design for accepting native Gram (GRAM) on TON in CryptoPayments.
Product requirements: PRD “Accept payments in Gram via Telegram Money” (2026-12-20).

## Approach

Gram is TON’s native coin (9 decimals, 1 GRAM = 10^9 nanograms, no Jetton master).
It is added as `token: "gram"` on `chainId: "ton"` and, for staging, `chainId: "ton_testnet"`.
Existing USDT/USDC Jetton verification on `ton` is unchanged and still reads `/jetton/transfers`.

Checkout stays on the hosted pay page. There is no in-bot Gram invoice.
A payment link can skip the picker with `chain=ton&token=gram` (case-insensitive).
That pair preselects TON + Gram and shows Connect TON Wallet on first paint, or **Pay with Telegram Money** when checkout is running inside a Telegram Mini App.
`chain=ton_testnet&token=gram` does the same for TON testnet when `/api/config` lists `ton_testnet`.
Unknown `chain` or `token` values fall back to the default Base + USDC selection.
These query params are unsigned UI hints: `verifyCheckoutIntent` still hashes the existing payment fields, so a signed URL keeps working after `chain` and `token` are appended.

Prices stay in USD. When the customer selects Gram, the backend locks a USD→GRAM quote
for the checkout-intent TTL (30 minutes), stores the quote on the payment intent, and
the callback reports `amountUsd` as that locked USD value.

```mermaid
sequenceDiagram
  participant User
  participant Pay as Hosted checkout
  participant API as CryptoPayments API
  participant Rate as Rate sources
  participant TON as TON Center v3
  participant Plat as Platform callback

  User->>Pay: Select TON + Gram
  Pay->>API: POST /api/gram/quote
  API->>Rate: CoinGecko the-open-network, then Coinbase, then Kraken
  Rate-->>API: GRAM/USD (sanity-checked)
  API->>API: Lock nanograms, rate, source, expiry on payment_intent
  API-->>Pay: quoteId, gramAmount, wallet, comment, expiresAt
  Pay-->>User: Show Gram amount, countdown, address, QR, ton:// link
  User->>Pay: TonConnect native transfer (comment = quoteId)
  Pay->>API: POST /api/payment token=gram quoteId txHash
  alt quote already failed / succeeded / canceled
    API-->>Pay: 409, Toncenter not called
  else pending quote
    API->>TON: GET /transactions (not /jetton/transfers)
    TON-->>API: masterchain-final tx
    alt not_found / unconfirmed
      API-->>Pay: 202 pending, quote stays pending
    else bounced / wrong recipient / bad comment
      API-->>Pay: 400, not credited
    else under / over / expired quote
      API->>API: HOLD_AND_PAGE, status failed, hold metadata
      API-->>Pay: 400 Payment held for review
    else amount within 1% and quote live
      API->>API: Record payment, amountUsd = locked quote
      API->>Plat: payment.verified chain=ton token=gram amountUsd
      API-->>Pay: verified
    end
  end
```

Error paths that never credit:

- Quote rate unavailable → `503`, no quote row used for payment.
- `gram` on a non-TON chain → `400`.
- Wrong recipient, bounced, aborted, or a comment that does not match the quote → `400`, quote `failed`.
- Transfer not yet indexed (`not_found`) or not yet masterchain-final (`unconfirmed`) → `202 { status: "pending" }`, quote stays `pending` so checkout can retry or locate.
- Comment present and not equal to the quote id → `400`.
- Underpayment, overpayment (outside 1%), or payment after quote expiry → hold-and-page (`HOLD_AND_PAGE` log, `metadata.hold=true`, status `failed`, no `payment.verified`).
- Replayed `tx_hash` on the same `chain_id` → `409` (`UNIQUE(tx_hash, chain_id)`).
- New `txHash` on a quote whose payment is already terminal (`failed`, `succeeded` / confirmed, or `canceled`) → `409` before any Toncenter call. Pending statuses (`requires_payment_method`, `processing`) still accept a first submission.

## Telegram Mini App TON Connect flow

Inside a Telegram Mini App (`window.Telegram.WebApp.initData`), Gram checkout uses one primary **Pay with Telegram Money** control. The generic Connect TON Wallet button is not rendered beside it. TonConnect is created with `actionsConfiguration: { returnStrategy: "back" }`.

```mermaid
sequenceDiagram
  participant User
  participant MiniApp as Telegram Mini App checkout
  participant TC as TON Connect
  participant Wallet as Telegram Money
  participant API as CryptoPayments API

  User->>MiniApp: Open Gram checkout in Telegram
  MiniApp->>API: POST /api/gram/quote
  API-->>MiniApp: quoteId, nanograms, wallet, comment, expiresAt
  MiniApp-->>User: Pay with Telegram Money (disabled until quote is live)
  User->>MiniApp: Tap Pay with Telegram Money
  alt wallet already connected
    MiniApp->>TC: sendTransaction(native Gram + pi_ comment)
  else disconnected on mainnet
    MiniApp->>TC: openSingleWalletModal("telegram") or openModal()
    TC->>Wallet: Connect Telegram Money
    Wallet-->>TC: account
    MiniApp->>TC: sendTransaction(native Gram + pi_ comment)
  else disconnected on ton_testnet
    MiniApp->>TC: openModal()
    Note over MiniApp,TC: Telegram Money is mainnet -239 only
  end
  Wallet-->>MiniApp: signed BOC
  MiniApp->>API: POST /api/payment token=gram quoteId txHash=BOC
  API-->>MiniApp: verified
```

Mini App checkout keeps the address / QR / `ton://` fallback behind **Pay manually**. Outside Telegram the fallback stays expanded. If the customer dismisses the connect modal or rejects the transaction, the Pay button recovers and no payment is submitted. Returning to the Mini App fires `activated` (Bot API 8.0+). Checkout then calls `POST /api/gram/locate` only after the customer has started paying, so an idle app switch does not flash a transfer-not-found error.

## Rate source and resilience

Primary: CoinGecko `GET /api/v3/simple/price?ids=the-open-network&vs_currencies=usd` (no key).
Fallback: Coinbase `GET /v2/prices/TON-USD/spot` (no key).
Second fallback: Kraken `TONUSD` last trade (no key).

CoinGecko id `gram` is a different asset and is never used.

Rules:

- A print outside `[$0.05, $50]` is discarded.
- If CoinGecko and Coinbase both return a sane print and they diverge by more than 10%, quoting fails closed.
- If every source fails, `POST /api/gram/quote` returns `503`.
- The accepted rate and source name are stored on the payment intent (`quote_rate`, `quote_rate_source`) with `quote_nanograms`, `quote_amount_usd`, and `quote_expires_at`.

Nanograms = ceil(USD / rate × 10^9).

## Database migration

Live apply is manual. Take a backup first:

```bash
pg_dump -Fc -f crypto_payments_pre_gram.dump crypto_payments
```

Confirm constraint names:

```sql
SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'public.payment_intents'::regclass AND contype = 'c';
```

Apply in one transaction:

```bash
psql --single-transaction -f supabase/migrations/20261220120000_add_ton_gram.sql
```

UP (`supabase/migrations/20261220120000_add_ton_gram.sql`):

- `ADD COLUMN IF NOT EXISTS` nullable quote columns.
- Widen `payment_intents_chain_id_check` to include `ton_testnet`.
- Widen `payment_intents_token_check` to include `gram`.

DOWN (`supabase/rollbacks/20261220120000_add_ton_gram.down.sql`):

- Restores the post-aUSD CHECKs.
- Drops the quote columns.
- Fails if any row still has `token = 'gram'` or `chain_id = 'ton_testnet'`. If those rows exist, leave the widened checks in place, or export/remove the rows explicitly, then re-run. Restore from the `pg_dump` if rollback cannot proceed.

`k8s/schema.sql` is updated for fresh installs. The schema-apply Job does not alter an existing database.

## Testnet setup (PRD §8.3)

| Item | Mainnet | Testnet |
|---|---|---|
| `chainId` | `ton` | `ton_testnet` |
| `token` | `gram` | `gram` |
| Wallet env | `WALLET_TON` | `WALLET_TON_TESTNET` (no fallback to mainnet) |
| RPC env | `RPC_TON` default `https://toncenter.com/api/v3` | `RPC_TON_TESTNET` default `https://testnet.toncenter.com/api/v3` |
| Toncenter API key | optional `TONCENTER_API_KEY` → `X-API-Key` | optional `TONCENTER_TESTNET_API_KEY` → `X-API-Key` (never reuses the mainnet key) |
| Checkout visibility | always | `?test=true`, or `chain=ton_testnet` when `/api/config` lists it |

A testnet hash is verified only against the testnet RPC and `WALLET_TON_TESTNET`. The platform continues to refuse testnet chains unless the uid is a reserved test uid (`TESTNET_CRYPTO_CHAINS` must include `ton_testnet` on the platform side).

Toncenter keys are optional. When `TONCENTER_API_KEY` or `TONCENTER_TESTNET_API_KEY` is set, native Gram and TON Jetton lookups send that value as the `X-API-Key` header on the matching network. When unset, requests stay unauthenticated so existing deployments keep working. The two keys stay separate: a missing testnet key does not fall back to the mainnet key.

## Must-block

- `gram` on `base`, `eth`, `sol`, `base_sepolia`, `eth_sepolia` → 400
- Wrong recipient
- Bounced transfer
- Unconfirmed / non-masterchain tx
- Wrong / underpaid amount (hold)
- Overpaid amount outside 1% (hold)
- Expired quote (hold)
- Replayed `tx_hash`
- New `txHash` on a failed or confirmed quote (409, no Toncenter call)
- Testnet tx cannot verify as mainnet (separate RPC + wallet + `chain_id`)

## Must-still-work

- USDT/USDC on Base, Ethereum, TON Jetton, Solana
- aUSD on `eth_sepolia`
- Existing 400 text is updated to list the accepted tokens; previously accepted pairs stay accepted

## Test matrix

| Case | Layer |
|---|---|
| `/api/config` lists `gram` on `ton` and `ton_testnet` | server |
| Quote locks rate, source, nanograms, 30m expiry | server + rates |
| Rate unavailable → 503 | server + rates |
| Sources diverge > 10% → fail closed | rates |
| CoinGecko id `gram` / insane print rejected | rates |
| Native verify uses `/transactions`, not `/jetton/transfers` | verify |
| Happy path credits locked `amountUsd` | server |
| Underpay / overpay / expired → hold, not credited | server |
| Replay → 409 | server |
| New `txHash` on failed or confirmed quote → 409, Toncenter not called | server |
| `X-API-Key` sent when the matching Toncenter key is set; omitted when unset | verify |
| Bounce / wrong recipient / unconfirmed | verify + server |
| `gram` on non-TON → 400 | server |
| Testnet RPC isolation | verify |
| USDT/USDC Base, Eth, TON Jetton, Solana regression | existing + server |
| aUSD `eth_sepolia` regression | existing server |
| Checkout offers TON → Gram, amount, countdown, address, deep link, QR | web |
| `/pay?chain=ton&token=gram` preselects TON + Gram and shows Connect TON Wallet | web |
| Mini App Gram checkout shows one Pay with Telegram Money CTA and collapses fallback | web |
| Non-Telegram Gram checkout keeps the fallback expanded | web |
| Mini App Pay sends a `pi_...` comment BOC and submits it | web |
| TonConnectUIProvider sets `returnStrategy: "back"` | web |
| Pay manually expands the Gram fallback | web |
| Modal dismiss / tx reject restores the Pay button | web |
| `activated` locates only after payment starts and unregisters on unmount | web |
| `ton_testnet` uses `openModal()`, not `openSingleWalletModal("telegram")` | web |
| Unknown `chain`/`token` query values fall back to Base + USDC | web |
| Signed checkout HMAC still verifies when `chain` and `token` are present | server |
| TonConnect native transfer carries comment | web ton helpers |
