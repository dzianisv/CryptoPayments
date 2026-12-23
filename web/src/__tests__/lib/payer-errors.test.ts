import { describe, it, expect } from "vitest";
import { isPendingPaymentResult, isWalletCancellation, mapPayerError } from "@/lib/payer-errors";

describe("mapPayerError", () => {
  it("maps authentication failures to a fresh payment link prompt", () => {
    expect(mapPayerError("Authentication required")).toBe(
      "This payment link expired. Return to the bot and tap Pay again.",
    );
  });

  it("maps a finished quote to a restart prompt", () => {
    expect(mapPayerError("Quote is no longer pending")).toBe(
      "This quote expired or was already processed. Return to the bot to start a fresh payment.",
    );
  });

  it("treats not_found and unconfirmed as confirming copy", () => {
    expect(mapPayerError("not_found")).toBe("Confirming your payment…");
    expect(mapPayerError("Transaction is not masterchain-final")).toBe("Confirming your payment…");
  });

  it("returns empty copy when the wallet user rejects", () => {
    expect(mapPayerError("Transaction cancelled")).toBe("");
    expect(isWalletCancellation("User rejected the transaction")).toBe(true);
  });
});

describe("isPendingPaymentResult", () => {
  it("detects HTTP 202 pending payloads", () => {
    expect(isPendingPaymentResult({ status: "pending" })).toBe(true);
    expect(isPendingPaymentResult({ payment: { status: "pending" } })).toBe(true);
    expect(isPendingPaymentResult({ payment: { status: "verified" } })).toBe(false);
  });
});
