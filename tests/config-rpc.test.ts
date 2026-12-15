import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

// Regression for AgentPod #6210 step 27: the eth_sepolia verification RPC
// defaulted to https://rpc.sepolia.org, which now returns Apache 404 for
// JSON-RPC POSTs, so every real aUSD verification failed with HTTP 500.
// The default must be an endpoint that actually answers eth_* calls, and
// the RPC_ETH_SEPOLIA env override must still win over it.
describe("loadConfig RPC defaults", () => {
  const saved = { ...process.env };

  afterEach(() => {
    for (const key of ["RPC_ETH_SEPOLIA", "RPC_BASE_SEPOLIA", "RPC_BASE", "RPC_ETH"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it("defaults eth_sepolia RPC to a working public endpoint, not rpc.sepolia.org", () => {
    delete process.env.RPC_ETH_SEPOLIA;
    const url = loadConfig().rpc.eth_sepolia;
    expect(url).not.toBe("https://rpc.sepolia.org");
    expect(url).toBe("https://ethereum-sepolia-rpc.publicnode.com");
  });

  it("RPC_ETH_SEPOLIA env override wins over the default", () => {
    process.env.RPC_ETH_SEPOLIA = "https://example.invalid/sepolia";
    expect(loadConfig().rpc.eth_sepolia).toBe("https://example.invalid/sepolia");
  });
});
