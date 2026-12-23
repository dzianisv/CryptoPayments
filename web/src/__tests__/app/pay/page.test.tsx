import React from "react";
import { render, screen, waitFor, act } from "@testing-library/react";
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

vi.mock("@/lib/wallets/ton", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/wallets/ton")>();
  return {
    ...actual,
    buildTonTransferMessage: vi.fn(),
    buildGramTransferMessage: vi.fn(actual.buildGramTransferMessage),
    buildGramDeepLink: vi.fn(() => "ton://transfer/TONWallet456?amount=1&text=pi_test"),
  };
});

const mockOpenModal = vi.fn();
const mockOpenSingleWalletModal = vi.fn();
const mockSendTransaction = vi.fn();
let mockTonAddress = "";

vi.mock("@tonconnect/ui-react", () => ({
  useTonConnectUI: () => [
    {
      openModal: mockOpenModal,
      openSingleWalletModal: mockOpenSingleWalletModal,
      sendTransaction: mockSendTransaction,
      onModalStateChange: () => () => {},
      onSingleWalletModalStateChange: () => () => {},
    },
    vi.fn(),
  ],
  useTonAddress: () => mockTonAddress,
  TonConnectUIProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import { fetchConfig, fetchGramQuote, locateGramTransfer, submitPayment } from "@/lib/api";
import { buildGramTransferMessage } from "@/lib/wallets/ton";
import { Cell } from "@ton/core";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
    window.Telegram = undefined;
    mockTonAddress = "";
    mockOpenModal.mockResolvedValue(undefined);
    mockOpenSingleWalletModal.mockResolvedValue(undefined);
    mockSendTransaction.mockReset();
  });

  function enableTelegramMiniApp(extra: Record<string, unknown> = {}) {
    window.Telegram = {
      WebApp: {
        ready: vi.fn(),
        expand: vi.fn(),
        close: vi.fn(),
        initData: "test_init_data",
        ...extra,
      },
    };
  }

  function gramPayParams(extra: Record<string, string> = {}) {
    setUrlParams({
      uid: "12345",
      plan: "starter",
      idtype: "tg",
      chain: "ton",
      token: "gram",
      ...extra,
    });
  }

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
    expect(screen.queryByText(/User 12345/)).not.toBeInTheDocument();
    expect(screen.getByText(/Starter plan/)).toBeInTheDocument();
  });

  it("shows error message when config fails to load", async () => {
    vi.mocked(fetchConfig).mockRejectedValue(new Error("Network error"));
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("Failed to load payment configuration")).toBeInTheDocument();
    });
  });

  it("asks the payer to open the payment link from Telegram when uid is missing", async () => {
    setUrlParams({});
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("Open this payment link from your Telegram bot to finish checking out.")).toBeInTheDocument();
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

  it("does not show OpenClaw footer branding", async () => {
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("Pay with Crypto")).toBeInTheDocument();
    });
    expect(screen.queryByText("Powered by OpenClaw")).not.toBeInTheDocument();
  });

  it("preselects TON and Gram from chain=ton&token=gram and hides network/token pickers", async () => {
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
      expect(screen.getByText("Pay with Telegram Money")).toBeInTheDocument();
    });
    expect(screen.queryByText("Select network")).not.toBeInTheDocument();
    expect(screen.queryByText("Select token")).not.toBeInTheDocument();
    expect(screen.queryByText("Base")).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Pay $5.00 with Telegram Money" })).toBeInTheDocument();
  });

  it("matches chain and token query params case-insensitively", async () => {
    setUrlParams({ uid: "12345", plan: "starter", idtype: "tg", chain: "TON", token: "GRAM" });
    render(<PayPage />);
    await waitFor(() => {
      expect(screen.getByText("Pay with Telegram Money")).toBeInTheDocument();
    });
    expect(await screen.findByRole("button", { name: "Pay $5.00 with Telegram Money" })).toBeInTheDocument();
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
      expect(screen.getByText("Pay with Telegram Money")).toBeInTheDocument();
    });
    expect(screen.queryByText("Select network")).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Pay $5.00 with Telegram Money" })).toBeInTheDocument();
  });

  it("parses Telegram start_param for plan and uid", async () => {
    setUrlParams({});
    window.Telegram = {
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
    expect(screen.queryByText(/Alice/)).not.toBeInTheDocument();
    expect(screen.getByText(/Pro plan/)).toBeInTheDocument();
  });

  it("renders a single Pay with Telegram Money CTA and collapses Gram fallback in a Mini App", async () => {
    enableTelegramMiniApp();
    gramPayParams();
    render(<PayPage />);

    const payButton = await screen.findByRole("button", { name: "Pay $5.00 with Telegram Money" });
    await waitFor(() => expect(payButton).toBeEnabled());
    expect(screen.queryByText("Connect TON Wallet")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pay another way" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("I've paid")).not.toBeInTheDocument();
    expect(screen.queryByText("Open in TON wallet")).not.toBeInTheDocument();
  });

  it("collapses Gram fallback outside Telegram too", async () => {
    gramPayParams();
    render(<PayPage />);

    const payButton = await screen.findByRole("button", { name: "Pay $5.00 with Telegram Money" });
    await waitFor(() => expect(payButton).toBeEnabled());
    expect(screen.getByRole("button", { name: "Pay another way" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("I've paid")).not.toBeInTheDocument();
    expect(screen.queryByText("Open in TON wallet")).not.toBeInTheDocument();
    expect(screen.queryByText("Connect TON Wallet")).not.toBeInTheDocument();
  });

  it("expands Gram fallback when Pay another way is clicked", async () => {
    const user = userEvent.setup();
    enableTelegramMiniApp();
    gramPayParams();
    render(<PayPage />);

    const toggle = await screen.findByRole("button", { name: "Pay another way" });
    expect(screen.queryByText("I've paid")).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("I've paid")).toBeInTheDocument();
    expect(screen.getByText("Open in TON wallet")).toBeInTheDocument();
    expect(screen.getByText("pi_gram_quote")).toBeInTheDocument();
    expect(screen.getAllByText(/6.67 GRAM|6.666666667 GRAM/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/nanograms/i)).not.toBeInTheDocument();
  });

  it("sends the Gram BOC and submits it after Pay with Telegram Money", async () => {
    const user = userEvent.setup();
    enableTelegramMiniApp();
    gramPayParams();
    mockTonAddress = "0:abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890";
    mockSendTransaction.mockResolvedValue({ boc: "te6cckGramBoc" });
    vi.mocked(submitPayment).mockResolvedValue({
      payment: {
        id: "pay_1",
        status: "verified",
        amount_usd: 5,
        token: "gram",
        chain_id: "ton",
        plan_id: "starter",
        tx_hash: "te6cckGramBoc",
      },
    });

    render(<PayPage />);
    const payButton = await screen.findByRole("button", { name: "Pay $5.00 with Telegram Money" });
    await waitFor(() => expect(payButton).toBeEnabled());
    await user.click(payButton);

    expect(buildGramTransferMessage).toHaveBeenCalledWith({
      toAddress: "TONWallet456",
      nanograms: "6666666667",
      comment: "pi_gram_quote",
    });
    const txMessage = mockSendTransaction.mock.calls[0][0] as {
      messages: Array<{ payload: string }>;
    };
    const slice = Cell.fromBoc(Buffer.from(txMessage.messages[0].payload, "base64"))[0].beginParse();
    expect(slice.loadUint(32)).toBe(0);
    expect(slice.loadStringTail()).toBe("pi_gram_quote");

    await waitFor(() => {
      expect(submitPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          txHash: "te6cckGramBoc",
          chainId: "ton",
          token: "gram",
          quoteId: "pi_gram_quote",
        }),
      );
    });
  });

  it("shows Getting price while the Gram quote is loading", async () => {
    enableTelegramMiniApp();
    gramPayParams();
    vi.mocked(fetchGramQuote).mockReturnValue(new Promise(() => {}));
    render(<PayPage />);

    const payButton = await screen.findByRole("button", { name: "Getting price…" });
    expect(payButton).toBeDisabled();
  });

  it("shows Price expired and Refresh price when the Gram quote is expired", async () => {
    const user = userEvent.setup();
    enableTelegramMiniApp();
    gramPayParams();
    vi.mocked(fetchGramQuote).mockResolvedValueOnce({
      quoteId: "pi_gram_quote",
      chainId: "ton",
      token: "gram",
      amountUsd: 5,
      gramUsdRate: 0.75,
      rateSource: "coingecko:the-open-network",
      nanograms: "6666666667",
      gramAmount: "6.666666667",
      expiresAt: new Date(Date.now() - 1000).toISOString(),
      expiresInSeconds: 0,
      wallet: "TONWallet456",
      comment: "pi_gram_quote",
      decimals: 9,
    });
    render(<PayPage />);

    expect((await screen.findAllByText("Price expired")).length).toBeGreaterThan(0);
    const refresh = screen.getByRole("button", { name: "Refresh price" });
    vi.mocked(fetchGramQuote).mockResolvedValueOnce({
      quoteId: "pi_gram_quote_2",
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
      comment: "pi_gram_quote_2",
      decimals: 9,
    });
    await user.click(refresh);
    expect(await screen.findByRole("button", { name: "Pay $5.00 with Telegram Money" })).toBeEnabled();
  });

  it("wires returnStrategy back on TonConnectUIProvider", () => {
    const source = readFileSync(resolve(__dirname, "../../../app/providers.tsx"), "utf8");
    expect(source).toContain('actionsConfiguration={{ returnStrategy: "back" }}');
  });

  it("does not locate a Gram transfer when activated fires before payment", async () => {
    const handlers: Record<string, () => void> = {};
    enableTelegramMiniApp({
      onEvent: (event: string, handler: () => void) => {
        handlers[event] = handler;
      },
      offEvent: vi.fn(),
    });
    gramPayParams();
    render(<PayPage />);

    const payButton = await screen.findByRole("button", { name: "Pay $5.00 with Telegram Money" });
    await waitFor(() => expect(payButton).toBeEnabled());
    handlers.activated?.();
    expect(locateGramTransfer).not.toHaveBeenCalled();
  });

  it("locates a Gram transfer once after payment and unregisters activated on unmount", async () => {
    const user = userEvent.setup();
    const handlers: Record<string, () => void> = {};
    const offEvent = vi.fn();
    enableTelegramMiniApp({
      onEvent: (event: string, handler: () => void) => {
        handlers[event] = handler;
      },
      offEvent,
    });
    gramPayParams();
    vi.mocked(locateGramTransfer).mockResolvedValue({ txHash: "located_hash" });
    vi.mocked(submitPayment).mockResolvedValue({
      payment: {
        id: "pay_1",
        status: "verified",
        amount_usd: 5,
        token: "gram",
        chain_id: "ton",
        plan_id: "starter",
        tx_hash: "located_hash",
      },
    });

    const { unmount } = render(<PayPage />);
    const payButton = await screen.findByRole("button", { name: "Pay $5.00 with Telegram Money" });
    await waitFor(() => expect(payButton).toBeEnabled());
    await user.click(payButton);

    await act(async () => {
      handlers.activated?.();
    });
    await waitFor(() => {
      expect(locateGramTransfer).toHaveBeenCalledTimes(1);
    });

    unmount();
    expect(offEvent).toHaveBeenCalledWith("activated", expect.any(Function));
  });

  it("uses openModal on ton_testnet Mini App Gram checkout", async () => {
    const user = userEvent.setup();
    enableTelegramMiniApp();
    gramPayParams({ chain: "ton_testnet", token: "gram", test: "true" });
    render(<PayPage />);

    const payButton = await screen.findByRole("button", { name: "Pay $5.00 with Telegram Money" });
    await waitFor(() => expect(payButton).toBeEnabled());
    await user.click(payButton);

    expect(mockOpenModal).toHaveBeenCalled();
    expect(mockOpenSingleWalletModal).not.toHaveBeenCalled();
  });

  it("forwards signed tenantType fields on Gram quote outside Telegram", async () => {
    gramPayParams({
      tenantType: "team",
      vmp: "hetzner",
      hostType: "vps",
      deploymentType: "openclaw",
      exp: "1999999999",
      sig: "abc123",
    });
    render(<PayPage />);

    await waitFor(() => {
      expect(fetchGramQuote).toHaveBeenCalledWith(
        expect.objectContaining({
          chainId: "ton",
          token: "gram",
          uid: "12345",
          tenantType: "team",
          vmProvider: "hetzner",
          hostType: "vps",
          deploymentType: "openclaw",
          exp: "1999999999",
          sig: "abc123",
        }),
      );
    });
    expect(vi.mocked(fetchGramQuote).mock.calls[0][0].initData).toBeUndefined();
  });

  it("forwards Mini App initData together with signed tenantType on Gram quote", async () => {
    enableTelegramMiniApp();
    gramPayParams({
      tenantType: "team",
      vmp: "hetzner",
      hostType: "vps",
      deploymentType: "openclaw",
      exp: "1999999999",
      sig: "abc123",
    });
    render(<PayPage />);

    await waitFor(() => {
      expect(fetchGramQuote).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantType: "team",
          vmProvider: "hetzner",
          hostType: "vps",
          deploymentType: "openclaw",
          initData: "test_init_data",
          exp: "1999999999",
          sig: "abc123",
        }),
      );
    });
  });

  it("forwards signed tenantType fields and Mini App initData on Gram locate", async () => {
    const user = userEvent.setup();
    const handlers: Record<string, () => void> = {};
    enableTelegramMiniApp({
      onEvent: (event: string, handler: () => void) => {
        handlers[event] = handler;
      },
      offEvent: vi.fn(),
    });
    gramPayParams({
      tenantType: "team",
      vmp: "hetzner",
      hostType: "vps",
      deploymentType: "openclaw",
      exp: "1999999999",
      sig: "abc123",
    });
    vi.mocked(locateGramTransfer).mockResolvedValue({ txHash: "located_hash" });
    vi.mocked(submitPayment).mockResolvedValue({
      payment: {
        id: "pay_1",
        status: "verified",
        amount_usd: 5,
        token: "gram",
        chain_id: "ton",
        plan_id: "starter",
        tx_hash: "located_hash",
      },
    });

    render(<PayPage />);
    const payButton = await screen.findByRole("button", { name: "Pay $5.00 with Telegram Money" });
    await waitFor(() => expect(payButton).toBeEnabled());
    await user.click(payButton);

    await act(async () => {
      handlers.activated?.();
    });
    await waitFor(() => {
      expect(locateGramTransfer).toHaveBeenCalledWith(
        expect.objectContaining({
          quoteId: "pi_gram_quote",
          tenantType: "team",
          vmProvider: "hetzner",
          hostType: "vps",
          deploymentType: "openclaw",
          initData: "test_init_data",
          exp: "1999999999",
          sig: "abc123",
        }),
      );
    });
    await waitFor(() => {
      expect(submitPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantType: "team",
          vmProvider: "hetzner",
          hostType: "vps",
          deploymentType: "openclaw",
          initData: "test_init_data",
        }),
      );
    });
  });

  it("forwards signed tenantType fields on Gram locate outside Telegram", async () => {
    const user = userEvent.setup();
    gramPayParams({
      tenantType: "team",
      vmp: "hetzner",
      hostType: "vps",
      deploymentType: "openclaw",
      exp: "1999999999",
      sig: "abc123",
    });
    vi.mocked(locateGramTransfer).mockResolvedValue({ txHash: "located_hash" });
    vi.mocked(submitPayment).mockResolvedValue({
      payment: {
        id: "pay_1",
        status: "verified",
        amount_usd: 5,
        token: "gram",
        chain_id: "ton",
        plan_id: "starter",
        tx_hash: "located_hash",
      },
    });

    render(<PayPage />);
    await user.click(await screen.findByRole("button", { name: "Pay another way" }));
    const paid = await screen.findByText("I've paid");
    await user.click(paid);

    await waitFor(() => {
      expect(locateGramTransfer).toHaveBeenCalledWith(
        expect.objectContaining({
          quoteId: "pi_gram_quote",
          tenantType: "team",
          vmProvider: "hetzner",
          hostType: "vps",
          deploymentType: "openclaw",
          exp: "1999999999",
          sig: "abc123",
        }),
      );
    });
    expect(vi.mocked(locateGramTransfer).mock.calls[0][0].initData).toBeUndefined();
  });

  it("treats HTTP 202 as pending, polls, then shows verified without flashing an error", async () => {
    const user = userEvent.setup();
    gramPayParams();
    mockTonAddress = "0:abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890";
    mockSendTransaction.mockResolvedValue({ boc: "te6cckGramBoc" });
    vi.mocked(submitPayment)
      .mockResolvedValueOnce({
        status: "pending",
        payment: {
          id: "pay_1",
          status: "pending",
          amount_usd: 5,
          token: "gram",
          chain_id: "ton",
          plan_id: "starter",
          tx_hash: "te6cckGramBoc",
        },
      })
      .mockResolvedValueOnce({
        payment: {
          id: "pay_1",
          status: "verified",
          amount_usd: 5,
          token: "gram",
          chain_id: "ton",
          plan_id: "starter",
          tx_hash: "te6cckGramBoc",
        },
      });

    render(<PayPage />);
    const payButton = await screen.findByRole("button", { name: "Pay $5.00 with Telegram Money" });
    await waitFor(() => expect(payButton).toBeEnabled());
    await user.click(payButton);

    expect(await screen.findByText("Confirming your payment…")).toBeInTheDocument();
    expect(screen.queryByText(/Verification failed/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Quote is no longer pending/i)).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText("Paid $5.00")).toBeInTheDocument();
    }, { timeout: 5000 });
    expect(screen.getByText("Starter plan")).toBeInTheDocument();
    expect(screen.getByText(/You can return to Telegram/)).toBeInTheDocument();
  });

  it("maps an expired checkout signature to plain payer copy", async () => {
    gramPayParams();
    vi.mocked(fetchGramQuote).mockRejectedValue(new Error("Authentication required"));
    render(<PayPage />);
    expect(
      await screen.findByText("This payment link expired. Return to the bot and tap Pay again."),
    ).toBeInTheDocument();
  });

  it("shows Return to Telegram after a Mini App payment succeeds", async () => {
    const user = userEvent.setup();
    enableTelegramMiniApp();
    gramPayParams();
    mockTonAddress = "0:abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890";
    mockSendTransaction.mockResolvedValue({ boc: "te6cckGramBoc" });
    vi.mocked(submitPayment).mockResolvedValue({
      payment: {
        id: "pay_1",
        status: "verified",
        amount_usd: 5,
        token: "gram",
        chain_id: "ton",
        plan_id: "starter",
        tx_hash: "te6cckGramBoc",
      },
    });

    render(<PayPage />);
    const payButton = await screen.findByRole("button", { name: "Pay $5.00 with Telegram Money" });
    await waitFor(() => expect(payButton).toBeEnabled());
    await user.click(payButton);

    expect(await screen.findByText("Paid $5.00")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Return to Telegram" })).toBeInTheDocument();
    expect(window.Telegram?.WebApp?.close).not.toHaveBeenCalled();
  });
});
