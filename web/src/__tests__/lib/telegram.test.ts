import { describe, it, expect, beforeEach } from "vitest";
import { isTelegramMiniApp } from "@/lib/telegram";

describe("isTelegramMiniApp", () => {
  beforeEach(() => {
    window.Telegram = undefined;
    Object.defineProperty(window, "location", {
      value: { ...window.location, hash: "" },
      writable: true,
      configurable: true,
    });
  });

  it("detects Mini App from initData", () => {
    window.Telegram = { WebApp: { ready() {}, expand() {}, close() {}, initData: "abc" } };
    expect(isTelegramMiniApp()).toBe(true);
  });

  it("detects Mini App from tgWebAppData in the hash", () => {
    Object.defineProperty(window, "location", {
      value: { ...window.location, hash: "#tgWebAppData=foo" },
      writable: true,
      configurable: true,
    });
    expect(isTelegramMiniApp()).toBe(true);
  });

  it("is false in a regular browser", () => {
    expect(isTelegramMiniApp()).toBe(false);
  });
});
