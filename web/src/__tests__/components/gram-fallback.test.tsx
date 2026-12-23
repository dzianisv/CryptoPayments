import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { GramFallback } from "@/components/gram-fallback";

vi.mock("@/lib/wallets/ton", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/wallets/ton")>();
  return {
    ...actual,
    buildGramDeepLink: vi.fn(actual.buildGramDeepLink),
  };
});

describe("GramFallback", () => {
  it("shows human-readable GRAM and never nanograms in copy", () => {
    render(
      <GramFallback
        walletAddress="TONWallet456"
        nanograms="6666666667"
        comment="pi_gram_quote"
        gramAmount="6.666666667"
        onPaid={() => {}}
      />,
    );

    expect(screen.getAllByText(/6\.666666667 GRAM/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/nanograms/i)).not.toBeInTheDocument();
    expect(screen.queryByText("6666666667")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open in TON wallet" })).toHaveAttribute(
      "href",
      "ton://transfer/TONWallet456?amount=6666666667&text=pi_gram_quote",
    );
    expect(screen.getAllByRole("button", { name: "Copy" })).toHaveLength(3);
  });
});
