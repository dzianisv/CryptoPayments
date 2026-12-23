import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("@tonconnect/ui-react", () => ({
  TonConnectUIProvider: ({
    manifestUrl,
    actionsConfiguration,
    children,
  }: {
    manifestUrl: string;
    actionsConfiguration?: { returnStrategy?: string };
    children: React.ReactNode;
  }) => (
    <div
      data-testid="tonconnect"
      data-manifest={manifestUrl}
      data-return-strategy={actionsConfiguration?.returnStrategy ?? ""}
    >
      {children}
    </div>
  ),
}));

import {
  Providers,
  TONCONNECT_FALLBACK_ORIGIN,
  tonConnectManifestUrl,
} from "@/app/providers";

describe("TonConnect manifest URL", () => {
  it("points the static manifest at https://pay.agentlabs.cc", () => {
    const raw = readFileSync(resolve(__dirname, "../../../public/tonconnect-manifest.json"), "utf8");
    const manifest = JSON.parse(raw) as {
      url: string;
      iconUrl: string;
      termsOfUseUrl: string;
      privacyPolicyUrl: string;
      name: string;
    };
    expect(manifest.url).toBe("https://pay.agentlabs.cc");
    expect(manifest.iconUrl).toBe("https://pay.agentlabs.cc/globe.svg");
    expect(manifest.termsOfUseUrl).toBe("https://pay.agentlabs.cc");
    expect(manifest.privacyPolicyUrl).toBe("https://pay.agentlabs.cc");
    expect(raw).not.toContain("pay.oclawbox.com");
    expect(manifest).toMatchObject({ name: "AgentLabs Pay" });
  });

  it("derives the manifest URL from the current origin", () => {
    expect(tonConnectManifestUrl("https://pay.agentlabs.cc")).toBe(
      "https://pay.agentlabs.cc/tonconnect-manifest.json",
    );
    expect(tonConnectManifestUrl(window.location.origin)).toBe(
      `${window.location.origin}/tonconnect-manifest.json`,
    );
  });

  it("falls back to the production pay host", () => {
    expect(TONCONNECT_FALLBACK_ORIGIN).toBe("https://pay.agentlabs.cc");
    expect(tonConnectManifestUrl()).toBe(`${window.location.origin}/tonconnect-manifest.json`);
  });

  it("passes the current-origin manifest URL to TonConnectUIProvider", () => {
    render(
      <Providers>
        <span>child</span>
      </Providers>,
    );
    expect(screen.getByTestId("tonconnect")).toHaveAttribute(
      "data-manifest",
      `${window.location.origin}/tonconnect-manifest.json`,
    );
  });

  it("wires returnStrategy back on TonConnectUIProvider", () => {
    render(
      <Providers>
        <span>child</span>
      </Providers>,
    );
    expect(screen.getByTestId("tonconnect")).toHaveAttribute("data-return-strategy", "back");
  });
});
