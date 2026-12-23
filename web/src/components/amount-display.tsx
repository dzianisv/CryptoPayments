"use client";

import { useEffect, useState } from "react";
import type { ChainId, TokenId } from "@/lib/config";

const CHAIN_NAMES: Record<ChainId, string> = {
  base: "Base",
  eth: "Ethereum",
  sol: "Solana",
  ton: "TON",
  base_sepolia: "Base Sepolia",
  eth_sepolia: "Ethereum Sepolia",
  ton_testnet: "TON Testnet",
};

interface AmountDisplayProps {
  amount: number;
  token: TokenId;
  chain: ChainId;
  gramAmount?: string;
  quoteExpiresAt?: string;
  quoteLoading?: boolean;
}

function formatGramAmount(gramAmount: string): string {
  const value = Number(gramAmount);
  if (!Number.isFinite(value)) return gramAmount;
  return value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 9,
  });
}

export function AmountDisplay({
  amount,
  token,
  chain,
  gramAmount,
  quoteExpiresAt,
  quoteLoading,
}: AmountDisplayProps) {
  const [remaining, setRemaining] = useState<string | null>(null);

  useEffect(() => {
    if (!quoteExpiresAt) {
      setRemaining(null);
      return;
    }
    const tick = () => {
      const ms = Date.parse(quoteExpiresAt) - Date.now();
      if (ms <= 0) {
        setRemaining("expired");
        return;
      }
      const total = Math.floor(ms / 1000);
      const m = Math.floor(total / 60);
      const s = total % 60;
      setRemaining(`${m}:${s.toString().padStart(2, "0")}`);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [quoteExpiresAt]);

  if (token === "gram") {
    return (
      <div className="rounded-xl border border-border bg-surface p-5 text-center">
        <div className="text-4xl font-bold tracking-tight">${amount.toFixed(2)}</div>
        {quoteLoading && !gramAmount ? (
          <div className="mt-2 text-sm text-muted">Getting price…</div>
        ) : gramAmount ? (
          <div className="mt-1 text-base text-muted">≈ {formatGramAmount(gramAmount)} GRAM</div>
        ) : null}
        {remaining && remaining !== "expired" && (
          <div className="mt-2 text-xs text-muted">Price locked for {remaining}</div>
        )}
        {remaining === "expired" && (
          <div className="mt-2 text-xs text-warning">Price expired</div>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-surface p-5 text-center">
      <div className="text-3xl font-bold tracking-tight">
        ${amount.toFixed(2)}
      </div>
      <div className="mt-1 text-sm text-muted">
        {token.toUpperCase()} on {CHAIN_NAMES[chain]}
      </div>
    </div>
  );
}
