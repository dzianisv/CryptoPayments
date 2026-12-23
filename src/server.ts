import { Hono, type Context } from "hono";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cors } from "hono/cors";
import {
  loadConfig,
  type ChainId,
  type TokenId,
  TOKEN_ADDRESSES,
  SUPPORTED_CHAINS,
  ACCEPTED_TOKEN_ERROR,
  isAcceptedPaymentPair,
  isGramChain,
} from "./config.js";
import {
  createDB,
  pingDb,
  type DB,
  // Legacy compat
  insertPayment,
  getPaymentById,
  getPaymentByTx,
  getPaymentsByUser,
  markPaymentVerified,
  markPaymentFailed,
  markPaymentHeld,
  attachTxToPaymentIntent,
  // Stripe-like API
  getOrCreateCustomer,
  getCustomerById,
  updateCustomer,
  listCustomers,
  createInvoice,
  getInvoiceById,
  getInvoiceWithLineItems,
  listInvoices,
  addInvoiceLineItem,
  finalizeInvoice,
  voidInvoice,
  createPaymentIntent,
  getPaymentIntentById,
  listPaymentIntents,
  updatePaymentIntentStatus,
  createCheckoutSession,
  getCheckoutSessionById,
  completeCheckoutSession,
  listWebhookEvents,
  createWebhookEvent,
  type PaymentRecord,
} from "./db.js";
import { verifyTransfer, resolveplan, verifyTonNativeTransfer, findTonNativeTransferByComment } from "./verify.js";
import {
  fetchGramUsdRate,
  usdToNanograms,
  nanogramsToGram,
  gramAmountWithinTolerance,
  GramRateUnavailable,
  GRAM_QUOTE_TTL_SECONDS,
} from "./rates.js";
import { gramWalletForChain } from "./gram.js";
import { verifyTelegramInitData } from "./telegram.js";
import {
  b64EncodeJson,
  buildPaymentRequired,
  buildSettlementReceipt,
  facilitatorSettle,
  facilitatorVerify,
  FacilitatorUnavailable,
  normalizePaymentHeader,
  x402Network,
  x402PayTo,
  x402PriceUsd,
  type NormalizedPayment,
  type SettleResult,
  type VerifyResult,
} from "./x402.js";

const config = loadConfig();
const db = createDB(config.databaseUrl);

// ── App factory (for testing) ────────────────────────────────────────────────

