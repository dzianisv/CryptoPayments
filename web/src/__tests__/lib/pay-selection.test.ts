import { describe, it, expect } from "vitest";
import { resolvePayQuerySelection } from "@/lib/pay-selection";

const enabledChains = ["base", "eth", "sol", "ton", "base_sepolia", "eth_sepolia", "ton_testnet"];

describe("resolvePayQuerySelection", () => {
  it("defaults to Base USDC when chain and token are omitted", () => {
    expect(resolvePayQuerySelection({ enabledChains })).toEqual({
      chain: "base",
      token: "usdc",
      showTestnets: false,
    });
  });

  it("preselects TON and Gram from chain=ton&token=gram", () => {
    expect(
      resolvePayQuerySelection({
        chainParam: "ton",
        tokenParam: "gram",
        enabledChains,
      }),
    ).toEqual({
      chain: "ton",
      token: "gram",
      showTestnets: false,
    });
  });

  it("matches chain and token case-insensitively", () => {
    expect(
      resolvePayQuerySelection({
        chainParam: "TON",
        tokenParam: "GRAM",
        enabledChains,
      }),
    ).toEqual({
      chain: "ton",
      token: "gram",
      showTestnets: false,
    });
  });

  it("preselects ton_testnet Gram when /api/config lists that chain", () => {
    expect(
      resolvePayQuerySelection({
        chainParam: "ton_testnet",
        tokenParam: "gram",
        enabledChains,
      }),
    ).toEqual({
      chain: "ton_testnet",
      token: "gram",
      showTestnets: true,
    });
  });

  it("falls back to the default pair for unknown chain or token values", () => {
    expect(
      resolvePayQuerySelection({
        chainParam: "dogecoin",
        tokenParam: "btc",
        enabledChains,
      }),
    ).toEqual({
      chain: "base",
      token: "usdc",
      showTestnets: false,
    });
  });

  it("keeps TON and falls back to USDC when the requested token is invalid on TON", () => {
    expect(
      resolvePayQuerySelection({
        chainParam: "ton",
        tokenParam: "ausd",
        enabledChains,
      }),
    ).toEqual({
      chain: "ton",
      token: "usdc",
      showTestnets: false,
    });
  });

  it("ignores gram when the selected chain cannot pay Gram", () => {
    expect(
      resolvePayQuerySelection({
        chainParam: "base",
        tokenParam: "gram",
        enabledChains,
      }),
    ).toEqual({
      chain: "base",
      token: "usdc",
      showTestnets: false,
    });
  });

  it("ignores a chain that /api/config does not list", () => {
    expect(
      resolvePayQuerySelection({
        chainParam: "ton",
        tokenParam: "gram",
        enabledChains: ["base", "eth"],
      }),
    ).toEqual({
      chain: "base",
      token: "usdc",
      showTestnets: false,
    });
  });
});
