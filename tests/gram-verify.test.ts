import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Address, beginCell } from "@ton/core";
import type { Config } from "../src/config.js";

const MAINNET_WALLET = new Address(0, Buffer.alloc(32, 1)).toString();
const TESTNET_WALLET = new Address(0, Buffer.alloc(32, 2)).toString();
const SENDER = new Address(0, Buffer.alloc(32, 3)).toString();
const USDT_MASTER = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs";

function commentBody(text: string): string {
  return beginCell().storeUint(0, 32).storeStringTail(text).endCell().toBoc().toString("base64");
}

function nativeTx(overrides: Record<string, unknown> = {}) {
  const dest = Address.parse(MAINNET_WALLET).toRawString();
  return {
    hash: "gram-tx-hash",
    lt: "100",
    account: dest,
    now: Math.floor(Date.now() / 1000),
    mc_block_seqno: 50_000_000,
    emulated: false,
    finality: "finalized",
    description: { aborted: false },
    in_msg: {
      source: Address.parse(SENDER).toRawString(),
      destination: dest,
      value: "7000000000",
      bounce: false,
      bounced: false,
      message_content: { body: commentBody("pi_quote123") },
    },
    ...overrides,
  };
}

function makeConfig(): Config {
  return {
    port: 3003,
    databaseUrl: "postgresql://test:test@localhost:5432/test",
    wallets: {
      base: "0xTestBaseWallet",
      eth: "0xTestEthWallet",
      ton: MAINNET_WALLET,
      sol: "TestSolWallet",
      base_sepolia: "0xTestBaseWallet",
      eth_sepolia: "0xTestEthWallet",
      ton_testnet: TESTNET_WALLET,
    },
    rpc: {
      base: "https://mainnet.base.org",
      eth: "https://cloudflare-eth.com",
      sol: "https://api.mainnet-beta.solana.com",
      ton: "https://toncenter.com/api/v3",
      base_sepolia: "https://sepolia.base.org",
      eth_sepolia: "https://rpc.sepolia.org",
      ton_testnet: "https://testnet.toncenter.com/api/v3",
    },
    toncenterApiKey: {
      ton: "",
      ton_testnet: "",
    },
    prices: { byok: 5, starter: 5, pro: 25, max: 100 },
    telegramBotToken: "",
    apiKey: "",
    callbackSecret: "",
    checkoutSecret: "",
    baseUrl: "https://pay.openclaw.ai",
    x402: {
      enabled: false,
      facilitatorUrl: "https://x402.org/facilitator",
      network: "eip155:84532",
      priceAtomic: "10000",
      maxTimeoutSeconds: 300,
    },
  };
}

