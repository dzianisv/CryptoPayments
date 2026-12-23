"use client";

import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { fetchConfig, fetchGramQuote, locateGramTransfer, submitPayment, PaymentApiError } from "@/lib/api";
import {
  type AppConfig,
  type ChainId,
  type GramQuote,
  type TokenId,
  CHAINS,
  tokensForChain,
} from "@/lib/config";
import { resolvePayQuerySelection } from "@/lib/pay-selection";
import { ChainSelector } from "@/components/chain-selector";
import { TokenSelector } from "@/components/token-selector";
import { AmountDisplay } from "@/components/amount-display";
import { WalletConnect } from "@/components/wallet-connect";
import { StatusMessage, type StatusType } from "@/components/status-message";
import { GramFallback } from "@/components/gram-fallback";
import { bootTelegramMiniApp, isTelegramMiniApp } from "@/lib/telegram";
import { isPendingPaymentResult, isWalletCancellation, mapPayerError } from "@/lib/payer-errors";

const POLL_INTERVAL_MS = 3000;
const POLL_TIMEOUT_MS = 3 * 60 * 1000;

function planLabel(plan: string, topup: string): string {
  if (topup) return `${topup.charAt(0).toUpperCase() + topup.slice(1)} top-up`;
  return `${plan.charAt(0).toUpperCase() + plan.slice(1)} plan`;
}

