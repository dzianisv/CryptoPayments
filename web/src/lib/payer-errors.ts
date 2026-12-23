/** Map backend and wallet errors to plain payer-facing copy. */

const AUTH_EXPIRED =
  "This payment link expired. Return to the bot and tap Pay again.";
const QUOTE_GONE =
  "This quote expired or was already processed. Return to the bot to start a fresh payment.";

export function isWalletCancellation(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("transaction cancelled") ||
    lower.includes("transaction canceled") ||
    lower.includes("user rejected") ||
    lower.includes("user declined") ||
    lower.includes("cancelled") ||
    lower.includes("canceled")
  );
}

export function mapPayerError(raw: string | undefined | null): string {
  const message = (raw ?? "").trim();
  if (!message) {
    return "Something went wrong. Return to the bot and tap Pay again.";
  }
  const lower = message.toLowerCase();

  if (
    lower.includes("authentication required") ||
    lower.includes("invalid telegram initdata") ||
    (lower.includes("expired") && lower.includes("sig")) ||
    lower.includes("checkout signature")
  ) {
    return AUTH_EXPIRED;
  }
  if (lower.includes("quote is no longer pending") || lower.includes("transaction already submitted")) {
    return QUOTE_GONE;
  }
  if (lower.includes("not_found") || lower.includes("unconfirmed") || lower.includes("not masterchain")) {
    return "Confirming your payment…";
  }
  if (isWalletCancellation(message)) {
    return "";
  }
  if (lower.includes("payment held")) {
    return "This payment needs a quick review. Return to the bot and we will follow up.";
  }
  if (lower.includes("bounced") || lower.includes("aborted")) {
    return "The transfer did not complete. Return to the bot and tap Pay again.";
  }
  if (lower.includes("recipient")) {
    return "The transfer went to a different wallet. Return to the bot and tap Pay again.";
  }
  if (lower.includes("comment does not match")) {
    return "The transfer was missing the payment reference. Return to the bot and tap Pay again.";
  }
  if (lower.includes("failed to load")) {
    return "Could not load checkout. Check your connection and reopen the payment link.";
  }
  return message;
}

export function isPendingPaymentResult(result: {
  status?: string;
  payment?: { status?: string } | null;
}): boolean {
  return result.status === "pending" || result.payment?.status === "pending";
}
