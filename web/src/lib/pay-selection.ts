import {
  CHAINS,
  tokensForChain,
  type ChainId,
  type TokenId,
} from "./config";

const DEFAULT_CHAIN: ChainId = "base";
const DEFAULT_TOKEN: TokenId = "usdc";
const CHAIN_IDS = new Set<string>(CHAINS.map((chain) => chain.id));
const TOKEN_IDS = new Set<string>(["usdc", "usdt", "gram"]);

function normalizeParam(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function defaultTokenForChain(chain: ChainId): TokenId {
  const available = tokensForChain(chain);
  if (available.some((token) => token.id === DEFAULT_TOKEN)) return DEFAULT_TOKEN;
  return available[0]?.id ?? DEFAULT_TOKEN;
}

/** Resolve optional `/pay?chain=&token=` hints. Unknown values fall back to the default pair. */
export function resolvePayQuerySelection(input: {
  chainParam?: string | null;
  tokenParam?: string | null;
  showTestnets?: boolean;
  enabledChains?: readonly string[];
}): { chain: ChainId; token: TokenId; showTestnets: boolean } {
  const requestedChain = normalizeParam(input.chainParam);
  const requestedToken = normalizeParam(input.tokenParam);
  const enabled = input.enabledChains
    ? new Set(input.enabledChains.map((chain) => chain.toLowerCase()))
    : null;

  let showTestnets = Boolean(input.showTestnets);
  let chain: ChainId = DEFAULT_CHAIN;

  if (requestedChain && CHAIN_IDS.has(requestedChain)) {
    const candidate = requestedChain as ChainId;
    const meta = CHAINS.find((item) => item.id === candidate);
    const enabledOk = !enabled || enabled.has(candidate);
    if (meta && enabledOk) {
      if (meta.testnet) {
        // An explicit testnet chain is honored when /api/config lists it,
        // and that request also reveals the testnet picker.
        showTestnets = true;
      }
      chain = candidate;
    }
  }

  const available = tokensForChain(chain);
  let token = defaultTokenForChain(chain);
  if (requestedToken && TOKEN_IDS.has(requestedToken)) {
    const candidate = requestedToken as TokenId;
    if (available.some((item) => item.id === candidate)) {
      token = candidate;
    }
  }

  return { chain, token, showTestnets };
}
