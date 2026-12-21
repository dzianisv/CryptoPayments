"use client";

import { TonConnectUIProvider } from "@tonconnect/ui-react";

/** Production pay host. Used when the page origin is not available (SSR). */
export const TONCONNECT_FALLBACK_ORIGIN = "https://pay.agentlabs.cc";

/** TonConnect manifest URL for the current origin, falling back to production. */
export function tonConnectManifestUrl(origin?: string): string {
  const base = (
    origin ??
    (typeof window !== "undefined" ? window.location.origin : TONCONNECT_FALLBACK_ORIGIN)
  ).replace(/\/+$/, "");
  return `${base}/tonconnect-manifest.json`;
}

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <TonConnectUIProvider
      manifestUrl={tonConnectManifestUrl()}
      actionsConfiguration={{ returnStrategy: "back" }}
    >
      {children}
    </TonConnectUIProvider>
  );
}
