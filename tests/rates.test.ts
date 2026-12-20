import { describe, it, expect, vi, afterEach } from "vitest";
import {
  fetchGramUsdRate,
  usdToNanograms,
  nanogramsToGram,
  gramAmountWithinTolerance,
  GramRateUnavailable,
  GRAM_USD_MIN,
  GRAM_USD_MAX,
} from "../src/rates.js";

describe("usdToNanograms", () => {
  it("converts $5 at $0.75/GRAM to nanograms, rounding up", () => {
    // 5 / 0.75 = 6.666... GRAM = 6666666667 nanograms when rounded up from 6.666...e9
    const n = usdToNanograms(5, 0.75);
    expect(BigInt(n) >= 6_666_666_666n).toBe(true);
    expect(nanogramsToGram(n)).toMatch(/^6\.6/);
  });

  it("rejects a rate outside sanity bounds", () => {
    expect(() => usdToNanograms(5, GRAM_USD_MIN - 0.001)).toThrow(/sanity/);
    expect(() => usdToNanograms(5, GRAM_USD_MAX + 1)).toThrow(/sanity/);
  });
});

describe("gramAmountWithinTolerance", () => {
  it("accepts an exact amount and a 1% deviation", () => {
    expect(gramAmountWithinTolerance("1000000000", "1000000000")).toBe(true);
    expect(gramAmountWithinTolerance("990000000", "1000000000")).toBe(true);
    expect(gramAmountWithinTolerance("1010000000", "1000000000")).toBe(true);
  });

  it("rejects underpayment and overpayment beyond 1%", () => {
    expect(gramAmountWithinTolerance("980000000", "1000000000")).toBe(false);
    expect(gramAmountWithinTolerance("1020000000", "1000000000")).toBe(false);
  });
});

describe("fetchGramUsdRate", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses CoinGecko the-open-network as the primary source", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("coingecko")) {
          return new Response(JSON.stringify({ "the-open-network": { usd: 0.75 } }), { status: 200 });
        }
        if (String(url).includes("coinbase")) {
          return new Response(JSON.stringify({ data: { amount: "0.751" } }), { status: 200 });
        }
        return new Response("no", { status: 500 });
      }),
    );
    const rate = await fetchGramUsdRate();
    expect(rate.source).toBe("coingecko:the-open-network");
    expect(rate.rate).toBe(0.75);
  });

  it("falls back to Coinbase when CoinGecko is unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("coingecko")) {
          return new Response("no", { status: 503 });
        }
        if (String(url).includes("coinbase")) {
          return new Response(JSON.stringify({ data: { amount: "0.80" } }), { status: 200 });
        }
        return new Response("no", { status: 500 });
      }),
    );
    const rate = await fetchGramUsdRate();
    expect(rate.source).toBe("coinbase:TON-USD");
    expect(rate.rate).toBe(0.8);
  });

  it("fails closed when primary and fallback diverge by more than 10%", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("coingecko")) {
          return new Response(JSON.stringify({ "the-open-network": { usd: 0.75 } }), { status: 200 });
        }
        if (String(url).includes("coinbase")) {
          return new Response(JSON.stringify({ data: { amount: "1.50" } }), { status: 200 });
        }
        return new Response("no", { status: 500 });
      }),
    );
    await expect(fetchGramUsdRate()).rejects.toBeInstanceOf(GramRateUnavailable);
  });

  it("rejects an insane CoinGecko print and uses the fallback", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("coingecko")) {
          return new Response(JSON.stringify({ "the-open-network": { usd: 0.0005 } }), { status: 200 });
        }
        if (String(url).includes("coinbase")) {
          return new Response(JSON.stringify({ data: { amount: "0.74" } }), { status: 200 });
        }
        return new Response("no", { status: 500 });
      }),
    );
    const rate = await fetchGramUsdRate();
    expect(rate.source).toBe("coinbase:TON-USD");
  });

  it("fails closed when every source is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 503 })));
    await expect(fetchGramUsdRate()).rejects.toBeInstanceOf(GramRateUnavailable);
  });
});
