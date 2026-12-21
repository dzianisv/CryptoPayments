import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock API module
vi.mock("@/lib/api", () => ({
  fetchConfig: vi.fn(),
  submitPayment: vi.fn(),
  fetchGramQuote: vi.fn(),
  locateGramTransfer: vi.fn(),
}));

// Mock wallet modules
vi.mock("@/lib/wallets/evm", () => ({
  isEvmAvailable: vi.fn(() => false),
  connectEvm: vi.fn(),
  sendEvmTransfer: vi.fn(),
}));

vi.mock("@/lib/wallets/solana", () => ({
  isSolanaAvailable: vi.fn(() => false),
  connectSolana: vi.fn(),
  sendSolanaTransfer: vi.fn(),
}));

vi.mock("@/lib/wallets/ton", () => ({
  buildTonTransferMessage: vi.fn(),
  buildGramTransferMessage: vi.fn(),
  buildGramDeepLink: vi.fn(() => "ton://transfer/TONWallet456?amount=1&text=pi_test"),
}));

vi.mock("@tonconnect/ui-react", () => ({
  useTonConnectUI: () => [{ openModal: vi.fn(), sendTransaction: vi.fn() }, vi.fn()],
  useTonAddress: () => "",
  TonConnectUIProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import { fetchConfig, fetchGramQuote } from "@/lib/api";
import PayPage from "@/app/pay/page";

const mockConfig = {
  wallets: {
    base: "0xBaseWallet",
    eth: "0xEthWallet",
    sol: "SolWallet123",
    ton: "TONWallet456",
    base_sepolia: "0xSepoliaWallet",
    ton_testnet: "TONTestnetWallet",
  },
  prices: { byok: 5, starter: 5, pro: 25, max: 100 },
  tokens: {
    base: { usdc: "0xBaseUSDC", usdt: "0xBaseUSDT" },
    eth: { usdc: "0xEthUSDC", usdt: "0xEthUSDT" },
    sol: { usdc: "SolUSDC", usdt: "SolUSDT" },
    ton: { usdc: "TonUSDC", usdt: "TonUSDT", gram: "" },
    base_sepolia: { usdc: "0xSepoliaUSDC", usdt: "0x" },
    ton_testnet: { usdc: "0x", usdt: "0x", gram: "" },
  },
  chains: ["base", "eth", "sol", "ton", "base_sepolia", "ton_testnet"],
};

function setUrlParams(params: Record<string, string>) {
  const url = new URL("http://localhost/pay");
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  Object.defineProperty(window, "location", {
    value: { ...window.location, search: url.search, href: url.href },
    writable: true,
    configurable: true,
  });
}

describe("PayPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: user identified via URL params
    setUrlParams({ uid: "12345", plan: "starter", idtype: "tg" });
    vi.mocked(fetchConfig).mockResolvedValue(mockConfig as any);
    vi.mocked(fetchGramQuote).mockResolvedValue({
      quoteId: "pi_gram_quote",
      chainId: "ton",
      token: "gram",
      amountUsd: 5,
      gramUsdRate: 0.75,
      rateSource: "coingecko:the-open-network",
      nanograms: "6666666667",
      gramAmount: "6.666666667",
      expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      expiresInSeconds: 1800,
      wallet: "TONWallet456",
      comment: "pi_gram_quote",
      decimals: 9,
    });
    // Ensure Telegram is undefined
    (window as any).Telegram = undefined;
  });

  it("shows loading spinner initially", () => {
    // Make fetchConfig hang
    vi.mocked(fetchConfig).mockReturnValue(new Promise(() => {}));
    render(<PayPage />);
    // Spinner has animate-spin class — just check no main content yet
    expect(screen.queryByText("Pay with Crypto")).not.toBeInTheDocument();
  });

  it("renders main payment UI after config loads", async () => {
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("Pay with Crypto")).toBeInTheDocument();
    });
    expect(screen.getByText(/User 12345/)).toBeInTheDocument();
    expect(screen.getByText(/Starter plan/)).toBeInTheDocument();
  });

  it("shows error message when config fails to load", async () => {
    vi.mocked(fetchConfig).mockRejectedValue(new Error("Network error"));
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("Failed to load payment configuration")).toBeInTheDocument();
    });
  });

  it("shows 'No user identified' when uid is missing", async () => {
    setUrlParams({});
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("No user identified")).toBeInTheDocument();
    });
  });

  it("displays correct amount for selected plan", async () => {
    setUrlParams({ uid: "12345", plan: "pro" });
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("$25.00")).toBeInTheDocument();
    });
  });

  it("renders all 3 steps", async () => {
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("Select network")).toBeInTheDocument();
    });
    expect(screen.getByText("Select token")).toBeInTheDocument();
    expect(screen.getByText("Send payment")).toBeInTheDocument();
  });

  it("renders chain selector with mainnet chains (hides testnet by default)", async () => {
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("Base")).toBeInTheDocument();
    });
    expect(screen.getByText("Ethereum")).toBeInTheDocument();
    expect(screen.getByText("Solana")).toBeInTheDocument();
    expect(screen.getByText("TON")).toBeInTheDocument();
    // Base Sepolia should be hidden by default
    expect(screen.queryByText("Base Sepolia")).not.toBeInTheDocument();
  });

  it("shows testnet chains when ?test=true is set", async () => {
    setUrlParams({ uid: "12345", plan: "starter", idtype: "tg", test: "true" });
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("Base")).toBeInTheDocument();
    });
    expect(screen.getByText("Base Sepolia")).toBeInTheDocument();
  });

  it("renders token selector with USDC and USDT", async () => {
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("USDC")).toBeInTheDocument();
    });
    expect(screen.getByText("USDT")).toBeInTheDocument();
    expect(screen.queryByText("Gram")).not.toBeInTheDocument();
  });

  it("offers Gram when TON is selected", async () => {
    const user = userEvent.setup();
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("TON")).toBeInTheDocument();
    });
    await user.click(screen.getByText("TON"));
    expect(screen.getByText("Gram")).toBeInTheDocument();
  });

  it("updates amount display when changing chain", async () => {
    const user = userEvent.setup();
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("USDC on Base")).toBeInTheDocument();
    });

    await user.click(screen.getByText("Ethereum"));
    expect(screen.getByText("USDC on Ethereum")).toBeInTheDocument();
  });

  it("updates amount display when changing token", async () => {
    const user = userEvent.setup();
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("USDC on Base")).toBeInTheDocument();
    });

    await user.click(screen.getByText("USDT"));
    expect(screen.getByText("USDT on Base")).toBeInTheDocument();
  });

  it("shows footer", async () => {
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("Powered by OpenClaw")).toBeInTheDocument();
    });
  });

  it("preselects TON and Gram from chain=ton&token=gram and shows Connect TON Wallet", async () => {
    setUrlParams({
      uid: "12345",
      plan: "starter",
      idtype: "tg",
      chain: "ton",
      token: "gram",
      exp: "1999999999",
      sig: "abc123",
    });
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("Gram on TON")).toBeInTheDocument();
    });
    expect(screen.getByText("Gram")).toBeInTheDocument();
    expect(screen.getByText("Connect TON Wallet")).toBeInTheDocument();
    expect(screen.getByText("TON").closest("button")!.className).toContain("border-accent");
    expect(screen.getByText("Gram").closest("button")!.className).toContain("border-accent");
  });

  it("matches chain and token query params case-insensitively", async () => {
    setUrlParams({ uid: "12345", plan: "starter", idtype: "tg", chain: "TON", token: "GRAM" });
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("Gram on TON")).toBeInTheDocument();
    });
    expect(screen.getByText("Connect TON Wallet")).toBeInTheDocument();
  });

  it("falls back to Base USDC when chain and token query params are unknown", async () => {
    setUrlParams({ uid: "12345", plan: "starter", idtype: "tg", chain: "dogecoin", token: "btc" });
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("USDC on Base")).toBeInTheDocument();
    });
    expect(screen.queryByText("Gram")).not.toBeInTheDocument();
    expect(screen.queryByText("Connect TON Wallet")).not.toBeInTheDocument();
  });

  it("preselects TON Testnet Gram when chain=ton_testnet is listed in config", async () => {
    setUrlParams({ uid: "12345", plan: "starter", idtype: "tg", chain: "ton_testnet", token: "gram" });
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("Gram on TON Testnet")).toBeInTheDocument();
    });
    expect(screen.getByText("TON Testnet")).toBeInTheDocument();
    expect(screen.getByText("Connect TON Wallet")).toBeInTheDocument();
  });

  it("parses Telegram start_param for plan and uid", async () => {
    setUrlParams({});
    (window as any).Telegram = {
      WebApp: {
        ready: vi.fn(),
        expand: vi.fn(),
        close: vi.fn(),
        initData: "test_init_data",
        initDataUnsafe: {
          user: { id: 99999, first_name: "Alice" },
          start_param: "pro_99999",
        },
      },
    };

    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("$25.00")).toBeInTheDocument();
    });
    expect(screen.getByText(/Alice/)).toBeInTheDocument();
    expect(screen.getByText(/Pro plan/)).toBeInTheDocument();
  });
});
