// API client for the CryptoPayments Edge Function

import { API_BASE, type AppConfig, type GramLocateRequest, type GramQuote, type GramQuoteRequest, type PaymentRequest, type PaymentResult } from "./config";
import { mapPayerError } from "./payer-errors";

// #6072 (b): the config fetch was unbounded — a hung/slow /api/config kept the
// pay page on its loading spinner forever (page.tsx renders "Select network"
// only after fetchConfig settles) and the E2E gate timed out bare. Bound it so
// it either resolves or rejects promptly and the failure surfaces instead of
// hanging. No retry: a retry would mask a real outage. 10s matches the
// endpoint's healthy ~1s response with headroom.
const CONFIG_FETCH_TIMEOUT_MS = 10_000;

export class PaymentApiError extends Error {
  status: number;
  pending: boolean;

  constructor(message: string, status: number, pending = false) {
    super(message);
    this.name = "PaymentApiError";
    this.status = status;
    this.pending = pending;
  }
}

export async function fetchConfig(): Promise<AppConfig> {
  try {
    const res = await fetch(`${API_BASE}/api/config`, {
      signal: AbortSignal.timeout(CONFIG_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Failed to load config: ${res.status}`);
    return res.json();
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error(
        `Config request timed out after ${CONFIG_FETCH_TIMEOUT_MS}ms: ${API_BASE}/api/config`,
      );
    }
    throw err;
  }
}

export async function submitPayment(body: PaymentRequest): Promise<PaymentResult> {
  const res = await fetch(`${API_BASE}/api/payment`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (res.status === 202 || data.status === "pending") {
    return {
      ...data,
      status: "pending",
      payment: data.payment ?? {
        id: body.quoteId ?? "",
        status: "pending",
        amount_usd: 0,
        token: body.token,
        chain_id: body.chainId,
        tx_hash: body.txHash,
      },
    };
  }
  if (res.status === 409) {
    if (data.payment?.status === "verified") {
      return data;
    }
    if (body.token === "gram") {
      throw new PaymentApiError(
        mapPayerError(data.error || "Quote is no longer pending"),
        409,
      );
    }
    throw new Error("This transaction was already submitted.");
  }
  if (!res.ok) {
    const raw = data.error || `Verification failed (${res.status})`;
    throw new PaymentApiError(
      body.token === "gram" ? mapPayerError(raw) : raw,
      res.status,
    );
  }
  return data;
}

export async function checkPaymentStatus(id: string): Promise<PaymentResult> {
  const res = await fetch(`${API_BASE}/api/payment/${id}`);
  if (!res.ok) throw new Error(`Payment not found: ${res.status}`);
  return res.json();
}

export async function fetchGramQuote(body: GramQuoteRequest): Promise<GramQuote> {
  const res = await fetch(`${API_BASE}/api/gram/quote`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new PaymentApiError(
      mapPayerError(data.error || `Quote failed (${res.status})`),
      res.status,
    );
  }
  return data;
}

export async function locateGramTransfer(body: GramLocateRequest): Promise<{ txHash: string; status?: string }> {
  const res = await fetch(`${API_BASE}/api/gram/locate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (res.status === 404 || data.status === "pending") {
    throw new PaymentApiError("Confirming your payment…", res.status, true);
  }
  if (!res.ok) {
    throw new PaymentApiError(
      mapPayerError(data.error || `Transfer not found (${res.status})`),
      res.status,
    );
  }
  return data;
}
