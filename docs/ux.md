# Payment UX Flow

Crypto payment page for OpenClaw subscriptions. Standalone Next.js SPA hosted on Cloudflare Pages at `pay.agentlabs.cc`, separate from the CryptoPayments API.

## Architecture

```
User (browser)  ──>  Next.js SPA (Cloudflare Pages)  ──>  CryptoPayments API
                          │                                    │
                     wallet SDKs                          on-chain verify
                   (ethers, phantom,                       + webhook to
                     tonconnect)                           OpenClawBot
```

- **SPA** (`/web`): Next.js static export app. Handles UI, wallet connection, tx signing.
- **API**: `/api/config` for chain/token/wallet data, `POST /api/payment` for tx verification.
- **Hosting**: Cloudflare Pages, custom domain `pay.agentlabs.cc`. TonConnect loads `/tonconnect-manifest.json` from the current origin (production fallback `https://pay.agentlabs.cc/tonconnect-manifest.json`).

## Entry Points

1. **Telegram Mini App**: Bot sends a web_app button with `?plan=starter&uid=123456`. Telegram WebApp JS provides `initData` for auth.
2. **Direct link**: `https://pay.agentlabs.cc/pay?plan=starter&uid=123456&idtype=tg`
3. **Checkout session**: `https://pay.agentlabs.cc/checkout/<session_id>` — pre-created via `POST /v1/checkout/sessions`.
4. **Preselected Gram checkout**: `https://pay.agentlabs.cc/pay?uid=123456&plan=starter&chain=ton&token=gram` (optional `exp` and `sig` still apply). `chain` and `token` are case-insensitive UI hints. Unknown values fall back to Base + USDC. `chain=ton_testnet` is honored when `/api/config` lists that chain.

The signed-checkout HMAC covers the payment fields only (`uid`, `plan` or `amountUsd`, `exp`, and the other keys listed in `verifyCheckoutIntent`). Appending `chain` and `token` to a signed `/pay` URL does not change `sig`.

## User Flow

### Step 1 — Choose Network

User picks a blockchain network:

| Network       | Wallet Type     | Chain ID   | Notes          |
|---------------|-----------------|------------|----------------|
| Base          | Any EVM wallet  | `0x2105`   | Default        |
| Ethereum      | Any EVM wallet  | `0x1`      |                |
| Solana        | Phantom         | —          |                |
| TON           | TonConnect      | —          | USDT, USDC, Gram |
| Base Sepolia  | Any EVM wallet  | `0x14a34`  | Testnet only   |
| Ethereum Sepolia | Any EVM wallet | `0xaa36a7` | Testnet only |
| TON Testnet   | TonConnect      | —          | Gram only, `?test=true` |

**Testnet visibility**: Base Sepolia, Ethereum Sepolia, and TON Testnet are hidden by default. They are shown when the URL contains `?test=true`, or when `chain` names a testnet that `/api/config` lists (for example `chain=ton_testnet`). This prevents end users from accidentally selecting a testnet.

### Step 2 — Choose Token

The SPA picker offers USDC (default) and USDT. On TON it also offers Gram. On TON Testnet it offers Gram only. It does not offer aUSD. Optional `?chain=` and `?token=` query params preselect a supported pair on load (`chain=ton&token=gram` opens TON + Gram and shows Connect TON Wallet immediately, or **Pay with Telegram Money** when the page is running inside a Telegram Mini App). What `POST /api/payment` accepts is the table under API Endpoints, which is the server check.

### Step 3 — Connect Wallet & Pay

SPA detects available wallets and shows the appropriate connect button. If no wallet extension is detected, a link to install one is shown below the button.

