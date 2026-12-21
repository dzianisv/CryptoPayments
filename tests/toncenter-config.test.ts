import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const KEYS = ["TONCENTER_API_KEY", "TONCENTER_TESTNET_API_KEY"] as const;
const saved: Record<string, string | undefined> = {};

for (const key of KEYS) saved[key] = process.env[key];

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("loadConfig Toncenter API keys", () => {
  it("leaves both keys empty when the env vars are unset", () => {
    delete process.env.TONCENTER_API_KEY;
    delete process.env.TONCENTER_TESTNET_API_KEY;
    const cfg = loadConfig();
    expect(cfg.toncenterApiKey).toEqual({ ton: "", ton_testnet: "" });
  });

  it("reads mainnet and testnet keys independently", () => {
    process.env.TONCENTER_API_KEY = "mainnet-key";
    process.env.TONCENTER_TESTNET_API_KEY = "testnet-key";
    const cfg = loadConfig();
    expect(cfg.toncenterApiKey.ton).toBe("mainnet-key");
    expect(cfg.toncenterApiKey.ton_testnet).toBe("testnet-key");
  });
});
