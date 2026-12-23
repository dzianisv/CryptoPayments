import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHmac } from "node:crypto";
import type { DB } from "../src/db.js";

process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test";
process.env.API_KEY = "test-api-key";
process.env.CALLBACK_SECRET = "test-callback-secret";
process.env.CHECKOUT_SECRET = "test-callback-secret";
process.env.WALLET_TON = "EQMainnetGramWallet";
process.env.WALLET_TON_TESTNET = "EQTestnetGramWallet";
process.env.WALLET_BASE = "0xTestBaseWallet";
process.env.WALLET_ETH = "0xTestEthWallet";
process.env.WALLET_SOL = "TestSolWallet";
process.env.TELEGRAM_BOT_TOKEN = "123456:TestBotToken";
process.env.PORT = "0";

vi.mock("@hono/node-server", () => ({ serve: vi.fn() }));

vi.mock("../src/rates.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/rates.js")>();
  return {
    ...actual,
    fetchGramUsdRate: vi.fn(async () => ({
      rate: 0.75,
      source: "coingecko:the-open-network",
      fetchedAt: new Date().toISOString(),
    })),
  };
});

vi.mock("../src/verify.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/verify.js")>();
  return {
    ...actual,
    verifyTransfer: vi.fn(),
    verifyTonNativeTransfer: vi.fn(),
    findTonNativeTransferByComment: vi.fn(),
  };
});

import { createMockPool } from "./mock-pool.js";

const { createApp } = await import("../src/server.js");
const { verifyTonNativeTransfer, verifyTransfer, findTonNativeTransferByComment } = await import("../src/verify.js");
const { fetchGramUsdRate, usdToNanograms } = await import("../src/rates.js");
const mockedNative = vi.mocked(verifyTonNativeTransfer);
const mockedJetton = vi.mocked(verifyTransfer);
const mockedLocate = vi.mocked(findTonNativeTransferByComment);

const TELEGRAM_BOT_TOKEN = "123456:TestBotToken";

function signCheckoutIntent(params: Record<string, string>): string {
  const searchParams = new URLSearchParams(params);
  const canonical = [...searchParams.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  return createHmac("sha256", "test-callback-secret").update(canonical).digest("hex");
}

function buildSignedCheckout(params: Record<string, string>) {
  return { ...params, sig: signCheckoutIntent(params) };
}

function signedGramCheckout(extra: Record<string, string> = {}) {
  return buildSignedCheckout({
    plan: "byok",
    uid: "42",
    idtype: "tg",
    exp: String(Math.floor(Date.now() / 1000) + 600),
    tenantType: "team",
    tenant: "team",
    vmp: "hetzner",
    hostType: "vps",
    deploymentType: "openclaw",
    ...extra,
  });
}

function buildInitData(params: Record<string, string>, botToken = TELEGRAM_BOT_TOKEN): string {
  const entries = Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .sort();
  const dataCheckString = entries.join("\n");
  const secretKey = createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  const sp = new URLSearchParams(params);
  sp.set("hash", hash);
  return sp.toString();
}

function miniAppInitData(uid = "42") {
  return buildInitData({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: Number(uid), first_name: "Test" }),
  });
}

async function createQuote(app: ReturnType<typeof createApp>, chainId = "ton") {
  const res = await app.request("/api/gram/quote", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chainId,
      token: "gram",
      idType: "tg",
      uid: "42",
      plan: "byok",
      apiKey: "test-api-key",
    }),
  });
  expect(res.status).toBe(200);
  return res.json();
}