- **EVM chains** (Base, Ethereum, Base Sepolia): Detects `window.ethereum` -> ethers.js v6 `BrowserProvider`
  - Button labeled **"Connect Wallet"** (works with any EVM wallet — MetaMask, Rabby, Coinbase Wallet, etc.)
  - Auto-switches chain via `wallet_switchEthereumChain`
  - If wallet returns error code `4902` (chain not added), falls back to `wallet_addEthereumChain` with full chain parameters (chainName, rpcUrls, nativeCurrency, blockExplorerUrls)
  - ethers.js v6 wraps the 4902 error three different ways; all are detected
  - **WalletConnect v2** (Telegram WebApp / mobile browsers, where no `window.ethereum` exists): button labeled **"Connect with WalletConnect"**, shown when the build carries a WalletConnect project id (`NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID`, set from the `WALLETCONNECT_PROJECT_ID` repo variable in the deploy workflow's Build step). The session is established via `@walletconnect/ethereum-provider` with the user-selected chain requested at connect time, and the same ethers.js transfer then runs over the WalletConnect provider. A **"WalletConnect docs"** link (https://docs.walletconnect.com/) sits with the EVM connect controls. With no project id configured, the page behaves exactly as the injected-only flow above.
- **Solana**: Detects `window.phantom.solana` -> `connect()`. SPL token transfer via `@solana/spl-token`.
- **TON**: TonConnect UI SDK modal. USDT/USDC use a Jetton transfer via TEP-74 (`@ton/core`). Gram uses a native TON transfer of the locked nanogram amount, with the checkout quote id as the text comment. TonConnect is initialized with `actionsConfiguration.returnStrategy = "back"` so the wallet returns the customer to checkout after approve or decline.
- **Gram in a Telegram Mini App**: when `window.Telegram.WebApp.initData` is present, Gram checkout shows a single **Pay with Telegram Money** button. That button stays disabled until a live quote is locked. If no wallet is connected, mainnet opens the Telegram wallet (`openSingleWalletModal("telegram")`, falling back to the standard modal) and sends after connect. TON testnet always opens the standard wallet list, because Telegram Money is mainnet (`-239`) only. Dismissing the modal or rejecting the transaction restores the button.
- **Gram fallback**: if the customer cannot connect a wallet, the page shows the receiving address, the `ton://transfer/<ADDRESS>?amount=<nanograms>&text=<comment>` deep link, and a QR code of that link. **I've paid** asks the API to locate the incoming transfer by comment. Outside Telegram this fallback stays expanded. Inside a Mini App it is collapsed behind **Pay manually**. Returning to the Mini App (`activated`, Bot API 8.0+) locates the transfer only after the customer has started paying.

**USDT/USDC checkout does not show raw wallet addresses.** Gram checkout shows the receiving address because the deep-link fallback needs it.

### Step 4 — Review & Send

Page shows:
- Plan name + price (fetched from `/api/config` `.prices`)
- For Gram: locked GRAM amount, quote expiry countdown, receiving address
- Connected wallet address (truncated)
- "Pay $X.XX USDC/USDT" button, or "Pay X.XX GRAM" for Gram

User clicks "Pay":
1. SPA constructs ERC-20 `transfer()` (EVM), SPL transfer (Solana), Jetton transfer (TON USDT/USDC), or a native Gram transfer (TON Gram)
2. Wallet popup asks user to sign
3. SPA captures the tx hash from the wallet response

### Step 5 — Verify

SPA sends `POST /api/payment`:

```json
{
  "txHash": "0x...",
  "chainId": "base",
  "token": "usdc",
  "idType": "tg",
  "uid": "123456",
  "plan": "starter",
  "callbackUrl": "https://console.oclawbox.com/crypto/webhook",
  "initData": "<telegram_init_data>"
}
```

API verifies on-chain, sends webhook to OpenClawBot, returns `{ payment: { status: "verified", ... } }`.

### Step 6 — Confirmation

Page shows success state. If opened from Telegram, auto-closes after 3 seconds via `tg.close()`.

## API Endpoints (consumed by SPA)

`POST /api/payment` accepts a `chainId` and `token` only in these pairs (the check in `src/server.ts`). An omitted `token` defaults to `usdt`. `ausd` on any other chain, `gram` on any chain other than `ton` or `ton_testnet`, and any other token value, is `400 {"error":"token must be usdt, usdc, ausd (eth_sepolia only), or gram (ton or ton_testnet only)"}`.

| `chainId` | Accepted `token` |
|---|---|
| `base` | `usdt`, `usdc` |
| `eth` | `usdt`, `usdc` |
| `ton` | `usdt`, `usdc`, `gram` |
| `sol` | `usdt`, `usdc` |
| `base_sepolia` | `usdt`, `usdc` |
| `eth_sepolia` | `usdt`, `usdc`, `ausd` |
| `ton_testnet` | `gram` |

`base_sepolia` and `eth_sepolia` USDT contract entries are `0x`, so `usdt` passes the check and then fails verification. aUSD on `eth_sepolia` is `0xfCCfda616e5107AC579712C5A461397f88e8e3f2`, 6 decimals. Gram is native TON, 9 decimals, no contract. Quote lock: `POST /api/gram/quote`.

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| `GET` | `/api/config` | None | Wallets, prices, tokens, chains |
| `POST` | `/api/gram/quote` | `initData`, `apiKey`, or signed checkout | Lock a Gram quote for 30 minutes |
| `POST` | `/api/gram/locate` | `initData`, `apiKey`, or signed checkout | Find a Gram transfer by quote comment |
| `POST` | `/api/payment` | `initData` or `apiKey` | Submit tx hash for verification |
| `GET` | `/api/payment/:id` | None | Check payment status |
| `GET` | `/v1/checkout/sessions/:id` | API key | Get checkout session details |

## Design

Stripe-like minimal dark theme. Mobile-first (Telegram Mini App). Steps shown as collapsible cards with numbered step headers.