describe("verifyTonNativeTransfer", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("accepts a masterchain-final native transfer to our wallet", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ transactions: [nativeTx()] }), { status: 200 }),
    );
    const { verifyTonNativeTransfer } = await import("../src/verify.js");
    const result = await verifyTonNativeTransfer("gram-tx-hash", "ton", makeConfig());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.transfer.token).toBe("gram");
      expect(result.transfer.amountRaw).toBe("7000000000");
      expect(result.transfer.comment).toBe("pi_quote123");
    }
    const url = String(vi.mocked(fetch).mock.calls[0][0]);
    expect(url).toContain("toncenter.com/api/v3/transactions");
    expect(url).not.toContain("/jetton/transfers");
    const headers = vi.mocked(fetch).mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers["X-API-Key"]).toBeUndefined();
  });

  it("sends X-API-Key on mainnet Toncenter requests when TONCENTER_API_KEY is set", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ transactions: [nativeTx()] }), { status: 200 }),
    );
    const { verifyTonNativeTransfer } = await import("../src/verify.js");
    const config = makeConfig();
    config.toncenterApiKey.ton = "mainnet-toncenter-key";
    const result = await verifyTonNativeTransfer("gram-tx-hash", "ton", config);
    expect(result.ok).toBe(true);
    const headers = vi.mocked(fetch).mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers["X-API-Key"]).toBe("mainnet-toncenter-key");
  });

  it("sends the testnet Toncenter key on ton_testnet and does not reuse the mainnet key", async () => {
    const dest = Address.parse(TESTNET_WALLET).toRawString();
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          transactions: [
            nativeTx({
              account: dest,
              in_msg: { ...nativeTx().in_msg, destination: dest },
            }),
          ],
        }),
        { status: 200 },
      ),
    );
    const { verifyTonNativeTransfer } = await import("../src/verify.js");
    const config = makeConfig();
    config.toncenterApiKey.ton = "mainnet-toncenter-key";
    config.toncenterApiKey.ton_testnet = "testnet-toncenter-key";
    const result = await verifyTonNativeTransfer("testnet-hash", "ton_testnet", config);
    expect(result.ok).toBe(true);
    const headers = vi.mocked(fetch).mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers["X-API-Key"]).toBe("testnet-toncenter-key");
  });

  it("omits X-API-Key on testnet when TONCENTER_TESTNET_API_KEY is unset", async () => {
    vi.mocked(fetch).mockImplementation(async () =>
      new Response(JSON.stringify({ transactions: [] }), { status: 200 }),
    );
    const { verifyTonNativeTransfer } = await import("../src/verify.js");
    const config = makeConfig();
    config.toncenterApiKey.ton = "mainnet-toncenter-key";
    const result = await verifyTonNativeTransfer("testnet-hash", "ton_testnet", config);
    expect(result.ok).toBe(false);
    for (const call of vi.mocked(fetch).mock.calls) {
      const headers = call[1]?.headers as Record<string, string>;
      expect(headers["X-API-Key"]).toBeUndefined();
    }
  });

  it("rejects a transfer to the wrong recipient", async () => {
    const other = Address.parse(TESTNET_WALLET).toRawString();
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          transactions: [nativeTx({ account: other, in_msg: { ...nativeTx().in_msg, destination: other } })],
        }),
        { status: 200 },
      ),
    );
    const { verifyTonNativeTransfer } = await import("../src/verify.js");
    const result = await verifyTonNativeTransfer("gram-tx-hash", "ton", makeConfig());
    expect(result).toEqual({ ok: false, reason: "wrong_recipient" });
  });

  it("rejects a bounced transfer", async () => {
    const tx = nativeTx();
    (tx.in_msg as { bounced: boolean }).bounced = true;
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ transactions: [tx] }), { status: 200 }),
    );
    const { verifyTonNativeTransfer } = await import("../src/verify.js");
    const result = await verifyTonNativeTransfer("gram-tx-hash", "ton", makeConfig());
    expect(result).toEqual({ ok: false, reason: "bounced" });
  });

  it("rejects an unconfirmed / non-masterchain transaction", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ transactions: [nativeTx({ mc_block_seqno: 0, finality: "pending" })] }), {
        status: 200,
      }),
    );
    const { verifyTonNativeTransfer } = await import("../src/verify.js");
    const result = await verifyTonNativeTransfer("gram-tx-hash", "ton", makeConfig());
    expect(result).toEqual({ ok: false, reason: "unconfirmed" });
  });

  it("does not look up a testnet hash on the mainnet RPC", async () => {
    vi.mocked(fetch).mockImplementation(async () =>
      new Response(JSON.stringify({ transactions: [] }), { status: 200 }),
    );
    const { verifyTonNativeTransfer } = await import("../src/verify.js");
    const result = await verifyTonNativeTransfer("abc123mainnetlookup", "ton", makeConfig());
    expect(result.ok).toBe(false);
    const urls = vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
    expect(urls.every((u) => u.startsWith("https://toncenter.com/api/v3"))).toBe(true);
    expect(urls.some((u) => u.includes("testnet.toncenter.com"))).toBe(false);
  });

  it("verifies ton_testnet against the testnet RPC and testnet wallet", async () => {
    const dest = Address.parse(TESTNET_WALLET).toRawString();
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          transactions: [
            nativeTx({
              account: dest,
              in_msg: { ...nativeTx().in_msg, destination: dest },
            }),
          ],
        }),
        { status: 200 },
      ),
    );
    const { verifyTonNativeTransfer } = await import("../src/verify.js");
    const result = await verifyTonNativeTransfer("testnet-hash", "ton_testnet", makeConfig());
    expect(result.ok).toBe(true);
    const url = String(vi.mocked(fetch).mock.calls[0][0]);
    expect(url).toContain("testnet.toncenter.com");
  });
});

describe("existing TON jetton path still uses /jetton/transfers", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("still verifies USDT jetton transfers on ton", async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ transactions: [{ hash: "tonhash", lt: "1", account: "x" }] }), { status: 200 }),
    );
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          jetton_transfers: [
            {
              query_id: "1",
              source: "EQSender",
              destination: MAINNET_WALLET,
              amount: "5000000",
              jetton_master: USDT_MASTER,
              transaction_hash: "tonhash",
              transaction_lt: "1",
            },
          ],
        }),
        { status: 200 },
      ),
    );
    const { verifyTonTransfer } = await import("../src/verify.js");
    const result = await verifyTonTransfer("tonhash", makeConfig());
    expect(result).not.toBeNull();
    expect(result!.token).toBe("usdt");
    expect(String(mockFetch.mock.calls[1][0])).toContain("/jetton/transfers");
    const headers = mockFetch.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers["X-API-Key"]).toBeUndefined();
  });

  it("sends X-API-Key on jetton Toncenter requests when the mainnet key is set", async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ transactions: [{ hash: "tonhash", lt: "1", account: "x" }] }), { status: 200 }),
    );
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          jetton_transfers: [
            {
              query_id: "1",
              source: "EQSender",
              destination: MAINNET_WALLET,
              amount: "5000000",
              jetton_master: USDT_MASTER,
              transaction_hash: "tonhash",
              transaction_lt: "1",
            },
          ],
        }),
        { status: 200 },
      ),
    );
    const { verifyTonTransfer } = await import("../src/verify.js");
    const config = makeConfig();
    config.toncenterApiKey.ton = "mainnet-toncenter-key";
    const result = await verifyTonTransfer("tonhash", config);
    expect(result).not.toBeNull();
    for (const call of mockFetch.mock.calls) {
      const headers = call[1]?.headers as Record<string, string>;
      expect(headers["X-API-Key"]).toBe("mainnet-toncenter-key");
    }
  });
});
