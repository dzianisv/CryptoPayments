"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { buildGramDeepLink } from "@/lib/wallets/ton";

interface GramFallbackProps {
  walletAddress: string;
  nanograms: string;
  comment: string;
  gramAmount: string;
  disabled?: boolean;
  locating?: boolean;
  onPaid: () => void;
  onInitiate?: () => void;
}

export function GramFallback({
  walletAddress,
  nanograms,
  comment,
  gramAmount,
  disabled,
  locating,
  onPaid,
  onInitiate,
}: GramFallbackProps) {
  const deepLink = buildGramDeepLink({
    toAddress: walletAddress,
    nanograms,
    comment,
  });
  const [qr, setQr] = useState<string>("");

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(deepLink, { margin: 1, width: 196 })
      .then((url) => {
        if (!cancelled) setQr(url);
      })
      .catch(() => {
        if (!cancelled) setQr("");
      });
    return () => {
      cancelled = true;
    };
  }, [deepLink]);

  return (
    <div className="mt-4 space-y-3 rounded-lg border border-border bg-background/40 p-3">
      <p className="text-xs text-muted">
        Or send {gramAmount} GRAM from any TON wallet. The transfer must include
        the checkout reference as its text comment.
      </p>
      <div className="break-all font-mono text-xs">{walletAddress}</div>
      <div className="text-xs text-muted">
        Amount: <span className="font-mono text-foreground">{nanograms}</span> nanograms
      </div>
      <div className="text-xs text-muted">
        Comment: <span className="font-mono text-foreground">{comment}</span>
      </div>
      {qr && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={qr} alt="Gram payment QR code" className="mx-auto h-40 w-40 rounded bg-white p-1" />
      )}
      <a
        href={deepLink}
        onClick={() => onInitiate?.()}
        className="block w-full rounded-lg border border-[#0098ea] px-4 py-2 text-center text-sm font-semibold text-[#0098ea] hover:bg-[#0098ea]/10"
      >
        Open in TON wallet
      </a>
      <button
        type="button"
        onClick={() => {
          onInitiate?.();
          onPaid();
        }}
        disabled={disabled || locating}
        className={`w-full rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white ${
          disabled || locating ? "opacity-50 cursor-not-allowed" : "hover:bg-accent-hover cursor-pointer"
        }`}
      >
        {locating ? "Looking for your transfer..." : "I've paid"}
      </button>
    </div>
  );
}