export default function PayPage() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [loading, setLoading] = useState(true);

  const [plan, setPlan] = useState("starter");
  const [topup, setTopup] = useState("");
  const [uid, setUid] = useState("");
  const [idType, setIdType] = useState<"tg" | "email">("tg");
  const [callbackUrl, setCallbackUrl] = useState("");
  const [tenantType, setTenantType] = useState<"personal" | "team" | "">("");
  const [vmProvider, setVmProvider] = useState<"azure" | "hetzner" | "">("");
  const [hostType, setHostType] = useState<"vps" | "">("");
  const [deploymentType, setDeploymentType] = useState("");
  const [amountUsd, setAmountUsd] = useState("");
  const [intentExp, setIntentExp] = useState("");
  const [intentSig, setIntentSig] = useState("");
  const [initData, setInitData] = useState("");

  const [selectedChain, setSelectedChain] = useState<ChainId>("base");
  const [selectedToken, setSelectedToken] = useState<TokenId>("usdc");
  const [gramLocked, setGramLocked] = useState(false);

  const [showTestnets, setShowTestnets] = useState(false);

  const [status, setStatus] = useState<{ type: StatusType; message: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [verified, setVerified] = useState(false);
  const [verifiedAmount, setVerifiedAmount] = useState<number | null>(null);
  const [gramQuote, setGramQuote] = useState<GramQuote | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteRefreshKey, setQuoteRefreshKey] = useState(0);
  const [locating, setLocating] = useState(false);
  const [quoteExpired, setQuoteExpired] = useState(false);
  const [manualPayOpen, setManualPayOpen] = useState(false);
  const [paymentInitiated, setPaymentInitiated] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const lastTxHashRef = useRef<string | null>(null);
  const confirmingRef = useRef(false);
  const locateStateRef = useRef({
    selectedToken,
    gramQuote,
    verified,
    submitting,
    locating,
    paymentInitiated,
    confirming,
  });
  locateStateRef.current = {
    selectedToken,
    gramQuote,
    verified,
    submitting,
    locating,
    paymentInitiated,
    confirming,
  };

  const gramMode = selectedToken === "gram" || gramLocked;
  const inTelegramMiniApp = isTelegramMiniApp();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const webApp = bootTelegramMiniApp();
    const tg = webApp ?? window.Telegram?.WebApp;

    setShowTestnets(params.get("test") === "true");

    let pUid = params.get("uid") || "";
    let pPlan = params.get("plan") || "starter";
    const pTopup = params.get("topup") || "";
    let pIdType = (params.get("idtype") || "tg") as "tg" | "email";
    const pCallback = params.get("callback") || "";
    const pTenantType = params.get("tenantType") || params.get("tenant") || "";
    const pVmProvider = params.get("vmp") || params.get("vmProvider") || "";
    const pHostType = params.get("hostType") || "";
    const pDeploymentType = params.get("deploymentType") || "";
    const pAmountUsd = params.get("amountUsd") || "";
    const pExp = params.get("exp") || "";
    const pSig = params.get("sig") || "";

    if (tg) {
      setInitData(tg.initData || "");
      if (tg.initDataUnsafe?.user) {
        const user = tg.initDataUnsafe.user;
        if (!pUid) pUid = String(user.id);
        pIdType = "tg";
      }
      const startParam = tg.initDataUnsafe?.start_param;
      if (startParam && !params.get("uid")) {
        const parts = startParam.split("_");
        if (parts.length >= 2) {
          pPlan = parts[0];
          pUid = parts.slice(1).join("_");
        }
      }
    }

    setPlan(pPlan);
    setTopup(pTopup);
    setUid(pUid);
    setIdType(pIdType);
    setCallbackUrl(pCallback);
    setTenantType(pTenantType === "team" || pTenantType === "personal" ? pTenantType : "");
    setVmProvider(pVmProvider === "azure" || pVmProvider === "hetzner" ? pVmProvider : "");
    setHostType(pHostType === "vps" ? "vps" : "");
    setDeploymentType(pDeploymentType);
    setAmountUsd(pAmountUsd);
    setIntentExp(pExp);
    setIntentSig(pSig);

    const requestedGram =
      (params.get("token") || "").trim().toLowerCase() === "gram" &&
      ["ton", "ton_testnet"].includes((params.get("chain") || "").trim().toLowerCase());
    if (requestedGram) setGramLocked(true);

    fetchConfig()
      .then((cfg) => {
        setConfig(cfg);
        const selection = resolvePayQuerySelection({
          chainParam: params.get("chain"),
          tokenParam: params.get("token"),
          showTestnets: params.get("test") === "true",
          enabledChains: cfg.chains,
        });
        setSelectedChain(selection.chain);
        setSelectedToken(selection.token);
        setShowTestnets(selection.showTestnets);
        if (selection.token === "gram") setGramLocked(true);
      })
      .catch(() => setStatus({ type: "error", message: "Failed to load payment configuration" }))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    document.title = gramMode ? "Pay with Telegram Money" : "Pay — AgentLabs";
  }, [gramMode]);

  useEffect(() => {
    const back = window.Telegram?.WebApp?.BackButton;
    if (!inTelegramMiniApp || !back) return;
    const onBack = () => window.Telegram?.WebApp?.close();
    back.show();
    back.onClick(onBack);
    return () => {
      back.offClick(onBack);
      back.hide();
    };
  }, [inTelegramMiniApp]);

  const price = amountUsd ? Number(amountUsd) : config?.prices[plan];
  const visibleChains = showTestnets ? CHAINS : CHAINS.filter((c) => !c.testnet);
  const walletAddress = config?.wallets[selectedChain] ?? "";
  const tokenAddress = config?.tokens[selectedChain]?.[selectedToken] ?? "";
  const visibleTokens = useMemo(() => tokensForChain(selectedChain), [selectedChain]);
  const checkoutAuth = {
    tenantType: tenantType || undefined,
    vmProvider: vmProvider || undefined,
    hostType: hostType || undefined,
    deploymentType: deploymentType || undefined,
    initData: initData || undefined,
    exp: intentExp || undefined,
    sig: intentSig || undefined,
  };

  useEffect(() => {
    if (!visibleTokens.some((t) => t.id === selectedToken)) {
      setSelectedToken(visibleTokens[0]?.id ?? "usdc");
    }
  }, [selectedChain, selectedToken, visibleTokens]);

  const refreshGramQuote = useCallback(() => {
    setGramQuote(null);
    setQuoteExpired(false);
    setStatus(null);
    setQuoteRefreshKey((key) => key + 1);
  }, []);

  useEffect(() => {
    if (selectedToken !== "gram" || !uid || !config) {
      setGramQuote(null);
      setQuoteLoading(false);
      return;
    }
    let cancelled = false;
    setQuoteLoading(true);
    fetchGramQuote({
      chainId: selectedChain,
      token: "gram",
      idType,
      uid,
      plan: topup ? undefined : plan,
      topup: topup || undefined,
      amountUsd: amountUsd || undefined,
      callbackUrl: callbackUrl || undefined,
      ...checkoutAuth,
    })
      .then((quote) => {
        if (!cancelled) {
          setGramQuote(quote);
          setQuoteExpired(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setGramQuote(null);
          setStatus({
            type: "error",
            message: mapPayerError(err instanceof Error ? err.message : "Failed to lock Gram quote"),
          });
        }
      })
      .finally(() => {
        if (!cancelled) setQuoteLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedToken, selectedChain, uid, config, idType, plan, topup, amountUsd, callbackUrl, tenantType, vmProvider, hostType, deploymentType, initData, intentExp, intentSig, quoteRefreshKey]);

  useEffect(() => {
    if (!gramQuote?.expiresAt) {
      setQuoteExpired(false);
      return;
    }
    const tick = () => {
      setQuoteExpired(Date.parse(gramQuote.expiresAt) <= Date.now());
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [gramQuote?.expiresAt]);

  useEffect(() => {
    setManualPayOpen(false);
    setPaymentInitiated(false);
  }, [selectedChain, selectedToken]);

  const paymentBody = useCallback(
    (hash: string) => ({
      txHash: hash.trim(),
      chainId: selectedChain,
      token: selectedToken,
      idType,
      uid,
      plan: topup ? undefined : plan,
      topup: topup || undefined,
      tenantType: tenantType || undefined,
      vmProvider: vmProvider || undefined,
      hostType: hostType || undefined,
      deploymentType: deploymentType || undefined,
      amountUsd: amountUsd || undefined,
      callbackUrl: callbackUrl || undefined,
      initData: initData || undefined,
      exp: intentExp || undefined,
      sig: intentSig || undefined,
      quoteId: selectedToken === "gram" ? gramQuote?.quoteId : undefined,
    }),
    [selectedChain, selectedToken, idType, uid, plan, topup, tenantType, vmProvider, hostType, deploymentType, amountUsd, callbackUrl, initData, intentExp, intentSig, gramQuote],
  );

  const locateBody = useCallback(() => {
    if (!gramQuote) return null;
    return {
      quoteId: gramQuote.quoteId,
      chainId: selectedChain,
      idType,
      uid,
      plan: topup ? undefined : plan,
      topup: topup || undefined,
      amountUsd: amountUsd || undefined,
      callbackUrl: callbackUrl || undefined,
      ...checkoutAuth,
    };
  }, [gramQuote, selectedChain, idType, uid, plan, topup, amountUsd, callbackUrl, tenantType, vmProvider, hostType, deploymentType, initData, intentExp, intentSig]);

  const markVerified = useCallback(
    (amount: number) => {
      setVerifiedAmount(amount);
      setVerified(true);
      setConfirming(false);
      confirmingRef.current = false;
      setStatus(null);
    },
    [],
  );

  const startConfirming = useCallback((hash?: string) => {
    if (hash) lastTxHashRef.current = hash;
    confirmingRef.current = true;
    setConfirming(true);
    setStatus(null);
  }, []);

  const checkGramOnce = useCallback(async (): Promise<"verified" | "pending" | "failed"> => {
    let hash = lastTxHashRef.current;
    if (!hash) {
      const body = locateBody();
      if (!body) return "pending";
      try {
        const found = await locateGramTransfer(body);
        hash = found.txHash;
        lastTxHashRef.current = hash;
      } catch (err) {
        if (err instanceof PaymentApiError && err.pending) return "pending";
        throw err;
      }
    }

    const result = await submitPayment(paymentBody(hash));
    if (result.payment?.status === "verified") {
      markVerified(result.payment.amount_usd);
      return "verified";
    }
    if (isPendingPaymentResult(result) || result.payment?.status === "pending") {
      return "pending";
    }
    if (result.payment?.status === "failed") {
      setConfirming(false);
      confirmingRef.current = false;
      setStatus({
        type: "error",
        message: mapPayerError(result.error || "Verification failed"),
      });
      return "failed";
    }
    return "pending";
  }, [locateBody, paymentBody, markVerified]);

  useEffect(() => {
    if (!confirming || verified) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();

    const tick = async () => {
      if (cancelled || !confirmingRef.current) return;
      try {
        const outcome = await checkGramOnce();
        if (cancelled) return;
        if (outcome !== "pending") return;
      } catch (err) {
        if (cancelled) return;
        if (err instanceof PaymentApiError && (err.pending || err.status === 202)) {
          // keep polling
        } else if (Date.now() - started < POLL_TIMEOUT_MS) {
          // stay calm while confirming unless the quote is gone
          const message = err instanceof Error ? err.message : "";
          if (message.includes("already processed") || message.includes("link expired")) {
            setConfirming(false);
            confirmingRef.current = false;
            setStatus({ type: "error", message });
            return;
          }
        } else {
          setConfirming(false);
          confirmingRef.current = false;
          setStatus({
            type: "error",
            message: "We could not confirm this payment yet. Return to the bot and tap Pay again.",
          });
          return;
        }
      }
      if (Date.now() - started >= POLL_TIMEOUT_MS) {
        setConfirming(false);
        confirmingRef.current = false;
        setStatus({
          type: "error",
          message: "We could not confirm this payment yet. Return to the bot and tap Pay again.",
        });
        return;
      }
      timer = setTimeout(() => {
        void tick();
      }, POLL_INTERVAL_MS);
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [confirming, verified, checkGramOnce]);

  const handleTxSent = useCallback(
    async (hash: string) => {
      if (selectedToken === "gram") {
        lastTxHashRef.current = hash;
        startConfirming(hash);
        return;
      }
      setStatus({ type: "pending", message: "Transaction sent. Verifying on-chain..." });
      await doSubmit(hash);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedToken, startConfirming, selectedChain, idType, uid, plan, topup, callbackUrl, initData, tenantType, vmProvider, hostType, deploymentType, amountUsd, intentExp, intentSig, gramQuote],
  );

  const locateAndSubmitGram = useCallback(async () => {
    const quote = gramQuote;
    if (!quote) return;
    setLocating(true);
    setPaymentInitiated(true);
    startConfirming();
    try {
      const found = await locateGramTransfer({
        quoteId: quote.quoteId,
        chainId: selectedChain,
        idType,
        uid,
        plan: topup ? undefined : plan,
        topup: topup || undefined,
        amountUsd: amountUsd || undefined,
        callbackUrl: callbackUrl || undefined,
        ...checkoutAuth,
      });
      lastTxHashRef.current = found.txHash;
    } catch (err) {
      if (!(err instanceof PaymentApiError && err.pending)) {
        const message = err instanceof Error ? err.message : "";
        if (message.includes("already processed") || message.includes("link expired")) {
          setConfirming(false);
          confirmingRef.current = false;
          setStatus({ type: "error", message: mapPayerError(message) });
        }
      }
    } finally {
      setLocating(false);
    }
  }, [gramQuote, selectedChain, idType, uid, plan, topup, amountUsd, callbackUrl, tenantType, vmProvider, hostType, deploymentType, initData, intentExp, intentSig, startConfirming]);

  useEffect(() => {
    const webApp = window.Telegram?.WebApp;
    if (!webApp?.onEvent) return;

    const handler = () => {
      const state = locateStateRef.current;
      if (!state.paymentInitiated) return;
      if (
        state.selectedToken !== "gram" ||
        !state.gramQuote ||
        state.verified ||
        state.submitting ||
        state.locating
      ) {
        return;
      }
      void locateAndSubmitGram();
    };

    webApp.onEvent("activated", handler);
    return () => {
      webApp.offEvent?.("activated", handler);
    };
  }, [locateAndSubmitGram]);

  async function doSubmit(hash: string) {
    if (!hash.trim()) {
      setStatus({ type: "error", message: "No transaction hash provided" });
      return;
    }
    setSubmitting(true);
    setStatus({ type: "pending", message: "Verifying transaction on-chain..." });

    try {
      const result = await submitPayment(paymentBody(hash));

      if (result.payment?.status === "verified") {
        const p = result.payment;
        const planName = p.plan_id
          ? p.plan_id.charAt(0).toUpperCase() + p.plan_id.slice(1)
          : "";
        setStatus({
          type: "success",
          message: `Payment verified! ${planName ? `${planName} plan — ` : ""}$${p.amount_usd.toFixed(2)} ${p.token.toUpperCase()}`,
        });
        setVerified(true);
      } else {
        setStatus({
          type: "error",
          message: mapPayerError(result.error || "Verification failed. Check the hash and try again."),
        });
      }
    } catch (err) {
      setStatus({
        type: "error",
        message: mapPayerError(err instanceof Error ? err.message : "Verification failed"),
      });
    } finally {
      setSubmitting(false);
    }
  }

  const gramPayDisabled =
    verified || submitting || confirming || (selectedToken === "gram" && (!gramQuote || quoteExpired || quoteLoading));

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-muted border-t-accent" />
      </div>
    );
  }

  if (!uid) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="rounded-xl border border-border bg-surface p-6 text-center max-w-sm">
          <h1 className="text-lg font-semibold mb-2">Pay with Telegram Money</h1>
          <p className="text-sm text-muted">
            Open this payment link from your Telegram bot to finish checking out.
          </p>
        </div>
      </div>
    );
  }

  if (config === null) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="rounded-xl border border-border bg-surface p-6 text-center max-w-sm">
          <h1 className="text-lg font-semibold mb-2">Failed to load payment configuration</h1>
          <p className="text-sm text-muted">
            Check your connection and reopen the payment link.
          </p>
        </div>
      </div>
    );
  }

  if (price === undefined) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="rounded-xl border border-border bg-surface p-6 text-center max-w-sm">
          <h1 className="text-lg font-semibold mb-2">Price unavailable</h1>
          <p className="text-sm text-muted">
            The price for this plan could not be loaded. Reopen the payment link from the bot.
          </p>
        </div>
      </div>
    );
  }

  if (verified && gramMode) {
    const paid = verifiedAmount ?? price;
    return (
      <main className="min-h-screen p-4 pb-20">
        <div className="mx-auto flex min-h-[70vh] max-w-lg flex-col items-center justify-center text-center">
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-success/15 text-2xl text-success">
            ✓
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">Paid ${paid.toFixed(2)}</h1>
          <p className="mt-2 text-sm text-muted">{planLabel(plan, topup)}</p>
          {inTelegramMiniApp ? (
            <button
              type="button"
              onClick={() => window.Telegram?.WebApp?.close()}
              className="mt-8 w-full max-w-xs rounded-lg bg-[#0098ea] px-4 py-3 text-sm font-semibold text-white hover:bg-[#0088d0]"
            >
              Return to Telegram
            </button>
          ) : (
            <p className="mt-6 max-w-sm text-sm text-muted">
              You can return to Telegram — your confirmation message is on its way.
            </p>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen p-4 pb-20">
      <div className="mx-auto max-w-lg">
        <div className="mb-6">
          <h1 className="text-xl font-semibold tracking-tight">
            {gramMode ? "Pay with Telegram Money" : "Pay with Crypto"}
          </h1>
          <p className="mt-1 text-sm text-muted">{planLabel(plan, topup)}</p>
        </div>

        <AmountDisplay
          amount={price}
          token={selectedToken}
          chain={selectedChain}
          gramAmount={gramQuote?.gramAmount}
          quoteExpiresAt={gramQuote?.expiresAt}
          quoteLoading={quoteLoading}
        />

        {!gramMode && (
          <>
            <section className="mt-6">
              <StepHeader step={1} title="Select network" />
              <ChainSelector
                chains={visibleChains}
                selected={selectedChain}
                onSelect={setSelectedChain}
                disabled={verified}
              />
            </section>

            <section className="mt-4">
              <StepHeader step={2} title="Select token" />
              <TokenSelector
                tokens={visibleTokens}
                selected={selectedToken}
                onSelect={setSelectedToken}
                disabled={verified}
                disabledTokens={tokenAddress === "0x" ? [selectedToken] : []}
              />
            </section>
          </>
        )}

        <section className="mt-4">
          {!gramMode && <StepHeader step={3} title="Send payment" />}
          <div className={gramMode ? "" : "rounded-xl border border-border bg-surface p-4"}>
            {gramMode && confirming ? (
              <div className="rounded-xl border border-border bg-surface p-6 text-center">
                <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-muted border-t-accent" />
                <p className="mt-4 text-sm font-medium">Confirming your payment…</p>
                <p className="mt-1 text-xs text-muted">This usually takes a few seconds.</p>
              </div>
            ) : gramMode && quoteExpired ? (
              <div className="rounded-xl border border-border bg-surface p-6 text-center">
                <p className="text-sm font-medium">Price expired</p>
                <button
                  type="button"
                  onClick={refreshGramQuote}
                  className="mt-4 w-full rounded-lg bg-[#0098ea] px-4 py-3 text-sm font-semibold text-white hover:bg-[#0088d0]"
                >
                  Refresh price
                </button>
              </div>
            ) : gramMode && !gramQuote && !quoteLoading ? null : (
              <>
                <WalletConnect
                  chain={selectedChain}
                  token={selectedToken}
                  tokenAddress={tokenAddress}
                  walletAddress={selectedToken === "gram" ? (gramQuote?.wallet || walletAddress) : walletAddress}
                  amount={price}
                  onTxSent={handleTxSent}
                  disabled={gramPayDisabled}
                  onStatus={(type, msg) => {
                    if (isWalletCancellation(msg)) return;
                    setStatus({ type, message: mapPayerError(msg) });
                  }}
                  gramNanograms={gramQuote?.nanograms}
                  gramComment={gramQuote?.comment}
                  gramAmount={gramQuote?.gramAmount}
                  gramQuoteLoading={quoteLoading}
                  onPaymentInitiated={() => setPaymentInitiated(true)}
                />
                {selectedToken === "gram" && gramQuote && !quoteExpired && (
                  <>
                    <button
                      type="button"
                      aria-expanded={manualPayOpen}
                      onClick={() => setManualPayOpen((open) => !open)}
                      className="mt-3 w-full text-center text-xs text-muted underline hover:text-foreground"
                    >
                      Pay another way
                    </button>
                    {manualPayOpen && (
                      <GramFallback
                        walletAddress={gramQuote.wallet}
                        nanograms={gramQuote.nanograms}
                        comment={gramQuote.comment}
                        gramAmount={gramQuote.gramAmount}
                        disabled={verified || submitting || confirming}
                        locating={locating || confirming}
                        onInitiate={() => setPaymentInitiated(true)}
                        onPaid={() => {
                          void locateAndSubmitGram();
                        }}
                      />
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </section>

        {status && !confirming && (
          <div className="mt-4">
            <StatusMessage type={status.type} message={status.message} />
          </div>
        )}
      </div>
    </main>
  );
}

function StepHeader({ step, title }: { step: number; title: string }) {
  return (
    <div className="mb-3 flex items-center gap-2.5">
      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent text-xs font-bold text-white">
        {step}
      </span>
      <span className="text-sm font-medium">{title}</span>
    </div>
  );
}
