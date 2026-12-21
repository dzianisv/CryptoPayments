/**
 * Native Gram helpers: TON address equality, text-comment decode,
 * and lookup of a TON Center v3 transaction by hash or TonConnect BOC.
 */
import { Address, Cell, loadMessage } from "@ton/core";
import type { ChainId, Config } from "./config.js";
import { isGramChain } from "./config.js";

export interface TonV3Message {
  source?: string | null;
  destination?: string | null;
  value?: string | null;
  bounce?: boolean | null;
  bounced?: boolean | null;
  hash?: string;
  message_content?: {
    body?: string;
    decoded?: { type?: string; comment?: string; text?: string } | null;
  } | null;
  message?: string;
}

export interface TonV3Transaction {
  hash: string;
  lt?: string;
  account?: string;
  now?: number;
  mc_block_seqno?: number;
  emulated?: boolean;
  finality?: string | number;
  description?: {
    aborted?: boolean;
    bounce?: { type?: string } | null;
  };
  in_msg?: TonV3Message;
}

export interface TonV3TransactionsResponse {
  transactions?: TonV3Transaction[];
  address_book?: Record<string, { user_friendly?: string }>;
}

export function gramWalletForChain(config: Config, chainId: "ton" | "ton_testnet"): string {
  return chainId === "ton_testnet" ? config.wallets.ton_testnet : config.wallets.ton;
}

export function gramRpcForChain(config: Config, chainId: "ton" | "ton_testnet"): string {
  return (chainId === "ton_testnet" ? config.rpc.ton_testnet : config.rpc.ton).replace(/\/+$/, "");
}

/** Per-network Toncenter key. Testnet never reuses the mainnet key. */
export function gramToncenterApiKey(config: Config, chainId: "ton" | "ton_testnet"): string {
  const keys = config.toncenterApiKey;
  if (!keys) return "";
  return chainId === "ton_testnet" ? keys.ton_testnet : keys.ton;
}

/** Toncenter request headers. `X-API-Key` is omitted when the key is unset. */
export function toncenterRequestHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (apiKey) headers["X-API-Key"] = apiKey;
  return headers;
}

/** Compare TON addresses across raw (`0:hex`), bounceable, and non-bounceable forms. */
export function tonAddressesEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.toLowerCase() === b.toLowerCase()) return true;
  try {
    return Address.parse(a).equals(Address.parse(b));
  } catch {
    try {
      const left = Address.parseRaw(a);
      const right = Address.parse(b);
      return left.equals(right);
    } catch {
      try {
        return Address.parse(a).equals(Address.parseRaw(b));
      } catch {
        try {
          return Address.parseRaw(a).equals(Address.parseRaw(b));
        } catch {
          return false;
        }
      }
    }
  }
}

export function resolveAddressFriendly(
  rawOrFriendly: string | null | undefined,
  addressBook?: Record<string, { user_friendly?: string }>,
): string {
  if (!rawOrFriendly) return "";
  const booked = addressBook?.[rawOrFriendly]?.user_friendly;
  return booked || rawOrFriendly;
}

/**
 * Decode a TON text comment from a message body BOC or a TonCenter decoded payload.
 * Text comments are opcode 0 followed by the UTF-8 tail.
 */
export function decodeTonComment(msg: TonV3Message | undefined): string | null {
  if (!msg) return null;
  const decoded = msg.message_content?.decoded;
  if (decoded?.comment) return decoded.comment;
  if (decoded?.text) return decoded.text;
  if (typeof msg.message === "string" && msg.message.length > 0 && !msg.message.startsWith("te6")) {
    return msg.message;
  }
  const body = msg.message_content?.body;
  if (!body) return null;
  try {
    const cell = Cell.fromBoc(Buffer.from(body, "base64"))[0];
    const slice = cell.beginParse();
    if (slice.remainingBits < 32) return null;
    const op = slice.loadUint(32);
    if (op !== 0) return null;
    return slice.loadStringTail();
  } catch {
    return null;
  }
}

export function looksLikeBoc(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith("te6") || /^[A-Za-z0-9+/]+=*$/.test(trimmed) && trimmed.length > 80;
}

/** Hash of the first message in a TonConnect BOC, hex-encoded. */
export function messageHashFromBoc(boc: string): string | null {
  try {
    const cell = Cell.fromBoc(Buffer.from(boc, "base64"))[0];
    try {
      const message = loadMessage(cell.beginParse());
      return message.body.hash().toString("hex");
    } catch {
      return cell.hash().toString("hex");
    }
  } catch {
    return null;
  }
}

async function tonGet(url: string, apiKey?: string): Promise<TonV3TransactionsResponse> {
  const resp = await fetch(url, { headers: toncenterRequestHeaders(apiKey) });
  if (!resp.ok) {
    throw new Error(`TON API error: ${resp.status} ${resp.statusText}`);
  }
  return (await resp.json()) as TonV3TransactionsResponse;
}

/**
 * Find the TON transaction for a submitted hash or TonConnect BOC.
 * Tries `/transactions?hash=`, then `/transactionsByMessage?msg_hash=`.
 */
export async function fetchTonTransaction(
  txHashOrBoc: string,
  apiBase: string,
  apiKey?: string,
): Promise<{ tx: TonV3Transaction; addressBook?: TonV3TransactionsResponse["address_book"] } | null> {
  const byHash = await tonGet(
    `${apiBase}/transactions?hash=${encodeURIComponent(txHashOrBoc)}&limit=1`,
    apiKey,
  );
  if (byHash.transactions && byHash.transactions.length > 0) {
    return { tx: byHash.transactions[0], addressBook: byHash.address_book };
  }

  const msgHash = looksLikeBoc(txHashOrBoc) ? messageHashFromBoc(txHashOrBoc) : txHashOrBoc;
  if (!msgHash) return null;

  const byMsg = await tonGet(
    `${apiBase}/transactionsByMessage?msg_hash=${encodeURIComponent(msgHash)}&limit=5&direction=in`,
    apiKey,
  );
  if (byMsg.transactions && byMsg.transactions.length > 0) {
    return { tx: byMsg.transactions[0], addressBook: byMsg.address_book };
  }
  return null;
}

export async function fetchRecentTonTransactions(
  account: string,
  apiBase: string,
  limit = 20,
  apiKey?: string,
): Promise<TonV3TransactionsResponse> {
  return tonGet(
    `${apiBase}/transactions?account=${encodeURIComponent(account)}&limit=${limit}&sort=desc`,
    apiKey,
  );
}

export function assertGramChain(chainId: ChainId): asserts chainId is "ton" | "ton_testnet" {
  if (!isGramChain(chainId)) {
    throw new Error(`Gram is only supported on ton or ton_testnet, got ${chainId}`);
  }
}
