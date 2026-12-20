/**
 * GRAM/USD rate source for native Gram quotes.
 *
 * Primary: CoinGecko `the-open-network` (TON/Gram). Zero API key.
 * Fallback: Coinbase `TON-USD` spot. Zero API key.
 * Second fallback: Kraken `TONUSD` last trade. Zero API key.
 *
 * CoinGecko id `gram` is a different, unrelated asset (~$0.0005) and is
 * never queried.
 *
 * Sanity bounds reject a print outside [$0.05, $50]. When two sources
 * both return a sane print and they diverge by more than 10%, quoting
 * fails closed so a bad tick cannot lock a checkout.
 */

export const GRAM_USD_MIN = 0.05;
export const GRAM_USD_MAX = 50;
export const GRAM_RATE_DIVERGENCE = 0.1;
export const GRAM_QUOTE_TTL_SECONDS = 30 * 60;

export type GramRateSource = "coingecko:the-open-network" | "coinbase:TON-USD" | "kraken:TONUSD";

export interface GramUsdRate {
  rate: number;
  source: GramRateSource;
  fetchedAt: string;
}

export class GramRateUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GramRateUnavailable";
  }
}

const FETCH_TIMEOUT_MS = 8_000;

function isSaneRate(rate: number): boolean {
  return Number.isFinite(rate) && rate >= GRAM_USD_MIN && rate <= GRAM_USD_MAX;
}

async function fetchJson(url: string): Promise<unknown> {
  const resp = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!resp.ok) {
    throw new Error(`${url} returned ${resp.status}`);
  }
  return resp.json();
}

async function fetchCoinGecko(): Promise<GramUsdRate | null> {
  try {
    const data = (await fetchJson(
      "https://api.coingecko.com/api/v3/simple/price?ids=the-open-network&vs_currencies=usd",
    )) as { "the-open-network"?: { usd?: number } };
    const rate = Number(data["the-open-network"]?.usd);
    if (!isSaneRate(rate)) return null;
    return { rate, source: "coingecko:the-open-network", fetchedAt: new Date().toISOString() };
  } catch (err) {
    console.error("GRAM rate CoinGecko failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

async function fetchCoinbase(): Promise<GramUsdRate | null> {
  try {
    const data = (await fetchJson("https://api.coinbase.com/v2/prices/TON-USD/spot")) as {
      data?: { amount?: string };
    };
    const rate = Number(data.data?.amount);
    if (!isSaneRate(rate)) return null;
    return { rate, source: "coinbase:TON-USD", fetchedAt: new Date().toISOString() };
  } catch (err) {
    console.error("GRAM rate Coinbase failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

async function fetchKraken(): Promise<GramUsdRate | null> {
  try {
    const data = (await fetchJson("https://api.kraken.com/0/public/Ticker?pair=TONUSD")) as {
      result?: { TONUSD?: { c?: string[] } };
    };
    const rate = Number(data.result?.TONUSD?.c?.[0]);
    if (!isSaneRate(rate)) return null;
    return { rate, source: "kraken:TONUSD", fetchedAt: new Date().toISOString() };
  } catch (err) {
    console.error("GRAM rate Kraken failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

function diverges(a: number, b: number): boolean {
  const mid = (a + b) / 2;
  if (mid <= 0) return true;
  return Math.abs(a - b) / mid > GRAM_RATE_DIVERGENCE;
}

/**
 * Resolve a GRAM/USD rate. Tries CoinGecko, then Coinbase, then Kraken.
 * When two sane prints are available they must agree within 10%.
 */
export async function fetchGramUsdRate(): Promise<GramUsdRate> {
  const primary = await fetchCoinGecko();
  const fallback = await fetchCoinbase();

  if (primary && fallback) {
    if (diverges(primary.rate, fallback.rate)) {
      throw new GramRateUnavailable(
        `GRAM/USD sources diverged: ${primary.source}=${primary.rate} ${fallback.source}=${fallback.rate}`,
      );
    }
    return primary;
  }
  if (primary) return primary;
  if (fallback) return fallback;

  const kraken = await fetchKraken();
  if (kraken) return kraken;

  throw new GramRateUnavailable("GRAM/USD rate unavailable from CoinGecko, Coinbase, and Kraken");
}

/**
 * Convert a USD price to nanograms at the locked rate.
 * 1 GRAM = 10^9 nanograms. Rounds up so the merchant is not shorted by
 * a fractional nanogram.
 */
export function usdToNanograms(amountUsd: number, gramUsdRate: number): string {
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
    throw new Error("amountUsd must be a positive number");
  }
  if (!isSaneRate(gramUsdRate)) {
    throw new Error("gramUsdRate is outside sanity bounds");
  }
  const usdMicro = BigInt(Math.round(amountUsd * 1_000_000));
  const rateNano = BigInt(Math.round(gramUsdRate * 1_000_000_000));
  if (rateNano <= 0n) throw new Error("gramUsdRate is outside sanity bounds");
  // amountUsd / rate * 1e9 = usdMicro * 1e12 / rateNano
  const numer = usdMicro * 1_000_000_000_000n;
  const nanograms = (numer + rateNano - 1n) / rateNano;
  return nanograms.toString();
}

export function nanogramsToGram(nanograms: string): string {
  const n = BigInt(nanograms);
  const whole = n / 1_000_000_000n;
  const frac = n % 1_000_000_000n;
  const fracStr = frac.toString().padStart(9, "0").replace(/0+$/, "");
  return fracStr ? `${whole}.${fracStr}` : whole.toString();
}

/** Existing plan-match tolerance is 1%. Gram uses the same band. */
export const GRAM_AMOUNT_TOLERANCE = 0.01;

export function gramAmountWithinTolerance(received: string, quoted: string): boolean {
  const got = BigInt(received);
  const want = BigInt(quoted);
  if (want <= 0n) return false;
  const delta = got > want ? got - want : want - got;
  // delta / want <= 0.01  →  delta * 100 <= want
  return delta * 100n <= want;
}
