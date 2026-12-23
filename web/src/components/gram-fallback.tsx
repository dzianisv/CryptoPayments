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

function formatGramAmount(gramAmount: string): string {
  const value = Number(gramAmount);
  if (!Number.isFinite(value)) return gramAmount;
  return value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 9,
  });
}

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

function CopyRow({
  label,
  value,
  display,
}: {
  label: string;
  value: string;
  display?: string;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="rounded-lg border border-border bg-background/40 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted">{label}</span>
        <button
          type="button"
          onClick={async () => {
            const ok = await copyText(value);
            if (ok) {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }
          }}
          className="text-xs font-medium text-accent hover:text-accent-hover"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <div className="mt-1 break-all font-mono text-xs text-foreground">{display ?? value}</div>
    </div>
  );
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
  const readableAmount = formatGramAmount(gramAmount);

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
        Send {readableAmount} GRAM from any TON wallet and include the payment
        reference as the comment.
      </p>
      <CopyRow label="Amount" value={`${readableAmount} GRAM`} display={`${readableAmount} GRAM`} />
      <CopyRow label="Recipient" value={walletAddress} />
      <CopyRow label="Comment" value={comment} />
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
        {locating ? "Confirming your payment…" : "I've paid"}
      </button>
    </div>
  );
}