describe("Gram API", () => {
  let app: ReturnType<typeof createApp>;
  let mockDb: DB;

  beforeEach(() => {
    vi.clearAllMocks();
    mockDb = createMockPool();
    app = createApp(mockDb);
    vi.mocked(fetchGramUsdRate).mockResolvedValue({
      rate: 0.75,
      source: "coingecko:the-open-network",
      fetchedAt: new Date().toISOString(),
    });
  });

  it("lists gram on ton in /api/config", async () => {
    const res = await app.request("/api/config");
    const body = await res.json();
    expect(body.chains).toContain("ton");
    expect(body.chains).toContain("ton_testnet");
    expect(body.tokens.ton.gram).toBe("");
    expect(body.wallets.ton).toBe("EQMainnetGramWallet");
  });

  it("accepts a signed checkout intent for a TON Gram quote", async () => {
    const params = {
      plan: "byok",
      uid: "42",
      idtype: "tg",
      exp: String(Math.floor(Date.now() / 1000) + 600),
    };
    const canonical = Object.entries(params)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join("\n");
    const sig = createHmac("sha256", "test-callback-secret").update(canonical).digest("hex");

    const res = await app.request("/api/gram/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chainId: "ton",
        token: "gram",
        idType: "tg",
        uid: "42",
        plan: "byok",
        exp: params.exp,
        sig,
      }),
    });

    expect(res.status).toBe(200);
    const quote = await res.json();
    expect(quote.chainId).toBe("ton");
    expect(quote.token).toBe("gram");
  });

  it("accepts a signed Gram quote that includes tenantType", async () => {
    const checkout = signedGramCheckout();
    const res = await app.request("/api/gram/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chainId: "ton",
        token: "gram",
        idType: "tg",
        uid: "42",
        plan: "byok",
        tenantType: checkout.tenantType,
        vmProvider: checkout.vmp,
        hostType: checkout.hostType,
        deploymentType: checkout.deploymentType,
        exp: checkout.exp,
        sig: checkout.sig,
      }),
    });

    expect(res.status).toBe(200);
    const quote = await res.json();
    expect(quote.chainId).toBe("ton");
    expect(quote.token).toBe("gram");
  });

  it("rejects a signed Gram quote when tenantType is omitted", async () => {
    const checkout = signedGramCheckout();
    const res = await app.request("/api/gram/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chainId: "ton",
        token: "gram",
        idType: "tg",
        uid: "42",
        plan: "byok",
        vmProvider: checkout.vmp,
        hostType: checkout.hostType,
        deploymentType: checkout.deploymentType,
        exp: checkout.exp,
        sig: checkout.sig,
      }),
    });

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("Authentication required");
  });

  it("rejects a Gram quote with a tampered checkout signature", async () => {
    const checkout = signedGramCheckout();
    const tampered = checkout.sig.replace(/[0-9a-f]/, (ch) => (ch === "a" ? "b" : "a"));
    const res = await app.request("/api/gram/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chainId: "ton",
        token: "gram",
        idType: "tg",
        uid: "42",
        plan: "byok",
        tenantType: checkout.tenantType,
        vmProvider: checkout.vmp,
        hostType: checkout.hostType,
        deploymentType: checkout.deploymentType,
        exp: checkout.exp,
        sig: tampered,
      }),
    });

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("Authentication required");
  });

  it("accepts a Gram quote authenticated with Mini App initData", async () => {
    const res = await app.request("/api/gram/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chainId: "ton",
        token: "gram",
        idType: "tg",
        uid: "42",
        plan: "byok",
        initData: miniAppInitData("42"),
      }),
    });

    expect(res.status).toBe(200);
    const quote = await res.json();
    expect(quote.token).toBe("gram");
  });

  it("accepts a signed Gram locate that includes tenantType", async () => {
    const quote = await createQuote(app);
    mockedLocate.mockResolvedValueOnce({
      ok: true,
      transfer: {
        from: "EQSender",
        to: "EQMainnetGramWallet",
        amountRaw: quote.nanograms,
        amountUsd: 0,
        token: "gram",
        blockNumber: 99,
        txHash: "located-gram",
        comment: quote.comment,
      },
    });
    const checkout = signedGramCheckout();
    const res = await app.request("/api/gram/locate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        quoteId: quote.quoteId,
        chainId: "ton",
        idType: "tg",
        uid: "42",
        plan: "byok",
        tenantType: checkout.tenantType,
        vmProvider: checkout.vmp,
        hostType: checkout.hostType,
        deploymentType: checkout.deploymentType,
        exp: checkout.exp,
        sig: checkout.sig,
      }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.txHash).toBe("located-gram");
  });

  it("rejects a signed Gram locate when tenantType is omitted", async () => {
    const quote = await createQuote(app);
    const checkout = signedGramCheckout();
    const res = await app.request("/api/gram/locate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        quoteId: quote.quoteId,
        chainId: "ton",
        idType: "tg",
        uid: "42",
        plan: "byok",
        vmProvider: checkout.vmp,
        hostType: checkout.hostType,
        deploymentType: checkout.deploymentType,
        exp: checkout.exp,
        sig: checkout.sig,
      }),
    });

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("Authentication required");
    expect(mockedLocate).not.toHaveBeenCalled();
  });

  it("rejects a Gram locate with a tampered checkout signature", async () => {
    const quote = await createQuote(app);
    const checkout = signedGramCheckout();
    const tampered = checkout.sig.replace(/[0-9a-f]/, (ch) => (ch === "a" ? "b" : "a"));
    const res = await app.request("/api/gram/locate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        quoteId: quote.quoteId,
        chainId: "ton",
        idType: "tg",
        uid: "42",
        plan: "byok",
        tenantType: checkout.tenantType,
        vmProvider: checkout.vmp,
        hostType: checkout.hostType,
        deploymentType: checkout.deploymentType,
        exp: checkout.exp,
        sig: tampered,
      }),
    });

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("Authentication required");
    expect(mockedLocate).not.toHaveBeenCalled();
  });

  it("accepts a Gram locate authenticated with Mini App initData", async () => {
    const quote = await createQuote(app);
    mockedLocate.mockResolvedValueOnce({
      ok: true,
      transfer: {
        from: "EQSender",
        to: "EQMainnetGramWallet",
        amountRaw: quote.nanograms,
        amountUsd: 0,
        token: "gram",
        blockNumber: 99,
        txHash: "located-miniapp",
        comment: quote.comment,
      },
    });
    const res = await app.request("/api/gram/locate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        quoteId: quote.quoteId,
        chainId: "ton",
        idType: "tg",
        uid: "42",
        plan: "byok",
        initData: miniAppInitData("42"),
      }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.txHash).toBe("located-miniapp");
  });

  it("locks a 30-minute quote with rate, source, and nanograms", async () => {
    const quote = await createQuote(app);
    expect(quote.token).toBe("gram");
    expect(quote.chainId).toBe("ton");
    expect(quote.amountUsd).toBe(5);
    expect(quote.gramUsdRate).toBe(0.75);
    expect(quote.rateSource).toBe("coingecko:the-open-network");
    expect(quote.nanograms).toBe(usdToNanograms(5, 0.75));
    expect(quote.comment).toBe(quote.quoteId);
    expect(quote.expiresInSeconds).toBeGreaterThan(29 * 60);
    expect(quote.wallet).toBe("EQMainnetGramWallet");
  });

  it("returns 503 when the rate source is unavailable", async () => {
    const { GramRateUnavailable } = await import("../src/rates.js");
    vi.mocked(fetchGramUsdRate).mockRejectedValueOnce(new GramRateUnavailable("GRAM/USD rate unavailable"));
    const res = await app.request("/api/gram/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chainId: "ton",
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(res.status).toBe(503);
  });

  it("rejects a gram quote on base", async () => {
    const res = await app.request("/api/gram/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chainId: "base",
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(res.status).toBe(400);
  });

  it("verifies a matching native transfer and records the locked USD amount", async () => {
    const quote = await createQuote(app);
    mockedNative.mockResolvedValueOnce({
      ok: true,
      transfer: {
        from: "EQSender",
        to: "EQMainnetGramWallet",
        amountRaw: quote.nanograms,
        amountUsd: 0,
        token: "gram",
        blockNumber: 99,
        txHash: "gram-ok",
        comment: quote.comment,
      },
    });

    const res = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-ok",
        chainId: "ton",
        token: "gram",
        quoteId: quote.quoteId,
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.payment.status).toBe("verified");
    expect(body.payment.token).toBe("gram");
    expect(body.payment.chain_id).toBe("ton");
    expect(body.payment.amount_usd).toBe(5);
    expect(mockedJetton).not.toHaveBeenCalled();
  });

  it("holds an underpayment and does not credit it", async () => {
    const quote = await createQuote(app);
    mockedNative.mockResolvedValueOnce({
      ok: true,
      transfer: {
        from: "EQSender",
        to: "EQMainnetGramWallet",
        amountRaw: "1",
        amountUsd: 0,
        token: "gram",
        blockNumber: 99,
        txHash: "gram-under",
        comment: quote.comment,
      },
    });
    const res = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-under",
        chainId: "ton",
        token: "gram",
        quoteId: quote.quoteId,
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.hold).toBe(true);
    expect(body.reason).toBe("underpayment");
    expect(body.payment.status).toBe("failed");
  });

  it("holds an overpayment and does not credit it", async () => {
    const quote = await createQuote(app);
    const over = (BigInt(quote.nanograms) * 2n).toString();
    mockedNative.mockResolvedValueOnce({
      ok: true,
      transfer: {
        from: "EQSender",
        to: "EQMainnetGramWallet",
        amountRaw: over,
        amountUsd: 0,
        token: "gram",
        blockNumber: 99,
        txHash: "gram-over",
        comment: quote.comment,
      },
    });
    const res = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-over",
        chainId: "ton",
        token: "gram",
        quoteId: quote.quoteId,
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.reason).toBe("overpayment");
  });

  it("holds a payment after quote expiry", async () => {
    const quote = await createQuote(app);
    await mockDb.query(
      `UPDATE "payment_intents" SET "quote_expires_at" = $1 WHERE "stripe_id" = $2`,
      [new Date(Date.now() - 1000).toISOString(), quote.quoteId],
    );
    mockedNative.mockResolvedValueOnce({
      ok: true,
      transfer: {
        from: "EQSender",
        to: "EQMainnetGramWallet",
        amountRaw: quote.nanograms,
        amountUsd: 0,
        token: "gram",
        blockNumber: 99,
        txHash: "gram-late",
        comment: quote.comment,
      },
    });
    const res = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-late",
        chainId: "ton",
        token: "gram",
        quoteId: quote.quoteId,
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.reason).toBe("expired_quote");
    expect(body.hold).toBe(true);
  });

  it("rejects a new txHash on a failed quote without calling Toncenter", async () => {
    const quote = await createQuote(app);
    mockedNative.mockResolvedValueOnce({ ok: false, reason: "bounced" });
    const first = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-bounce-then-reuse",
        chainId: "ton",
        token: "gram",
        quoteId: quote.quoteId,
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(first.status).toBe(400);
    mockedNative.mockClear();

    const second = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-retry-after-fail",
        chainId: "ton",
        token: "gram",
        quoteId: quote.quoteId,
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(second.status).toBe(409);
    const body = await second.json();
    expect(body.error).toMatch(/no longer pending/i);
    expect(mockedNative).not.toHaveBeenCalled();
  });

  it("rejects a new txHash on a confirmed quote without calling Toncenter", async () => {
    const quote = await createQuote(app);
    mockedNative.mockResolvedValueOnce({
      ok: true,
      transfer: {
        from: "EQSender",
        to: "EQMainnetGramWallet",
        amountRaw: quote.nanograms,
        amountUsd: 0,
        token: "gram",
        blockNumber: 99,
        txHash: "gram-confirmed",
        comment: quote.comment,
      },
    });
    const first = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-confirmed",
        chainId: "ton",
        token: "gram",
        quoteId: quote.quoteId,
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(first.status).toBe(200);
    mockedNative.mockClear();

    const second = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-retry-after-confirm",
        chainId: "ton",
        token: "gram",
        quoteId: quote.quoteId,
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(second.status).toBe(409);
    expect(mockedNative).not.toHaveBeenCalled();
  });

  it("rejects a replayed tx hash", async () => {
    const quote = await createQuote(app);
    mockedNative.mockResolvedValue({
      ok: true,
      transfer: {
        from: "EQSender",
        to: "EQMainnetGramWallet",
        amountRaw: quote.nanograms,
        amountUsd: 0,
        token: "gram",
        blockNumber: 99,
        txHash: "gram-replay",
        comment: quote.comment,
      },
    });
    const payload = {
      txHash: "gram-replay",
      chainId: "ton",
      token: "gram",
      quoteId: quote.quoteId,
      idType: "tg",
      uid: "42",
      plan: "byok",
      apiKey: "test-api-key",
    };
    const first = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(first.status).toBe(200);
    const second = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(second.status).toBe(409);
  });

  it("keeps a quote pending when Toncenter has not indexed the transfer yet", async () => {
    const quote = await createQuote(app);
    mockedNative.mockResolvedValueOnce({ ok: false, reason: "not_found" });
    const first = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-pending-boc",
        chainId: "ton",
        token: "gram",
        quoteId: quote.quoteId,
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(first.status).toBe(202);
    const pendingBody = await first.json();
    expect(pendingBody.status).toBe("pending");
    expect(pendingBody.reason).toBe("not_found");
    expect(pendingBody.payment.status).toBe("pending");

    mockedNative.mockResolvedValueOnce({ ok: false, reason: "unconfirmed" });
    const second = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-pending-boc",
        chainId: "ton",
        token: "gram",
        quoteId: quote.quoteId,
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(second.status).toBe(202);
    const unconfirmedBody = await second.json();
    expect(unconfirmedBody.status).toBe("pending");
    expect(unconfirmedBody.reason).toBe("unconfirmed");
    expect(unconfirmedBody.payment.status).toBe("pending");

    mockedLocate.mockResolvedValueOnce({
      ok: true,
      transfer: {
        from: "EQSender",
        to: "EQMainnetGramWallet",
        amountRaw: quote.nanograms,
        amountUsd: 0,
        token: "gram",
        blockNumber: 99,
        txHash: "gram-pending-boc",
        comment: quote.comment,
      },
    });
    const locate = await app.request("/api/gram/locate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        quoteId: quote.quoteId,
        chainId: "ton",
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(locate.status).toBe(200);
    expect((await locate.json()).txHash).toBe("gram-pending-boc");

    mockedNative.mockResolvedValueOnce({
      ok: true,
      transfer: {
        from: "EQSender",
        to: "EQMainnetGramWallet",
        amountRaw: quote.nanograms,
        amountUsd: 0,
        token: "gram",
        blockNumber: 99,
        txHash: "gram-pending-boc",
        comment: quote.comment,
      },
    });
    const third = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-pending-boc",
        chainId: "ton",
        token: "gram",
        quoteId: quote.quoteId,
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(third.status).toBe(200);
    const verified = await third.json();
    expect(verified.payment.status).toBe("verified");
    expect(verified.payment.amount_usd).toBe(5);
  });

  it("still marks a bounced transfer failed after a pending retry window", async () => {
    const quote = await createQuote(app);
    mockedNative.mockResolvedValueOnce({ ok: false, reason: "not_found" });
    const pending = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-later-bounce",
        chainId: "ton",
        token: "gram",
        quoteId: quote.quoteId,
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(pending.status).toBe(202);

    mockedNative.mockResolvedValueOnce({ ok: false, reason: "bounced" });
    const bounced = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-later-bounce",
        chainId: "ton",
        token: "gram",
        quoteId: quote.quoteId,
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(bounced.status).toBe(400);
    const body = await bounced.json();
    expect(body.error).toMatch(/bounced/i);
    expect(body.payment.status).toBe("failed");
  });

  it("rejects a bounced transfer", async () => {
    const quote = await createQuote(app);
    mockedNative.mockResolvedValueOnce({ ok: false, reason: "bounced" });
    const res = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-bounce",
        chainId: "ton",
        token: "gram",
        quoteId: quote.quoteId,
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/bounced/i);
  });

  it("rejects a wrong recipient", async () => {
    const quote = await createQuote(app);
    mockedNative.mockResolvedValueOnce({ ok: false, reason: "wrong_recipient" });
    const res = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-wrong",
        chainId: "ton",
        token: "gram",
        quoteId: quote.quoteId,
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/recipient/i);
  });

  it("rejects gram on sol", async () => {
    const res = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "gram-sol",
        chainId: "sol",
        token: "gram",
        idType: "tg",
        uid: "42",
        apiKey: "test-api-key",
      }),
    });
    expect(res.status).toBe(400);
  });

  it("keeps USDT on TON on the jetton verify path", async () => {
    mockedJetton.mockResolvedValueOnce({
      from: "EQSender",
      to: "EQMainnetGramWallet",
      amountRaw: "5000000",
      amountUsd: 5,
      token: "usdt",
      blockNumber: 1,
      txHash: "jetton-usdt",
    });
    const res = await app.request("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        txHash: "jetton-usdt",
        chainId: "ton",
        token: "usdt",
        idType: "tg",
        uid: "42",
        plan: "byok",
        apiKey: "test-api-key",
      }),
    });
    expect(res.status).toBe(200);
    expect(mockedNative).not.toHaveBeenCalled();
    expect(mockedJetton).toHaveBeenCalled();
  });
});