export function createApp(injectedDb?: DB) {
  const appDb = injectedDb ?? db;
  const app = new Hono();

  // ── Middleware ──────────────────────────────────────────────────────────────

  app.use("/api/*", cors({ origin: "*" }));
  app.use("/v1/*", cors({ origin: "*" }));
  app.use("/x402/*", cors({ origin: "*" }));

  app.use("*", async (c, next) => {
    const start = Date.now();
    await next();
    const ms = Date.now() - start;
    console.log(`${c.req.method} ${c.req.path} ${c.res.status} ${ms}ms`);
  });

  // ── API key auth middleware helper ─────────────────────────────────────────

  function requireApiKey(c: Context): boolean {
    if (!config.apiKey) return true;
    const provided = c.req.header("x-api-key") ?? c.req.query("api_key");
    return provided === config.apiKey;
  }

  function verifyCheckoutIntent(input: {
    uid: string;
    plan?: string;
    topup?: string;
    callbackUrl?: string;
    tenantType?: string;
    vmProvider?: string;
    hostType?: string;
    deploymentType?: string;
    amountUsd?: string;
    exp?: string;
    sig?: string;
  }): boolean {
    if (!config.checkoutSecret || !input.exp || !input.sig) return false;
    const exp = Number(input.exp);
    if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
    // HMAC covers the signed payment fields only. Optional /pay UI hints such as
    // `chain` and `token` are not part of the canonical string, so appending
    // them to a signed checkout URL does not invalidate `sig`.
    const params = new URLSearchParams();
    if (input.plan) params.set("plan", input.plan);
    if (input.topup) params.set("topup", input.topup);
    params.set("uid", input.uid);
    params.set("idtype", "tg");
    if (input.amountUsd) params.set("amountUsd", input.amountUsd);
    params.set("exp", input.exp);
    if (input.callbackUrl) params.set("callback", input.callbackUrl);
    if (input.tenantType) {
      params.set("tenantType", input.tenantType);
      params.set("tenant", input.tenantType);
    }
    if (input.vmProvider) params.set("vmp", input.vmProvider);
    if (input.hostType) params.set("hostType", input.hostType);
    if (input.deploymentType) params.set("deploymentType", input.deploymentType);
    const canonical = [...params.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join("\n");
    const expected = createHmac("sha256", config.checkoutSecret)
      .update(canonical)
      .digest("hex");
    const expectedBuffer = Buffer.from(expected);
    const actualBuffer = Buffer.from(input.sig);
    return expectedBuffer.length === actualBuffer.length && timingSafeEqual(expectedBuffer, actualBuffer);
  }

  // ══════════════════════════════════════════════════════════════════════════
  // LEGACY API (backward compatible)
  // ══════════════════════════════════════════════════════════════════════════

  // ── Health ──────────────────────────────────────────────────────────────────
  // DB ping: Traefik must never route to a pod that 500s every DB call (#6101 §3).
  // Liveness stays process-only (a DB outage must NOT crash-loop the pod) — the
  // livenessProbe is a tcpSocket; only this readiness signal carries the DB.

  app.get("/api/health", async (c) => {
    const dbOk = await pingDb(appDb);
    if (!dbOk) {
      return c.json({ ok: false, error: "database unreachable" }, 503);
    }
    return c.json({ ok: true, chains: SUPPORTED_CHAINS, tokens: ["usdt", "usdc", "ausd", "gram"] });
  });

  // ── Public config ──────────────────────────────────────────────────────────

  app.get("/api/config", (c) => {
    return c.json({
      wallets: config.wallets,
      prices: config.prices,
      tokens: TOKEN_ADDRESSES,
      chains: SUPPORTED_CHAINS,
    });
  });

  function resolveGramAmountUsd(input: {
    plan?: string;
    topup?: string;
    amountUsd?: string;
    checkoutIntentVerified: boolean;
  }): number | null {
    if (input.amountUsd) {
      const n = Number(input.amountUsd);
      if (Number.isFinite(n) && n > 0) return n;
    }
    if (input.plan && config.prices[input.plan as keyof typeof config.prices] != null) {
      return config.prices[input.plan as keyof typeof config.prices];
    }
    return null;
  }

  async function authenticateCheckoutBody(body: {
    uid: string;
    plan?: string;
    topup?: string;
    callbackUrl?: string;
    tenantType?: string;
    vmProvider?: string;
    hostType?: string;
    deploymentType?: string;
    amountUsd?: string;
    exp?: string;
    sig?: string;
    initData?: string;
    apiKey?: string;
    idType?: "tg" | "email";
  }): Promise<{ authed: boolean; checkoutIntentVerified: boolean; uid: string; idType: "tg" | "email"; error?: { message: string; status: 401 } }> {
    let uid = body.uid;
    let idType = body.idType ?? "tg";
    if (body.initData && config.telegramBotToken) {
      const result = await verifyTelegramInitData(body.initData, config.telegramBotToken);
      if (!result.valid) {
        return { authed: false, checkoutIntentVerified: false, uid, idType, error: { message: "Invalid Telegram initData", status: 401 } };
      }
      if (result.user) {
        idType = "tg";
        uid = String(result.user.id);
      }
      return { authed: true, checkoutIntentVerified: false, uid, idType };
    }
    if (body.apiKey) {
      if (!config.apiKey || body.apiKey !== config.apiKey) {
        return { authed: false, checkoutIntentVerified: false, uid, idType, error: { message: "Invalid API key", status: 401 } };
      }
      return { authed: true, checkoutIntentVerified: false, uid, idType };
    }
    if (verifyCheckoutIntent(body)) {
      return { authed: true, checkoutIntentVerified: true, uid, idType };
    }
    return { authed: false, checkoutIntentVerified: false, uid, idType, error: { message: "Authentication required", status: 401 } };
  }

  // ── Gram quote (locks USD→GRAM for the checkout-intent TTL) ───────────────

  app.post("/api/gram/quote", async (c) => {
    const body = await c.req.json<{
      chainId: ChainId;
      token?: TokenId;
      idType: "tg" | "email";
      uid: string;
      plan?: string;
      topup?: string;
      amountUsd?: string;
      callbackUrl?: string;
      initData?: string;
      apiKey?: string;
      exp?: string;
      sig?: string;
      tenantType?: string;
      vmProvider?: string;
      hostType?: string;
      deploymentType?: string;
    }>();

    const auth = await authenticateCheckoutBody(body);
    if (!auth.authed) {
      return c.json({ error: auth.error?.message ?? "Authentication required" }, 401);
    }
    if (!body.chainId || !isGramChain(body.chainId)) {
      return c.json({ error: ACCEPTED_TOKEN_ERROR }, 400);
    }
    if (body.token && body.token !== "gram") {
      return c.json({ error: ACCEPTED_TOKEN_ERROR }, 400);
    }
    if (!auth.uid) {
      return c.json({ error: "uid is required" }, 400);
    }

    const wallet = gramWalletForChain(config, body.chainId);
    if (!wallet) {
      return c.json({ error: `No wallet configured for chain ${body.chainId}` }, 503);
    }

    const amountUsd = resolveGramAmountUsd({
      plan: body.plan,
      topup: body.topup,
      amountUsd: body.amountUsd,
      checkoutIntentVerified: auth.checkoutIntentVerified,
    });
    if (amountUsd == null) {
      return c.json({ error: "amountUsd or a supported plan is required" }, 400);
    }

    let rate;
    try {
      rate = await fetchGramUsdRate();
    } catch (err) {
      const msg = err instanceof GramRateUnavailable ? err.message : "GRAM/USD rate unavailable";
      return c.json({ error: msg }, 503);
    }

    const nanograms = usdToNanograms(amountUsd, rate.rate);
    const nowSec = Math.floor(Date.now() / 1000);
    let expiresAtSec = nowSec + GRAM_QUOTE_TTL_SECONDS;
    if (body.exp) {
      const intentExp = Number(body.exp);
      if (Number.isFinite(intentExp)) expiresAtSec = Math.min(expiresAtSec, intentExp);
    }
    if (expiresAtSec <= nowSec) {
      return c.json({ error: "Checkout intent has expired" }, 400);
    }
    const expiresAt = new Date(expiresAtSec * 1000).toISOString();

    const customer = await getOrCreateCustomer(appDb, auth.idType, auth.uid);
    const pi = await createPaymentIntent(appDb, {
      customerId: customer.id,
      amount: Math.round(amountUsd * 100),
      chainId: body.chainId,
      token: "gram",
      planId: body.topup ? undefined : body.plan,
      description: "Gram quote",
      metadata: {
        gramQuote: true,
        uid: auth.uid,
        idType: auth.idType,
        topup: body.topup ?? null,
        callbackUrl: body.callbackUrl ?? null,
      },
      quoteRate: rate.rate,
      quoteRateSource: rate.source,
      quoteNanograms: nanograms,
      quoteExpiresAt: expiresAt,
      quoteAmountUsd: amountUsd,
    });

    return c.json({
      quoteId: pi.stripe_id,
      chainId: body.chainId,
      token: "gram",
      amountUsd,
      gramUsdRate: rate.rate,
      rateSource: rate.source,
      nanograms,
      gramAmount: nanogramsToGram(nanograms),
      expiresAt,
      expiresInSeconds: expiresAtSec - nowSec,
      wallet,
      comment: pi.stripe_id,
      decimals: 9,
    });
  });

  app.post("/api/gram/locate", async (c) => {
    const body = await c.req.json<{
      quoteId: string;
      chainId: ChainId;
      idType: "tg" | "email";
      uid: string;
      plan?: string;
      topup?: string;
      amountUsd?: string;
      callbackUrl?: string;
      initData?: string;
      apiKey?: string;
      exp?: string;
      sig?: string;
      tenantType?: string;
      vmProvider?: string;
      hostType?: string;
      deploymentType?: string;
    }>();

    const auth = await authenticateCheckoutBody(body);
    if (!auth.authed) {
      return c.json({ error: auth.error?.message ?? "Authentication required" }, 401);
    }
    if (!body.quoteId || !body.chainId || !isGramChain(body.chainId)) {
      return c.json({ error: "quoteId and a TON chainId are required" }, 400);
    }
    const quote = await getPaymentIntentById(appDb, body.quoteId);
    if (!quote || quote.token !== "gram") {
      return c.json({ error: "Gram quote not found" }, 404);
    }
    // Pending quotes (including those waiting on Toncenter indexing) stay
    // locatable so checkout can poll until the transfer is masterchain-final.
    if (quote.status === "succeeded" && quote.tx_hash) {
      return c.json({ txHash: quote.tx_hash, comment: quote.stripe_id, status: "verified" });
    }
    const found = await findTonNativeTransferByComment(body.quoteId, body.chainId, config);
    if (!found.ok) {
      return c.json({
        status: "pending",
        error: "Transfer not found yet",
        reason: found.reason,
      }, 404);
    }
    return c.json({ txHash: found.transfer.txHash, comment: found.transfer.comment });
  });

  // ── Submit tx hash for verification (legacy) ───────────────────────────────

  app.post("/api/payment", async (c) => {
    const body = await c.req.json<{
      txHash: string;
      chainId: ChainId;
      token: TokenId;
      idType: "tg" | "email";
      uid: string;
      plan?: string;
      topup?: string;
      tenantType?: "personal" | "team";
      vmProvider?: "azure" | "hetzner";
      hostType?: "vps";
      deploymentType?: string;
      amountUsd?: string;
      callbackUrl?: string;
      initData?: string;
      apiKey?: string;
      exp?: string;
      sig?: string;
      quoteId?: string;
    }>();

    // ── Auth (optional but recommended) ──
    let authed = false;
    let checkoutIntentVerified = false;
    if (body.initData && config.telegramBotToken) {
      const result = await verifyTelegramInitData(body.initData, config.telegramBotToken);
      if (!result.valid) {
        return c.json({ error: "Invalid Telegram initData" }, 401);
      }
      if (result.user) {
        body.idType = "tg";
        body.uid = String(result.user.id);
      }
      authed = true;
    } else if (body.apiKey) {
      if (!config.apiKey || body.apiKey !== config.apiKey) {
        return c.json({ error: "Invalid API key" }, 401);
      }
      authed = true;
    } else if (verifyCheckoutIntent(body)) {
      authed = true;
      checkoutIntentVerified = true;
    }
    if (!authed) {
      return c.json({ error: "Authentication required" }, 401);
    }

    // ── Validate inputs ──
    if (!body.txHash || typeof body.txHash !== "string") {
      return c.json({ error: "txHash is required" }, 400);
    }
    if (!body.chainId || !SUPPORTED_CHAINS.includes(body.chainId)) {
      return c.json({ error: "chainId must be base, eth, ton, sol, base_sepolia, eth_sepolia, or ton_testnet" }, 400);
    }
    if (!body.idType || !["tg", "email"].includes(body.idType)) {
      return c.json({ error: "idType must be 'tg' or 'email'" }, 400);
    }
    if (!body.uid) {
      return c.json({ error: "uid is required" }, 400);
    }

    const token = body.token || "usdt";
    // USDT/USDC stay accepted on every chain they already were. aUSD is
    // eth_sepolia only. Gram is native TON only (mainnet or testnet).
    if (!isAcceptedPaymentPair(body.chainId, token)) {
      return c.json({ error: ACCEPTED_TOKEN_ERROR }, 400);
    }

    if (token === "gram") {
      return handleGramPayment(c, appDb, body, token);
    }

    // ── Duplicate check ──
    const existing = await getPaymentByTx(appDb, body.txHash, body.chainId);
    if (existing) {
      return c.json({ error: "Transaction already submitted", payment: existing }, 409);
    }

    // ── Insert pending payment ──
    const payment = await insertPayment(appDb, {
      idType: body.idType,
      uid: body.uid,
      txHash: body.txHash,
      chainId: body.chainId,
      token,
      amountRaw: "0",
      amountUsd: 0,
      planId: body.plan ?? undefined,
    });

    // ── Verify on-chain ──
    try {
      const result = await verifyTransfer(body.txHash, body.chainId, config);

      if (!result) {
        await markPaymentFailed(appDb, payment.id);
        const updated = await getPaymentById(appDb, payment.id);
        return c.json({ payment: updated, error: "Transfer not found or not to our wallet" }, 400);
      }

      const planId = resolveplan(result.amountUsd, config.prices);
      const signedAmountUsd = Number(body.amountUsd);
      const matchesSignedIntentAmount = checkoutIntentVerified &&
        body.plan &&
        Number.isFinite(signedAmountUsd) &&
        Math.abs(result.amountUsd - signedAmountUsd) < 0.01;
      const verifiedPlanId = body.topup
        ? undefined
        : matchesSignedIntentAmount
          ? body.plan
          : planId;
      if (!body.topup && body.plan && verifiedPlanId !== body.plan) {
        await markPaymentFailed(appDb, payment.id);
        return c.json({ error: "Verified amount does not match requested plan", payment: await getPaymentById(appDb, payment.id) }, 400);
      }
      if (!body.topup && !verifiedPlanId) {
        await markPaymentFailed(appDb, payment.id);
        return c.json({ error: "Verified amount does not match a supported plan", payment: await getPaymentById(appDb, payment.id) }, 400);
      }

      await markPaymentVerified(appDb, payment.id, {
        fromAddress: result.from,
        toAddress: result.to,
        amountRaw: result.amountRaw,
        amountUsd: result.amountUsd,
        blockNumber: result.blockNumber,
        planId: verifiedPlanId ?? undefined,
      });

      const verified = await getPaymentById(appDb, payment.id);

      // ── Send webhook callback ──
      if (body.callbackUrl && config.callbackSecret && verified) {
        sendCallback(body.callbackUrl, verified, {
          topup: body.topup,
          tenantType: body.tenantType,
          vmProvider: body.vmProvider,
          hostType: body.hostType,
          deploymentType: body.deploymentType,
        }).catch((err) =>
          console.error("Callback error:", err),
        );
      }

      return c.json({ payment: verified });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await markPaymentFailed(appDb, payment.id);
      return c.json(
        { error: `Verification failed: ${msg}`, payment: await getPaymentById(appDb, payment.id) },
        500,
      );
    }
  });

  async function handleGramPayment(
    c: Context,
    appDb: DB,
    body: {
      txHash: string;
      chainId: ChainId;
      token: TokenId;
      idType: "tg" | "email";
      uid: string;
      plan?: string;
      topup?: string;
      tenantType?: "personal" | "team";
      vmProvider?: "azure" | "hetzner";
      hostType?: "vps";
      deploymentType?: string;
      amountUsd?: string;
      callbackUrl?: string;
      quoteId?: string;
    },
    token: TokenId,
  ) {
    if (!isGramChain(body.chainId)) {
      return c.json({ error: ACCEPTED_TOKEN_ERROR }, 400);
    }
    if (!body.quoteId) {
      return c.json({ error: "quoteId is required for gram payments" }, 400);
    }

    const quote = await getPaymentIntentById(appDb, body.quoteId);
    if (!quote || quote.token !== "gram" || quote.chain_id !== body.chainId) {
      return c.json({ error: "Gram quote not found" }, 400);
    }
    // Terminal quotes must not be reused: a later txHash would otherwise
    // re-hit Toncenter and could overwrite a failed or confirmed payment.
    if (quote.status === "succeeded" || quote.status === "failed" || quote.status === "canceled") {
      return c.json({
        error: quote.status === "succeeded" ? "Transaction already submitted" : "Quote is no longer pending",
        payment: await getPaymentById(appDb, quote.stripe_id),
      }, 409);
    }

    const quotedNanograms = quote.quote_nanograms;
    const quotedUsd = Number(quote.quote_amount_usd ?? quote.amount / 100);
    if (!quotedNanograms || !Number.isFinite(quotedUsd)) {
      return c.json({ error: "Gram quote is missing locked amount" }, 400);
    }

    const existing = await getPaymentByTx(appDb, body.txHash, body.chainId);
    // A pending quote may already hold this hash from an earlier submit that
    // returned 202 while Toncenter had not indexed the transfer yet. Re-check
    // instead of treating that retry as a duplicate.
    const retryingPendingQuote = Boolean(
      existing && existing.id === quote.stripe_id && existing.status === "pending",
    );
    if (existing && !retryingPendingQuote) {
      return c.json({ error: "Transaction already submitted", payment: existing }, 409);
    }

    if (!retryingPendingQuote) {
      try {
        await attachTxToPaymentIntent(appDb, quote.stripe_id, body.txHash, body.chainId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("duplicate key") || msg.includes("unique constraint")) {
          return c.json({ error: "Transaction already submitted" }, 409);
        }
        throw err;
      }
    }

    const paymentId = quote.stripe_id;

    try {
      const native = await verifyTonNativeTransfer(body.txHash, body.chainId, config);
      if (!native.ok) {
        const pendingReasons = new Set(["not_found", "unconfirmed"]);
        const reasonText: Record<string, string> = {
          not_found: "Transfer not found or not to our wallet",
          unconfirmed: "Transaction is not masterchain-final",
          wrong_recipient: "Transfer recipient does not match our wallet",
          bounced: "Transfer was bounced",
          aborted: "Transfer was aborted",
          no_wallet: "No wallet configured for chain",
        };
        // TON Connect returns a signed BOC before Toncenter indexes the
        // transfer / masterchain finality. Keep the quote pending so the
        // payer can retry, locate, or poll until the transfer is final.
        if (pendingReasons.has(native.reason)) {
          const pending = await getPaymentById(appDb, paymentId);
          return c.json({
            status: "pending",
            reason: native.reason,
            message: reasonText[native.reason],
            payment: pending,
          }, 202);
        }
        await markPaymentFailed(appDb, paymentId);
        const updated = await getPaymentById(appDb, paymentId);
        return c.json({ payment: updated, error: reasonText[native.reason] ?? "Transfer not found or not to our wallet" }, 400);
      }

      const result = native.transfer;
      if (result.comment && result.comment !== body.quoteId) {
        await markPaymentFailed(appDb, paymentId);
        return c.json({
          error: "Transfer comment does not match checkout reference",
          payment: await getPaymentById(appDb, paymentId),
        }, 400);
      }

      const expiresAt = quote.quote_expires_at ? Date.parse(quote.quote_expires_at) : 0;
      const expired = !expiresAt || Date.now() > expiresAt;
      const amountOk = gramAmountWithinTolerance(result.amountRaw, quotedNanograms);

      if (expired || !amountOk) {
        const reason = expired
          ? "expired_quote"
          : BigInt(result.amountRaw) < BigInt(quotedNanograms)
            ? "underpayment"
            : "overpayment";
        console.error(
          "HOLD_AND_PAGE",
          JSON.stringify({
            paymentId,
            txHash: result.txHash,
            chainId: body.chainId,
            token,
            reason,
            receivedNanograms: result.amountRaw,
            quotedNanograms,
            quoteExpiresAt: quote.quote_expires_at,
          }),
        );
        await markPaymentHeld(appDb, paymentId, {
          reason,
          receivedNanograms: result.amountRaw,
          quotedNanograms,
          txHash: result.txHash,
        });
        return c.json({
          error: "Payment held for review",
          hold: true,
          reason,
          payment: await getPaymentById(appDb, paymentId),
        }, 400);
      }

      const planId = body.topup ? undefined : (body.plan ?? quote.plan_id ?? undefined);

      await markPaymentVerified(appDb, paymentId, {
        fromAddress: result.from,
        toAddress: result.to,
        amountRaw: result.amountRaw,
        amountUsd: quotedUsd,
        blockNumber: result.blockNumber,
        planId,
      });

      const verified = await getPaymentById(appDb, paymentId);

      if (body.callbackUrl && config.callbackSecret && verified) {
        sendCallback(body.callbackUrl, verified, {
          topup: body.topup,
          tenantType: body.tenantType,
          vmProvider: body.vmProvider,
          hostType: body.hostType,
          deploymentType: body.deploymentType,
        }).catch((err) =>
          console.error("Callback error:", err),
        );
      }

      return c.json({ payment: verified });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Toncenter / network errors are not a terminal payment failure. Leave
      // the quote pending so a later retry can verify once the indexer recovers.
      return c.json(
        {
          status: "pending",
          error: `Verification failed: ${msg}`,
          payment: await getPaymentById(appDb, paymentId),
        },
        202,
      );
    }
  }

  // ── Check payment status (legacy) ──────────────────────────────────────────

  app.get("/api/payment/:id", async (c) => {
    if (!requireApiKey(c)) {
      return c.json({ error: "Unauthorized" }, 401);
    }

    const id = c.req.param("id");
    // Legacy: try as a stripe_id (pi_...) or number
    const numId = Number(id);
    if (!id.startsWith("pi_") && Number.isNaN(numId)) {
      return c.json({ error: "Invalid payment ID" }, 400);
    }

    const payment = await getPaymentById(appDb, id);
    if (!payment) return c.json({ error: "Payment not found" }, 404);

    return c.json({ payment });
  });

  // ── User payment history (legacy) ──────────────────────────────────────────

  app.get("/api/payments", async (c) => {
    if (!requireApiKey(c)) {
      return c.json({ error: "Unauthorized" }, 401);
    }

    const idType = c.req.query("idtype");
    const uid = c.req.query("uid");

    if (!idType || !uid) {
      return c.json({ error: "Query params idtype and uid are required" }, 400);
    }

    const payments = await getPaymentsByUser(appDb, idType, uid);
    return c.json({ payments });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // STRIPE-LIKE v1 API
  // ══════════════════════════════════════════════════════════════════════════

  // ── Customers ──────────────────────────────────────────────────────────────

  app.post("/v1/customers", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json<{
      id_type: "tg" | "email";
      uid: string;
      name?: string;
      email?: string;
      metadata?: Record<string, unknown>;
    }>();

    if (!body.id_type || !body.uid) {
      return c.json({ error: "id_type and uid are required" }, 400);
    }

    const customer = await getOrCreateCustomer(appDb, body.id_type, body.uid);
    // Apply optional fields if provided
    if (body.name || body.email || body.metadata) {
      const updated = await updateCustomer(appDb, customer.id, {
        name: body.name,
        email: body.email,
        metadata: body.metadata,
      });
      return c.json(updated);
    }
    return c.json(customer);
  });

  app.get("/v1/customers/:id", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    const customer = await getCustomerById(appDb, c.req.param("id"));
    if (!customer) return c.json({ error: "Customer not found" }, 404);
    return c.json(customer);
  });

  app.get("/v1/customers", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    const limit = Number(c.req.query("limit")) || 10;
    const offset = Number(c.req.query("offset")) || 0;
    const data = await listCustomers(appDb, { limit, offset });
    return c.json({ object: "list", data, has_more: data.length === limit });
  });

  // ── Invoices ───────────────────────────────────────────────────────────────

  app.post("/v1/invoices", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json<{
      customer_id: string;
      plan_id?: string;
      description?: string;
      footer?: string;
      metadata?: Record<string, unknown>;
      due_date?: string;
    }>();

    if (!body.customer_id) {
      return c.json({ error: "customer_id is required" }, 400);
    }

    const invoice = await createInvoice(appDb, {
      customerId: body.customer_id,
      planId: body.plan_id,
      description: body.description,
      footer: body.footer,
      metadata: body.metadata,
      dueDate: body.due_date,
    });
    return c.json(invoice);
  });

  app.get("/v1/invoices/:id", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    const expand = c.req.query("expand");
    if (expand === "line_items") {
      const invoice = await getInvoiceWithLineItems(appDb, c.req.param("id"));
      if (!invoice) return c.json({ error: "Invoice not found" }, 404);
      return c.json(invoice);
    }
    const invoice = await getInvoiceById(appDb, c.req.param("id"));
    if (!invoice) return c.json({ error: "Invoice not found" }, 404);
    return c.json(invoice);
  });

  app.get("/v1/invoices", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    const limit = Number(c.req.query("limit")) || 10;
    const offset = Number(c.req.query("offset")) || 0;
    const customerId = c.req.query("customer_id");
    const status = c.req.query("status");
    const data = await listInvoices(appDb, { customerId: customerId ?? undefined, status: status ?? undefined, limit, offset });
    return c.json({ object: "list", data, has_more: data.length === limit });
  });

  app.post("/v1/invoices/:id/finalize", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    try {
      const invoice = await finalizeInvoice(appDb, c.req.param("id"));
      return c.json(invoice);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/v1/invoices/:id/void", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    try {
      const invoice = await voidInvoice(appDb, c.req.param("id"));
      return c.json(invoice);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/v1/invoices/:id/line_items", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json<{
      description: string;
      amount: number;
      quantity?: number;
      metadata?: Record<string, unknown>;
    }>();

    if (!body.description || body.amount == null) {
      return c.json({ error: "description and amount are required" }, 400);
    }

    try {
      const item = await addInvoiceLineItem(appDb, c.req.param("id"), body);
      return c.json(item);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // ── Invoice HTML rendering (deprecated — use SPA) ──────────────────────────
  // HTML rendering moved to the Next.js SPA. This route returns JSON only.
  app.get("/v1/invoices/:id/html", async (c) => {
    const invoice = await getInvoiceWithLineItems(appDb, c.req.param("id"));
    if (!invoice) return c.json({ error: "Invoice not found" }, 404);
    return c.json({ error: "HTML rendering removed. Use the SPA at /pay or the JSON API at /v1/invoices/:id" }, 410);
  });

  // ── Payment Intents ────────────────────────────────────────────────────────

  app.post("/v1/payment_intents", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json<{
      customer_id?: string;
      invoice_id?: string;
      amount: number;
      chain_id?: string;
      token?: string;
      plan_id?: string;
      description?: string;
      metadata?: Record<string, unknown>;
    }>();

    if (body.amount == null) {
      return c.json({ error: "amount is required" }, 400);
    }

    const pi = await createPaymentIntent(appDb, {
      customerId: body.customer_id,
      invoiceId: body.invoice_id,
      amount: body.amount,
      chainId: body.chain_id,
      token: body.token,
      planId: body.plan_id,
      description: body.description,
      metadata: body.metadata,
    });
    return c.json(pi);
  });

  app.get("/v1/payment_intents/:id", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    const pi = await getPaymentIntentById(appDb, c.req.param("id"));
    if (!pi) return c.json({ error: "Payment intent not found" }, 404);
    return c.json(pi);
  });

  app.get("/v1/payment_intents", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    const limit = Number(c.req.query("limit")) || 10;
    const offset = Number(c.req.query("offset")) || 0;
    const customerId = c.req.query("customer_id");
    const status = c.req.query("status");
    const data = await listPaymentIntents(appDb, { customerId: customerId ?? undefined, status: status ?? undefined, limit, offset });
    return c.json({ object: "list", data, has_more: data.length === limit });
  });

  app.post("/v1/payment_intents/:id/confirm", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json<{
      tx_hash?: string;
      chain_id?: string;
      token?: string;
    }>();

    try {
      const pi = await updatePaymentIntentStatus(appDb, c.req.param("id"), "processing", {
        txHash: body.tx_hash,
        chainId: body.chain_id,
        token: body.token,
      });
      return c.json(pi);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // ── Checkout Sessions ──────────────────────────────────────────────────────

  app.post("/v1/checkout/sessions", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json<{
      customer_id?: string;
      invoice_id?: string;
      payment_intent_id?: string;
      plan_id?: string;
      amount: number;
      success_url?: string;
      cancel_url?: string;
      callback_url?: string;
      metadata?: Record<string, unknown>;
      expires_in_minutes?: number;
    }>();

    if (body.amount == null) {
      return c.json({ error: "amount is required" }, 400);
    }

    const session = await createCheckoutSession(
      appDb,
      {
        customerId: body.customer_id,
        invoiceId: body.invoice_id,
        paymentIntentId: body.payment_intent_id,
        planId: body.plan_id,
        amount: body.amount,
        successUrl: body.success_url,
        cancelUrl: body.cancel_url,
        callbackUrl: body.callback_url,
        metadata: body.metadata,
        expiresInMinutes: body.expires_in_minutes,
      },
      config.baseUrl,
    );
    return c.json(session);
  });

  app.get("/v1/checkout/sessions/:id", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    const session = await getCheckoutSessionById(appDb, c.req.param("id"));
    if (!session) return c.json({ error: "Checkout session not found" }, 404);
    return c.json(session);
  });

  // ── x402 checkout (AgentPod #6451) ───────────────────────────────────────
  // Payment replaces account auth on this route: no API key. An unpaid
  // request gets a spec-shaped 402 (src/x402.ts); a paid one is verified and
  // settled through the facilitator BEFORE any object is created
  // (settle-before-create: serving first would mint unpaid sessions).

  function paymentRequired(c: Context, error: string) {
    const body = buildPaymentRequired(config, error);
    c.header("PAYMENT-REQUIRED", b64EncodeJson(body));
    return c.json(body, 402);
  }

  app.post("/x402/checkout", async (c) => {
    if (!config.x402.enabled) return c.json({ error: "Not found" }, 404);

    const paymentHeader =
      c.req.header("PAYMENT-SIGNATURE") ?? c.req.header("X-PAYMENT");
    if (!paymentHeader) {
      return paymentRequired(c, "PAYMENT-SIGNATURE header is required");
    }

    const body = await c.req
      .json<{ plan_id?: string; metadata?: Record<string, unknown> }>()
      .catch(
        () =>
          ({}) as { plan_id?: string; metadata?: Record<string, unknown> },
      );

    let payment: NormalizedPayment;
    try {
      payment = normalizePaymentHeader(paymentHeader, config);
    } catch (err) {
      return paymentRequired(
        c,
        err instanceof Error ? err.message : "Invalid payment payload",
      );
    }

    let verify: VerifyResult;
    try {
      verify = await facilitatorVerify(config, payment.facilitatorBody);
    } catch (err) {
      if (err instanceof FacilitatorUnavailable) {
        console.error("x402 facilitator verify failed:", err.message);
        return c.json({ error: "facilitator_unavailable" }, 502);
      }
      throw err;
    }
    if (!verify.isValid) {
      return paymentRequired(
        c,
        verify.invalidReason ?? "Payment verification failed",
      );
    }

    let settle: SettleResult;
    try {
      settle = await facilitatorSettle(config, payment.facilitatorBody);
    } catch (err) {
      if (err instanceof FacilitatorUnavailable) {
        console.error("x402 facilitator settle failed:", err.message);
        return c.json({ error: "facilitator_unavailable" }, 502);
      }
      throw err;
    }
    if (!settle.success || !settle.transaction) {
      // Includes settlement_pending: not settled → nothing is created. The
      // settlement tx (if any) is logged for manual reconciliation; the
      // client may retry the same signed payload — the EIP-3009 nonce makes
      // a double settlement of it impossible on-chain.
      console.error(
        "x402 settle not completed:",
        settle.errorReason ?? "unknown",
        settle.transaction ?? "",
      );
      return paymentRequired(c, settle.errorReason ?? "Settlement failed");
    }

    const net = x402Network(config);
    // DB amount columns are integer CENTS (int4) — convert the dollar price
    // once, here at the boundary. Passing the raw float (0.01) made Postgres
    // throw after the on-chain settle had already succeeded (AgentPod #6451).
    const amountCents = Math.round(x402PriceUsd(config) * 100);
    const payer = settle.payer ?? verify.payer ?? payment.payer;
    const metadata: Record<string, unknown> = {
      ...(body.metadata ?? {}),
      x402: true,
      x402_version: payment.version,
      network: config.x402.network,
      payer,
      facilitator: config.x402.facilitatorUrl,
    };

    // The settle already moved money on-chain. A failure recording it must
    // never surface as a bare 500 stranding the payment: log the
    // reconciliation handles (settlement tx + authorization nonce) and hand
    // the caller the tx + receipt with a 502.
    const receipt = b64EncodeJson(
      buildSettlementReceipt(config, settle, payer),
    );
    let step = "create_payment_intent";
    try {
      const pi = await createPaymentIntent(appDb, {
        amount: amountCents,
        chainId: net.chainKey,
        token: "usdc",
        planId: body.plan_id,
        description: "x402 checkout",
        metadata,
      });
      step = "update_payment_intent_status";
      await updatePaymentIntentStatus(appDb, pi.stripe_id, "succeeded", {
        txHash: settle.transaction,
        chainId: net.chainKey,
        token: "usdc",
        fromAddress: payer,
        toAddress: x402PayTo(config),
        amountRaw: config.x402.priceAtomic,
      });
      step = "create_checkout_session";
      const session = await createCheckoutSession(
        appDb,
        {
          paymentIntentId: pi.stripe_id,
          planId: body.plan_id,
          amount: amountCents,
          metadata,
        },
        config.baseUrl,
      );
      step = "create_webhook_event";
      await createWebhookEvent(appDb, "x402.payment.settled", {
        payment_intent: pi.stripe_id,
        checkout_session: session.stripe_id,
        transaction: settle.transaction,
        network: config.x402.network,
        payer,
      });

      c.header("PAYMENT-RESPONSE", receipt);
      if (payment.version === 1) c.header("X-PAYMENT-RESPONSE", receipt);
      return c.json(session);
    } catch (err) {
      console.error(
        "x402 settlement_record_failed:",
        JSON.stringify({
          step,
          transaction: settle.transaction,
          nonce: payment.nonce,
          payer,
          network: config.x402.network,
          priceAtomic: config.x402.priceAtomic,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      c.header("PAYMENT-RESPONSE", receipt);
      if (payment.version === 1) c.header("X-PAYMENT-RESPONSE", receipt);
      return c.json(
        {
          error: "settlement_record_failed",
          transaction: settle.transaction,
          network: config.x402.network,
          payer,
        },
        502,
      );
    }
  });

  // ── Webhook Events ─────────────────────────────────────────────────────────

  app.get("/v1/events", async (c) => {
    if (!requireApiKey(c)) return c.json({ error: "Unauthorized" }, 401);
    const limit = Number(c.req.query("limit")) || 10;
    const offset = Number(c.req.query("offset")) || 0;
    const type = c.req.query("type");
    const data = await listWebhookEvents(appDb, { type: type ?? undefined, limit, offset });
    return c.json({ object: "list", data, has_more: data.length === limit });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // CHECKOUT PAGE (public)
  // ══════════════════════════════════════════════════════════════════════════

  // ── Checkout redirect (HTML moved to SPA) ──────────────────────────────────
  app.get("/checkout/:id", async (c) => {
    const session = await getCheckoutSessionById(appDb, c.req.param("id"));
    if (!session) return c.json({ error: "Checkout session not found" }, 404);
    if (session.status === "expired") return c.json({ error: "This checkout session has expired" }, 410);
    if (session.status === "complete") return c.json({ error: "This payment has already been completed" }, 200);

    // Return checkout session JSON — the SPA reads this via /v1/checkout/sessions/:id
    return c.json({
      id: session.stripe_id,
      amount: session.amount,
      plan_id: session.plan_id,
      status: session.status,
    });
  });

  // ── TonConnect manifest (required for TON wallet integration) ─────────────
  app.get("/tonconnect-manifest.json", (c) => {
    const baseUrl = config.baseUrl || `${c.req.url.split("/tonconnect")[0]}`;
    return c.json({
      url: baseUrl,
      name: "OpenClaw Crypto Payments",
      iconUrl: "https://openclaw.ai/favicon.ico",
    });
  });

  // ── Payment page (HTML moved to SPA) ───────────────────────────────────────
  // The SPA is hosted separately (e.g. Vercel). These routes now return JSON
  // info directing clients to the SPA or use /api/config for configuration.
  app.get("/pay", (c) =>
    c.json({ message: "Payment page moved to the SPA frontend. Use /api/config for configuration." }),
  );
  app.get("/", (c) =>
    c.json({
      service: "OpenClaw Crypto Payments API",
      docs: "/api/config",
      version: "1.0.0",
    }),
  );

  return app;
}

// ── Webhook callback ─────────────────────────────────────────────────────────

/** Compute HMAC-SHA256 using the Web Crypto API */
async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sendCallback(
  callbackUrl: string,
  payment: PaymentRecord,
  metadata: {
    topup?: string;
    tenantType?: string;
    vmProvider?: string;
    hostType?: string;
    deploymentType?: string;
  } = {},
): Promise<void> {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const payload = JSON.stringify({
    event: "payment.verified",
    payment: {
      id: payment.id,
      idType: payment.id_type,
      uid: payment.uid,
      plan: payment.plan_id,
      chain: payment.chain_id,
      token: payment.token,
      amountUsd: payment.amount_usd,
      txHash: payment.tx_hash,
      ...(metadata.topup ? { topup: metadata.topup } : {}),
      ...(metadata.tenantType ? { tenantType: metadata.tenantType } : {}),
      ...(metadata.vmProvider ? { vmProvider: metadata.vmProvider } : {}),
      ...(metadata.hostType ? { hostType: metadata.hostType } : {}),
      ...(metadata.deploymentType ? { deploymentType: metadata.deploymentType } : {}),
    },
    timestamp,
  });

  const signature = await hmacSha256Hex(config.callbackSecret, payload);

  const resp = await fetch(callbackUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Signature": signature,
      "X-Timestamp": timestamp,
    },
    body: payload,
  });

  if (!resp.ok) {
    console.error(`Callback to ${callbackUrl} failed: ${resp.status} ${resp.statusText}`);
  } else {
    console.log(`Callback sent for payment ${payment.id}`);
  }
}

// ── Module exports ───────────────────────────────────────────────────────────

const app = createApp();
export { app, config };

// ── Node.js server startup (skipped when imported as a module in Deno/Edge) ──

const g = globalThis as Record<string, unknown>;
if (!g.Deno && g.process) {
  import("@hono/node-server").then(({ serve }) => {
    serve({ fetch: app.fetch, port: config.port }, () => {
      console.log(`Listening on http://localhost:${config.port}`);
    });
  });
}
