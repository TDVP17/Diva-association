"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { translate, type Lang, type TranslationKey } from "@/lib/i18n/translations";
import { parseJsonOrThrow, friendlyErrorMessage } from "@/lib/api-error";
import { formatXAF } from "@/lib/format-currency";
import {
  detectMobileMoneyProvider,
  getOperatorInfo,
} from "@/lib/mobile-money-provider";
import { OperatorBadge } from "@/components/operator-badge";
import { playSuccessChimeSound } from "@/lib/sound-effects";
import {
  getFapshiEdgeUrl,
  getSupabaseAccessToken,
  getSupabaseBrowserClient,
} from "@/lib/supabase/client";
import {
  NetworkFallbackProofStep,
  type FallbackPayableSlot,
} from "@/components/network-fallback-proof-step";
import type { FallbackPaymentConfigData } from "@/lib/fallback-ussd";
import type { MobileMoneyProvider } from "@/generated/prisma/enums";

interface Quote {
  amount?: number;
  fee?: number;
  fineAmount?: number;
  baseTotal: number;
  feeRatePercent?: number;
  providerFeeAmount?: number;
  totalCharged?: number;
}

interface SavedMethod {
  id: string;
  provider: MobileMoneyProvider;
  label: string | null;
  phone: string;
  isDefault: boolean;
}

function providerLabelKey(provider: MobileMoneyProvider): TranslationKey {
  return provider === "ORANGE" ? "orangeMoneyLabel" : "mtnMobileMoneyLabel";
}

type Step = "form" | "waiting" | "success" | "failed";

/** Action of the `fapshi-pay` Supabase Edge Function used to initiate the USSD push. */
export type FapshiPayAction = "initiate" | "relative" | "fine";

/**
 * Full USSD-push payment flow, shown before anything is charged: quote
 * breakdown, the Mobile Money/Orange Money number the prompt goes to, and
 * the payment's purpose — then, once confirmed, a live "waiting for you to
 * approve on your phone" screen that polls for the result. Reused by every
 * payment surface (self, relative, fines) via `payAction` (an action of the
 * `fapshi-pay` Supabase Edge Function) + whichever of membershipSlotId/fineId applies.
 */
export function PaymentConfirmDialog({
  lang,
  membershipSlotId,
  fineId,
  dueDate,
  payAction = "initiate",
  description,
  beneficiaryName,
  fallbackAvailableSlots,
  defaultPhone,
  onSettled,
  onProofSubmitted,
  onClose,
  onDiscardDraft,
  initialFineRemaining,
}: {
  lang: Lang;
  /** Exactly one of membershipSlotId/fineId must be set. */
  membershipSlotId?: string;
  fineId?: string;
  dueDate?: string | null;
  /** `fapshi-pay` Edge Function action (defaults to "initiate"; forced to "fine" when fineId is set). */
  payAction?: FapshiPayAction;
  /** Shown as the payment's purpose, e.g. "Cotisation : Dimanche — 15 sept. 2026". */
  description: string;
  /** Optional display name of the slot being paid (used in fallback summary when single-slot). */
  beneficiaryName?: string;
  /** Optional list of all unpaid slots belonging to this member in the cotisation, so fallback USSD dynamically calculates total across names. */
  fallbackAvailableSlots?: FallbackPayableSlot[];
  defaultPhone?: string | null;
  /** Called once the payment is confirmed SUCCESSFUL and settled server-side. */
  onSettled: () => void;
  /** Called once the member sends fallback payment proof screenshot(s) to the admin. */
  onProofSubmitted?: () => void;
  onClose: () => void;
  /** Optional callback to discard a draft contribution. */
  onDiscardDraft?: () => void;
  /** Optional remaining amount for fines to allow partial payment */
  initialFineRemaining?: number;
}) {
  const router = useRouter();
  const t = (key: TranslationKey, vars?: Record<string, string>) => translate(lang, key, vars);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [fineRepayMode, setFineRepayMode] = useState<"FULL" | "PARTIAL">("FULL");
  const [finePartialInput, setFinePartialInput] = useState<string>("");
  const [phone, setPhone] = useState(defaultPhone ?? "");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("form");
  const [submitting, setSubmitting] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [transId, setTransId] = useState<string | null>(null);
  const [failedReason, setFailedReason] = useState<string | null>(null);
  const [failCount, setFailCount] = useState(0);
  const [showWaitingHint, setShowWaitingHint] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const channelCleanupRef = useRef<(() => void) | null>(null);
  const settledOrDoneRef = useRef(false);
  const checkingRef = useRef(false);
  const hintRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // null while loading; [] once loaded (empty, or the fetch 401'd — the
  // public/anonymous pay-slot flow has no session, so this silently
  // degrades to the plain phone input below, same as it worked before this
  // feature existed).
  const [savedMethods, setSavedMethods] = useState<SavedMethod[] | null>(null);
  const [canManageSavedMethods, setCanManageSavedMethods] = useState(false);
  const [selectedMethodId, setSelectedMethodId] = useState<string>("new");
  const [saveNewNumber, setSaveNewNumber] = useState(false);
  const [fallbackConfig, setFallbackConfig] = useState<FallbackPaymentConfigData | null>(null);
  const [showFallbackProof, setShowFallbackProof] = useState(false);
  // The phone actually sent to the payment endpoint — distinct from the
  // `phone` input state, which stays empty when a saved method (not the
  // free-text field) is what's being used.
  const [usedPhone, setUsedPhone] = useState("");
  const [walletBalance, setWalletBalance] = useState<number | null>(null);
  const [paymentMode, setPaymentMode] = useState<"WALLET" | "OPERATOR">("WALLET");
  const [payingWithWallet, setPayingWithWallet] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/wallet")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { user?: { walletBalance?: number } } | null) => {
        if (!cancelled && data?.user && typeof data.user.walletBalance === "number") {
          setWalletBalance(data.user.walletBalance);
          if (data.user.walletBalance <= 0) {
            setPaymentMode("OPERATOR");
          }
        }
      })
      .catch(() => {});

    fetch("/api/profile/payment-methods")
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { methods: SavedMethod[] } | null) => {
        if (cancelled) return;
        if (!body) {
          setSavedMethods([]);
          return;
        }
        setCanManageSavedMethods(true);
        setSavedMethods(body.methods);
        const defaultMethod = body.methods.find((m) => m.isDefault);
        if (defaultMethod) setSelectedMethodId(defaultMethod.id);
      })
      .catch(() => {
        if (!cancelled) setSavedMethods([]);
      });

    fetch("/api/payments/fallback-config")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) setFallbackConfig(data);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  const usingNewNumber = selectedMethodId === "new" || (savedMethods?.length ?? 0) === 0;
  const selectedSavedMethod = !usingNewNumber ? savedMethods?.find((m) => m.id === selectedMethodId) : null;
  const effectivePhone = usingNewNumber ? phone : (selectedSavedMethod?.phone ?? "");

  const operatorInfo = selectedSavedMethod
    ? {
        provider: selectedSavedMethod.provider,
        status: "detected" as const,
        name: selectedSavedMethod.provider === "ORANGE" ? "Orange Money" : "MTN Mobile Money",
        shortName: selectedSavedMethod.provider === "ORANGE" ? "Orange" : "MTN",
      }
    : getOperatorInfo(phone, lang);

  const detectedProvider = operatorInfo.provider;
  const isOrangeSuspended =
    detectedProvider === "ORANGE" &&
    Boolean(fallbackConfig?.isOrangeSuspended || fallbackConfig?.orangeCashInEnabled === false);
  const isMtnSuspended =
    detectedProvider === "MTN" &&
    Boolean(fallbackConfig?.isMtnSuspended || fallbackConfig?.mtnCashInEnabled === false);
  const isCurrentOperatorSuspended = isOrangeSuspended || isMtnSuspended;
  const suspendedReason = isOrangeSuspended
    ? (fallbackConfig?.orangeCashInDisabledReason?.trim() ||
        fallbackConfig?.orangeSuspendedReason?.trim() ||
        (lang === "fr"
          ? "Les dépôts et paiements Orange Money sont indisponibles pour le moment. Veuillez utiliser un numéro MTN."
          : "Orange Money deposits/payments are currently unavailable. Please use an MTN number."))
    : isMtnSuspended
    ? (fallbackConfig?.mtnCashInDisabledReason?.trim() ||
        fallbackConfig?.mtnSuspendedReason?.trim() ||
        (lang === "fr"
          ? "Les dépôts et paiements MTN Mobile Money sont indisponibles pour le moment. Veuillez utiliser un numéro Orange."
          : "MTN Mobile Money deposits/payments are currently unavailable. Please use an Orange number."))
    : null;
  const isOperatorInvalid = usingNewNumber && operatorInfo.status === "unknown";

  const feeRatePercent = quote?.feeRatePercent ?? 3.1;
  const providerFeeAmount = quote
    ? (quote.providerFeeAmount ?? Math.round(quote.baseTotal * (feeRatePercent / 100)))
    : 0;
  const totalCharged = quote ? (quote.totalCharged ?? quote.baseTotal + providerFeeAmount) : 0;

  const operatorFeeLabel = operatorInfo.provider === "ORANGE"
    ? (lang === "fr" ? "Frais Orange" : "Orange fees")
    : operatorInfo.provider === "MTN"
    ? (lang === "fr" ? "Frais MTN" : "MTN fees")
    : (lang === "fr" ? "Frais opérateur" : "Operator fees");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const token = await getSupabaseAccessToken();
        if (!token) {
          throw new Error(
            lang === "fr"
              ? "Veuillez vous connecter ou vous inscrire pour valider cette cotisation."
              : "Please sign in or sign up to complete this contribution.",
          );
        }
        let res: Response;
        if (fineId) {
          res = await fetch(getFapshiEdgeUrl("fine-quote"), {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ fineId }),
          });
        } else {
          res = await fetch(getFapshiEdgeUrl("quote"), {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              membershipSlotId,
              ...(dueDate ? { dueDate } : {}),
            }),
          });
        }
        const body = await parseJsonOrThrow<Quote>(res, t("couldNotCalculateTotal"));
        if (!cancelled) setQuote(body);
      } catch (err) {
        if (!cancelled) setQuoteError(friendlyErrorMessage(err, t("couldNotCalculateTotal")));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [membershipSlotId, fineId, dueDate]);

  function stopWatching() {
    if (channelCleanupRef.current) {
      channelCleanupRef.current();
      channelCleanupRef.current = null;
    }
    if (hintRef.current) {
      clearTimeout(hintRef.current);
      hintRef.current = null;
    }
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }

  useEffect(() => {
    return () => {
      stopWatching();
    };
  }, []);

  function resolveTerminalStatus(status: string, reason?: string | null): boolean {
    if (settledOrDoneRef.current) return true;
    if (
      status === "SUCCESSFUL" ||
      status === "COMPLETED" ||
      status === "DUPLICATE_PAID" ||
      status === "PAID"
    ) {
      settledOrDoneRef.current = true;
      stopWatching();
      playSuccessChimeSound();
      setStep("success");
      // Rafraîchir immédiatement les noms en arrière-plan SANS fermer le modal de confirmation !
      try {
        router.refresh();
      } catch {}
      return true;
    }
    if (status === "FAILED" || status === "EXPIRED") {
      settledOrDoneRef.current = true;
      stopWatching();
      setFailedReason(reason ?? null);
      setFailCount((c) => c + 1);
      setStep("failed");
      return true;
    }
    return false;
  }

  async function checkStatusOnce(id: string): Promise<boolean> {
    if (settledOrDoneRef.current || checkingRef.current) return false;
    checkingRef.current = true;
    setCheckingStatus(true);
    try {
      const res = await fetch(`${getFapshiEdgeUrl("status")}?transId=${encodeURIComponent(id)}`);
      if (!res.ok) return false;
      const body = (await res.json()) as { status: string; failureReason?: string | null };
      return resolveTerminalStatus(body.status, body.failureReason ?? null);
    } catch {
      return false;
    } finally {
      checkingRef.current = false;
      setCheckingStatus(false);
    }
  }

  function watchPaymentStatus(id: string) {
    stopWatching();
    settledOrDoneRef.current = false;
    hintRef.current = setTimeout(() => setShowWaitingHint(true), 35_000);

    // Polling actif rapide toutes les 2.5 secondes : dès que le membre valide son USSD, c'est détecté immédiatement
    pollRef.current = setInterval(() => {
      if (!settledOrDoneRef.current) {
        void checkStatusOnce(id);
      }
    }, 2500);

    // Timeout de sécurité après 120 secondes avec 2 vérifications agressives
    timeoutRef.current = setTimeout(async () => {
      const resolved = await checkStatusOnce(id);
      if (!resolved && !settledOrDoneRef.current) {
        // Seconde vérification de sécurité
        setTimeout(async () => {
          const resolvedSecond = await checkStatusOnce(id);
          if (!resolvedSecond && !settledOrDoneRef.current) {
            settledOrDoneRef.current = true;
            stopWatching();
            setFailedReason(t("ussdTimeoutReason"));
            setFailCount((c) => c + 1);
            setStep("failed");
          }
        }, 3000);
      }
    }, 120_000);

    const handleVisibility = () => {
      if (document.visibilityState === "visible" && !settledOrDoneRef.current) {
        void checkStatusOnce(id);
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    const supabase = getSupabaseBrowserClient();
    const targetTable = fineId ? "fines" : "contributions";
    const channel = supabase
      ? supabase
          .channel(`payment-status:${id}`)
          .on(
            "postgres_changes",
            {
              event: "UPDATE",
              schema: "public",
              table: targetTable,
              filter: `fapshiTxRef=eq.${id}`,
            },
            (payload) => {
              const row = payload.new as { status?: string; failureReason?: string | null };
              if (row.status === "PAID" || row.status === "DEDUCTED") {
                resolveTerminalStatus("PAID");
              } else if (row.status === "FAILED") {
                resolveTerminalStatus("FAILED", row.failureReason ?? null);
              }
            },
          )
          .on(
            "postgres_changes",
            {
              event: "UPDATE",
              schema: "public",
              table: "payment_attempts",
              filter: `transId=eq.${id}`,
            },
            async (payload) => {
              const row = payload.new as { status?: string };
              if (
                row.status === "SUCCESSFUL" ||
                row.status === "COMPLETED" ||
                row.status === "DUPLICATE_PAID"
              ) {
                resolveTerminalStatus("SUCCESSFUL");
              } else if (row.status === "FAILED" || row.status === "EXPIRED") {
                const resolved = await checkStatusOnce(id);
                if (!resolved) {
                  resolveTerminalStatus(row.status, null);
                }
              }
            },
          )
          .subscribe()
      : null;

    channelCleanupRef.current = () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      if (supabase && channel) {
        void supabase.removeChannel(channel);
      }
    };
  }

  async function handlePayWithWallet() {
    if (!quote || payingWithWallet || submitting) return;
    setPayError(null);
    setPayingWithWallet(true);
    try {
      const parsedPartialFine =
        fineId && fineRepayMode === "PARTIAL" ? parseInt(finePartialInput, 10) : undefined;
      const res = await fetch("/api/wallet/pay-contribution", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          fineId
            ? { fineId, ...(parsedPartialFine && parsedPartialFine > 0 ? { partialAmount: parsedPartialFine } : {}) }
            : { membershipSlotId, ...(dueDate ? { dueDate } : {}) },
        ),
      });
      const data = await res.json();
      if (!res.ok) {
        setPayError(data.error || "Impossible de payer avec le portefeuille.");
        return;
      }
      setUsedPhone("Portefeuille DIVA Asso (0% frais)");
      if (data.reference) setTransId(data.reference);
      if (typeof data.newBalance === "number") setWalletBalance(data.newBalance);
      resolveTerminalStatus("SUCCESSFUL");
    } catch {
      setPayError(
        lang === "fr"
          ? "Erreur réseau lors du paiement par portefeuille."
          : "Network error during wallet payment.",
      );
    } finally {
      setPayingWithWallet(false);
    }
  }

  async function handleConfirm() {
    let normalized: string;
    if (!usingNewNumber) {
      // A saved method's phone was already validated/normalized when it was
      // saved — no need to re-run the regex against it.
      const method = savedMethods?.find((m) => m.id === selectedMethodId);
      if (!method) {
        setPhoneError(t("invalidMobileMoneyPhone"));
        return;
      }
      normalized = method.phone;
    } else {
      const digits = phone.replace(/\D/g, "");
      normalized = digits.startsWith("237") ? digits.slice(3) : digits;
      if (!/^[6-9]\d{8}$/.test(normalized)) {
        setPhoneError(t("invalidMobileMoneyPhone"));
        return;
      }
      if (operatorInfo.status === "unknown") {
        setPhoneError(
          lang === "fr"
            ? "Opérateur inconnu. Veuillez entrer un numéro Orange ou MTN valide."
            : "Unknown operator. Please enter a valid Orange or MTN number."
        );
        return;
      }
    }
    if (isCurrentOperatorSuspended) {
      setPhoneError(suspendedReason);
      return;
    }
    setPhoneError(null);
    setSubmitting(true);
    setPayError(null);
    try {
      const token = await getSupabaseAccessToken();
      if (!token) {
        throw new Error(
          lang === "fr"
            ? "Votre session a expiré. Veuillez vous reconnecter."
            : "Your session expired. Please sign in again.",
        );
      }
      const edgeTarget = getFapshiEdgeUrl(fineId ? "fine" : payAction);

      const res = await fetch(edgeTarget, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ...(membershipSlotId ? { membershipSlotId } : {}),
          ...(fineId ? { fineId } : {}),
          ...(dueDate ? { dueDate } : {}),
          phone: normalized,
        }),
      });
      const body = await parseJsonOrThrow<{ transId: string }>(res, t("paymentInitiationFailed"));
      setTransId(body.transId);
      setUsedPhone(normalized);
      setStep("waiting");
      watchPaymentStatus(body.transId);
      // Best-effort, fire-and-forget — saving the number for next time is a
      // convenience, never something that should block or fail the payment
      // that's already in flight.
      if (usingNewNumber && saveNewNumber && canManageSavedMethods) {
        fetch("/api/profile/payment-methods", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone: normalized }),
        }).catch(() => {});
      }
    } catch (err) {
      setFailCount((c) => c + 1);
      setPayError(friendlyErrorMessage(err, t("paymentInitiationFailed")));
    } finally {
      setSubmitting(false);
    }
  }

  function retry() {
    stopWatching();
    setStep("form");
    setPayError(null);
    setFailedReason(null);
    setShowWaitingHint(false);
    setShowFallbackProof(false);
    setTransId(null);
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 px-3 sm:px-4 pb-20 sm:pb-4"
      role="dialog"
      aria-modal="true"
      onClick={step === "form" ? onClose : undefined}
    >
      <div
        className="w-full max-w-md max-h-[85dvh] sm:max-h-[90vh] overflow-y-auto rounded-2xl bg-surface p-4 sm:p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {step === "form" && (
          <>
            <h2 className="font-headline-sm text-headline-sm text-on-surface mb-4">{t("confirmPaymentTitle")}</h2>

            {quoteError && <p className="font-label-sm text-label-sm text-error mb-4">{quoteError}</p>}
            {!quoteError && !quote && (
              <p className="font-label-sm text-label-sm text-on-surface-variant mb-4">
                {t("calculatingTotalEllipsis")}
              </p>
            )}

            {fineId && (
              <div className="mb-4 p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-col gap-2">
                <span className="text-xs font-bold text-slate-800">Option de règlement de l&apos;amende :</span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setFineRepayMode("FULL")}
                    className={`p-2 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                      fineRepayMode === "FULL"
                        ? "bg-emerald-700 text-white border-emerald-700"
                        : "bg-white text-slate-700 border-slate-300"
                    }`}
                  >
                    Totalité ({formatXAF(initialFineRemaining ?? (quote?.baseTotal ?? 0))})
                  </button>
                  <button
                    type="button"
                    onClick={() => setFineRepayMode("PARTIAL")}
                    className={`p-2 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                      fineRepayMode === "PARTIAL"
                        ? "bg-emerald-700 text-white border-emerald-700"
                        : "bg-white text-slate-700 border-slate-300"
                    }`}
                  >
                    Versement partiel
                  </button>
                </div>
                {fineRepayMode === "PARTIAL" && (
                  <div className="pt-2 border-t border-slate-200">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Montant à verser (FCFA)
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={finePartialInput}
                      onChange={(e) => setFinePartialInput(e.target.value.replace(/\D/g, ""))}
                      placeholder="Ex: 1000"
                      className="w-full border-2 border-emerald-600 rounded-lg px-3 py-1.5 text-xs font-bold bg-white"
                    />
                  </div>
                )}
              </div>
            )}

            {quote && (
              <div className="grid grid-cols-2 gap-2 mb-3">
                <button
                  type="button"
                  onClick={() => setPaymentMode("WALLET")}
                  className={`p-2.5 rounded-xl text-xs font-bold border-2 flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    paymentMode === "WALLET"
                      ? "border-emerald-600 bg-emerald-50 text-emerald-950 shadow-xs"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  <span className="material-symbols-outlined text-[17px] text-emerald-700">account_balance_wallet</span>
                  <span>Portefeuille (0% frais)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentMode("OPERATOR")}
                  className={`p-2.5 rounded-xl text-xs font-bold border-2 flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    paymentMode === "OPERATOR"
                      ? "border-emerald-600 bg-emerald-50 text-emerald-950 shadow-xs"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  <span className="material-symbols-outlined text-[17px] text-amber-700">phone_android</span>
                  <span>Orange / MTN Money</span>
                </button>
              </div>
            )}

            {quote && (
              <div className="flex flex-col gap-2 mb-4 bg-surface-container-low p-3.5 rounded-xl border border-outline-variant">
                <div className="flex justify-between items-center text-sm">
                  <span className="font-body-md text-body-md text-on-surface-variant">{t("paymentPurposeLabel")}</span>
                  <span className="font-label-md text-label-md text-on-surface font-medium text-right">{description}</span>
                </div>
                {quote.amount !== undefined && (
                  <div className="flex justify-between items-center text-sm">
                    <span className="font-body-md text-body-md text-on-surface-variant">
                      {lang === "fr" ? "Cotisation pour le pot" : "Contribution for the pot"}
                    </span>
                    <span className="font-label-md text-label-md text-on-surface">{formatXAF(quote.amount)}</span>
                  </div>
                )}
                {quote.fee !== undefined && quote.fee > 0 && (
                  <div className="flex justify-between items-center text-sm">
                    <span className="font-body-md text-body-md text-on-surface-variant">
                      {lang === "fr" ? "Frais" : "Fees"}
                    </span>
                    <span className="font-label-md text-label-md text-on-surface">{formatXAF(quote.fee)}</span>
                  </div>
                )}
                {quote.fineAmount !== undefined && quote.fineAmount > 0 && (
                  <div className="flex justify-between items-center text-sm">
                    <span className="font-body-md text-body-md text-on-surface-variant">{t("fineDetailLabel")}</span>
                    <span className="font-label-md text-label-md text-error font-medium">+{formatXAF(quote.fineAmount)}</span>
                  </div>
                )}
                {fineId && (
                  <div className="flex justify-between items-center text-sm">
                    <span className="font-body-md text-body-md text-on-surface-variant">{t("amountLabel")}</span>
                    <span className="font-label-md text-label-md text-on-surface">{formatXAF(quote.baseTotal)}</span>
                  </div>
                )}
                {paymentMode === "WALLET" ? (
                  <div className="flex justify-between items-center text-sm">
                    <span className="font-body-md text-body-md text-on-surface-variant flex items-center gap-1.5">
                      <span>{lang === "fr" ? "Frais opérateur télécom" : "Operator telecom fees"}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900 font-semibold font-numeric-data">0%</span>
                    </span>
                    <span className="font-label-md text-label-md text-emerald-700 font-bold">
                      0 FCFA ({lang === "fr" ? "Sans frais réseau" : "No network fee"})
                    </span>
                  </div>
                ) : (
                  <div className="flex justify-between items-center text-sm">
                    <span className="font-body-md text-body-md text-on-surface-variant flex items-center gap-1.5">
                      <span>{operatorFeeLabel}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-semibold font-numeric-data">
                        {feeRatePercent.toString().replace(".", ",")}%
                      </span>
                    </span>
                    <span className="font-label-md text-label-md text-on-surface font-semibold text-amber-950">
                      +{formatXAF(providerFeeAmount)}
                    </span>
                  </div>
                )}
                <div className={`flex justify-between items-center border-t border-outline-variant pt-2.5 mt-1 -mx-3.5 -mb-3.5 p-3.5 rounded-b-xl border-t ${
                  paymentMode === "WALLET" ? "bg-emerald-500/10" : "bg-primary/5"
                }`}>
                  <span className="font-label-md text-sm text-on-surface font-black uppercase tracking-wider">
                    {lang === "fr" ? "TOTAL À DÉBITER" : "TOTAL TO DEBIT"}
                  </span>
                  <span className={`font-headline-sm text-xl font-black ${
                    paymentMode === "WALLET" ? "text-emerald-900" : "text-primary"
                  }`}>
                    {paymentMode === "WALLET"
                      ? formatXAF(
                          fineId && fineRepayMode === "PARTIAL" && parseInt(finePartialInput, 10) > 0
                            ? parseInt(finePartialInput, 10)
                            : quote.baseTotal
                        )
                      : formatXAF(totalCharged)}
                  </span>
                </div>
              </div>
            )}

            {/* A. Si mode Portefeuille sélectionné */}
            {quote && paymentMode === "WALLET" && (
              <div className="mb-4 flex flex-col gap-3">
                <div className="p-3 bg-emerald-50/80 border border-emerald-200 rounded-xl flex items-center justify-between text-xs">
                  <div>
                    <p className="font-bold text-emerald-950">
                      {lang === "fr" ? "Solde disponible sur votre Portefeuille" : "Available Wallet Balance"}
                    </p>
                    <p className="text-[11px] text-emerald-700">
                      {lang === "fr" ? "Règlement direct 0% de frais Orange/MTN" : "Direct debit 0% Orange/MTN fee"}
                    </p>
                  </div>
                  <span className="font-extrabold text-sm text-emerald-900">
                    {formatXAF(walletBalance ?? 0)}
                  </span>
                </div>

                {(() => {
                  const targetAmt =
                    fineId && fineRepayMode === "PARTIAL" && parseInt(finePartialInput, 10) > 0
                      ? parseInt(finePartialInput, 10)
                      : quote.baseTotal;

                  return (walletBalance ?? 0) >= targetAmt ? (
                    <div className="flex items-center gap-2.5 pt-1">
                      <button
                        type="button"
                        onClick={onClose}
                        className="flex-1 h-11 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs sm:text-sm flex items-center justify-center transition-colors cursor-pointer"
                      >
                        {t("cancelAction")}
                      </button>
                      <button
                        type="button"
                        onClick={handlePayWithWallet}
                        disabled={payingWithWallet || submitting}
                        className="flex-1 h-11 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs sm:text-sm cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5 shadow-sm transition-all"
                      >
                        {payingWithWallet ? (
                          <span>{lang === "fr" ? "Paiement..." : "Processing..."}</span>
                        ) : (
                          <div className="flex flex-col items-center justify-center leading-tight">
                            <span className="font-extrabold text-xs sm:text-sm flex items-center gap-1">
                              <span className="material-symbols-outlined text-[16px]">bolt</span>
                              <span>{lang === "fr" ? "Confirmer" : "Confirm"}</span>
                            </span>
                            <span className="text-[10px] sm:text-[11px] font-medium opacity-90">
                              {formatXAF(targetAmt)}
                            </span>
                          </div>
                        )}
                      </button>
                    </div>
                  ) : (
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex flex-col gap-2">
                      <p className="font-bold">
                        {lang === "fr"
                          ? `Solde portefeuille insuffisant (${formatXAF(walletBalance ?? 0)} disponibles pour ${formatXAF(targetAmt)} requis).`
                          : `Insufficient wallet balance (${formatXAF(walletBalance ?? 0)} available for ${formatXAF(targetAmt)} needed).`}
                      </p>
                      <p className="text-[11px] text-amber-800">
                        {lang === "fr"
                          ? "Veuillez basculer sur l'option « Orange / MTN Money » ci-dessus ou recharger votre portefeuille."
                          : "Please select Orange / MTN Money above or top up your wallet."}
                      </p>
                      <div className="flex gap-2 mt-1">
                        <button
                          type="button"
                          onClick={() => setPaymentMode("OPERATOR")}
                          className="flex-1 py-2 px-3 rounded-lg bg-amber-800 hover:bg-amber-900 text-white font-bold text-center text-xs"
                        >
                          {lang === "fr" ? "Payer par Orange / MTN" : "Pay via Orange / MTN"}
                        </button>
                        <button
                          type="button"
                          onClick={onClose}
                          className="px-3 py-2 rounded-lg border border-slate-300 text-xs font-semibold"
                        >
                          {t("cancelAction")}
                        </button>
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}

            {/* B. Si mode Orange / MTN sélectionné */}
            {quote && paymentMode === "OPERATOR" && (
              <div className="mb-4">
                <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">
                  {t("mobileMoneyPhoneLabel")}
                </label>

                {savedMethods && savedMethods.length > 0 && (
                  <div className="flex flex-col gap-1.5 mb-2">
                    {savedMethods.map((m) => (
                      <label
                        key={m.id}
                        className={`flex items-center gap-2 border rounded-lg px-3 py-2 cursor-pointer transition-colors ${
                          selectedMethodId === m.id ? "border-primary bg-primary/5" : "border-outline-variant"
                        }`}
                      >
                        <input
                          type="radio"
                          name="payer-method"
                          checked={selectedMethodId === m.id}
                          onChange={() => setSelectedMethodId(m.id)}
                          className="accent-primary flex-shrink-0"
                        />
                        <span
                          className={`px-1.5 py-0.5 rounded font-label-sm text-[10px] uppercase tracking-wide flex-shrink-0 ${
                            m.provider === "ORANGE" ? "bg-orange-100 text-orange-700" : "bg-yellow-100 text-yellow-800"
                          }`}
                        >
                          {t(providerLabelKey(m.provider))}
                        </span>
                        <span className="font-label-md text-label-md text-on-surface truncate">
                          {m.label || m.phone}
                        </span>
                        {m.isDefault && (
                          <span className="ml-auto font-label-sm text-[10px] text-primary flex-shrink-0">
                            {t("defaultPayerLabel")}
                          </span>
                        )}
                      </label>
                    ))}
                    <label
                      className={`flex items-center gap-2 border rounded-lg px-3 py-2 cursor-pointer transition-colors ${
                        selectedMethodId === "new" ? "border-primary bg-primary/5" : "border-outline-variant"
                      }`}
                    >
                      <input
                        type="radio"
                        name="payer-method"
                        checked={selectedMethodId === "new"}
                        onChange={() => setSelectedMethodId("new")}
                        className="accent-primary flex-shrink-0"
                      />
                      <span className="font-label-md text-label-md text-on-surface">{t("useNewPayerNumberAction")}</span>
                    </label>
                  </div>
                )}

                {usingNewNumber && (
                  <>
                    <input
                      id="mm-phone"
                      type="tel"
                      inputMode="tel"
                      maxLength={9}
                      value={phone}
                      onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 9))}
                      placeholder={t("mobileMoneyPhonePlaceholder")}
                      className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
                    />
                    <OperatorBadge operator={operatorInfo} lang={lang} className="mt-2" />
                    {phoneError && <p className="font-label-sm text-label-sm text-error mt-1">{phoneError}</p>}
                    {canManageSavedMethods && (
                      <label className="flex items-center gap-2 mt-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={saveNewNumber}
                          onChange={(e) => setSaveNewNumber(e.target.checked)}
                          className="accent-primary"
                        />
                        <span className="font-label-sm text-label-sm text-on-surface-variant">
                          {t("savePayerNumberAction")}
                        </span>
                      </label>
                    )}
                  </>
                )}

                {isCurrentOperatorSuspended && (
                  <div className="w-full p-3.5 rounded-xl border-2 border-rose-500 bg-rose-50 text-rose-950 flex flex-col gap-2 mt-3 animate-in fade-in duration-150">
                    <div className="flex items-center gap-2 font-bold text-xs sm:text-sm text-rose-900">
                      <span className="material-symbols-outlined text-rose-600 text-[20px]">warning</span>
                      <span>
                        {isOrangeSuspended
                          ? (lang === "fr" ? "Paiements Orange Money temporairement suspendus" : "Orange Money payments temporarily suspended")
                          : (lang === "fr" ? "Paiements MTN MoMo temporairement suspendus" : "MTN MoMo payments temporarily suspended")}
                      </span>
                    </div>
                    <p className="text-xs text-rose-900 leading-relaxed font-semibold">
                      {suspendedReason}
                    </p>
                    <p className="text-xs text-rose-800">
                      {isOrangeSuspended
                        ? (lang === "fr" ? "Veuillez effectuer votre paiement avec un numéro MTN MoMo." : "Please complete your payment using an MTN MoMo number.")
                        : (lang === "fr" ? "Veuillez effectuer votre paiement avec un numéro Orange Money." : "Please complete your payment using an Orange Money number.")}
                    </p>
                    <div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedMethodId("new");
                          setPhone("");
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 active:scale-95 text-white text-xs font-bold transition-all cursor-pointer shadow-2xs"
                      >
                        <span className="material-symbols-outlined text-[15px]">swap_horiz</span>
                        <span>
                          {isOrangeSuspended
                            ? (lang === "fr" ? "Utiliser un numéro MTN" : "Use an MTN number")
                            : (lang === "fr" ? "Utiliser un numéro Orange" : "Use an Orange number")}
                        </span>
                      </button>
                    </div>
                  </div>
                )}

                {payError && <p className="font-label-sm text-label-sm text-error mt-3">{payError}</p>}

                <div className="flex items-center gap-2.5 pt-1 mt-4">
                  <button
                    type="button"
                    onClick={onClose}
                    className="flex-1 h-11 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs sm:text-sm flex items-center justify-center transition-colors cursor-pointer"
                  >
                    {t("cancelAction")}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleConfirm()}
                    disabled={!quote || submitting || isCurrentOperatorSuspended || (usingNewNumber ? !phone.trim() || isOperatorInvalid : !selectedMethodId)}
                    className="flex-1 h-11 px-3 rounded-xl bg-primary hover:bg-primary/95 text-on-primary font-bold text-xs sm:text-sm active:scale-95 transition-all disabled:opacity-60 cursor-pointer flex items-center justify-center text-center shadow-sm"
                  >
                    {submitting ? (
                      <span>{t("redirectingToFapshi")}</span>
                    ) : (
                      <div className="flex flex-col items-center justify-center leading-tight">
                        <span className="font-extrabold text-xs sm:text-sm">
                          {lang === "fr" ? "Cotiser" : "Pay"}
                        </span>
                        <span className="text-[10px] sm:text-[11px] font-medium opacity-90">
                          {formatXAF(totalCharged)}
                        </span>
                      </div>
                    )}
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {step === "waiting" && (
          <div className="flex flex-col items-center text-center gap-3">
            <span className="material-symbols-outlined text-primary text-4xl animate-pulse">smartphone</span>
            <h2 className="font-headline-sm text-headline-sm text-on-surface">{t("waitingForUssdConfirmationTitle")}</h2>
            {quote && (
              <p className="font-headline-sm text-headline-sm text-primary font-bold">
                {formatXAF(totalCharged)}
              </p>
            )}
            <p className="font-label-sm text-label-sm text-on-surface-variant">
              {t("ussdSentToPhone", { phone: usedPhone })}
            </p>
            <p className="font-body-md text-body-md text-on-surface-variant">{t("ussdInstructions")}</p>

            {/* Operator-specific waiting tips */}
            {(() => {
              const num = usedPhone.replace(/\D/g, "").replace(/^237/, "");
              const p = detectMobileMoneyProvider(num);
              if (p === "MTN") {
                return (
                  <div className="w-full p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl text-left text-xs text-on-surface flex items-start gap-2 mt-1">
                    <span className="material-symbols-outlined text-amber-700 text-lg flex-shrink-0 mt-0.5">info</span>
                    <p className="font-medium text-amber-950 leading-relaxed">{t("mtnApprovalTip")}</p>
                  </div>
                );
              }
              if (p === "ORANGE") {
                return (
                  <div className="w-full p-3 bg-orange-500/10 border border-orange-500/30 rounded-xl text-left text-xs text-on-surface flex items-start gap-2 mt-1">
                    <span className="material-symbols-outlined text-orange-700 text-lg flex-shrink-0 mt-0.5">info</span>
                    <p className="font-medium text-orange-950 leading-relaxed">{t("orangeApprovalTip")}</p>
                  </div>
                );
              }
              return null;
            })()}

            <div className="w-full p-2.5 bg-red-50 border border-red-300 rounded-xl text-left text-xs text-red-800 flex items-start gap-2">
              <span className="material-symbols-outlined text-red-600 text-[18px] flex-shrink-0 mt-0.5">warning</span>
              <p className="font-bold leading-snug">{t("ussdWaitBeforeLeavingAlert")}</p>
            </div>

            {showWaitingHint && (
              <p className="font-label-sm text-label-sm text-on-surface-variant italic">
                {t("stillWaitingForConfirmation")}
              </p>
            )}
            {transId && (
              <button
                type="button"
                onClick={() => void checkStatusOnce(transId)}
                disabled={checkingStatus}
                className="mt-1 px-4 py-2 rounded-lg bg-primary/10 text-primary font-label-md text-label-md hover:bg-primary/15 transition-colors disabled:opacity-60"
              >
                {checkingStatus
                  ? lang === "fr"
                    ? "Vérification..."
                    : "Checking..."
                  : lang === "fr"
                    ? "J'ai validé sur mon téléphone — Vérifier"
                    : "I approved on my phone — Check status"}
              </button>
            )}
            <button
              onClick={async () => {
                if (transId) {
                  const resolved = await checkStatusOnce(transId);
                  if (resolved) return;
                }
                onClose();
              }}
              className="mt-1 px-4 py-2 rounded-lg border border-outline-variant text-on-surface-variant font-label-md text-label-md hover:bg-surface-container-low"
            >
              {t("cancelAction")}
            </button>
          </div>
        )}

        {step === "success" && (
          <div className="flex flex-col items-center text-center gap-4 py-3 animate-in fade-in zoom-in-95 duration-200">
            <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center shadow-inner">
              <span className="material-symbols-outlined text-4xl">check_circle</span>
            </div>

            <div className="flex flex-col gap-1">
              <h2 className="font-headline-sm text-xl font-bold text-on-surface">
                {lang === "fr" ? "Paiement confirmé !" : "Payment Confirmed!"}
              </h2>
              <p className="font-body-sm text-xs text-on-surface-variant">
                {lang === "fr"
                  ? "Votre versement a été validé et enregistré instantanément."
                  : "Your payment has been successfully recorded in real time."}
              </p>
            </div>

            <div className="w-full bg-surface-container-low rounded-xl p-4 border border-outline-variant/60 text-left flex flex-col gap-2.5 text-xs sm:text-sm">
              <div className="flex justify-between items-center py-1 border-b border-outline-variant/40">
                <span className="text-on-surface-variant">{lang === "fr" ? "Motif" : "Purpose"}</span>
                <span className="font-semibold text-on-surface truncate max-w-[200px] text-right">{description}</span>
              </div>
              {beneficiaryName && (
                <div className="flex justify-between items-center py-1 border-b border-outline-variant/40">
                  <span className="text-on-surface-variant">{lang === "fr" ? "Bénéficiaire" : "Beneficiary"}</span>
                  <span className="font-semibold text-on-surface text-right">{beneficiaryName}</span>
                </div>
              )}
              {usedPhone && (
                <div className="flex justify-between items-center py-1 border-b border-outline-variant/40">
                  <span className="text-on-surface-variant">{lang === "fr" ? "Numéro débité" : "Debited Phone"}</span>
                  <span className="font-mono font-semibold text-on-surface">{usedPhone}</span>
                </div>
              )}
              <div className="flex justify-between items-center py-1 pt-1.5">
                <span className="font-medium text-on-surface">{lang === "fr" ? "Total payé" : "Total Paid"}</span>
                <span className="font-bold text-base text-emerald-700">
                  {formatXAF(totalCharged)}
                </span>
              </div>
            </div>

            <div className="w-full bg-emerald-50 border border-emerald-200 rounded-lg p-2.5 flex items-center gap-2 text-left">
              <span className="material-symbols-outlined text-emerald-700 text-lg flex-shrink-0">verified</span>
              <p className="text-[11px] text-emerald-900 leading-tight">
                {lang === "fr"
                  ? "Votre nom est désormais coché dans la cotisation et l'e-mail de confirmation a été émis."
                  : "Your slot has been ticked in the cotisation and confirmation email sent."}
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                try {
                  onSettled();
                } catch {}
                onClose();
              }}
              className="w-full px-4 py-2.5 rounded-lg bg-primary text-on-primary font-label-md text-sm font-bold hover:opacity-90 active:scale-95 transition-all cursor-pointer shadow-sm mt-1"
            >
              {lang === "fr" ? "Terminer & Voir ma cotisation" : "Done & View Cotisation"}
            </button>
          </div>
        )}

        {step === "failed" && (() => {
          const rawNum = usedPhone || (usingNewNumber ? phone : (savedMethods?.find((m) => m.id === selectedMethodId)?.phone ?? ""));
          const digits = rawNum.replace(/\D/g, "").replace(/^237/, "");
          const activeProvider = digits ? detectMobileMoneyProvider(digits) : null;
          const operatorName = activeProvider === "ORANGE" ? "Orange Money" : activeProvider === "MTN" ? "MTN MoMo" : "votre opérateur";
          const oppositeOperator = activeProvider === "ORANGE" ? "MTN MoMo" : activeProvider === "MTN" ? "Orange Money" : (lang === "fr" ? "l'opérateur opposé" : "the other operator");
          const lowerReason = (failedReason || "").toLowerCase();
          const isBalance = ["balance", "solde", "fund", "fonds", "provision", "insufficient", "insuffisant"].some((k) => lowerReason.includes(k));

          if (showFallbackProof && !fineId) {
            const slotsForFallback: FallbackPayableSlot[] =
              fallbackAvailableSlots && fallbackAvailableSlots.length > 0
                ? fallbackAvailableSlots
                : membershipSlotId
                  ? [
                      {
                        id: membershipSlotId,
                        beneficiaryName: beneficiaryName || description,
                        baseTotal: quote?.baseTotal ?? 0,
                        dueDate: dueDate ?? null,
                      },
                    ]
                  : [];

            return (
              <NetworkFallbackProofStep
                lang={lang}
                operatorName={operatorName}
                preferredProvider={
                  activeProvider === "ORANGE" || activeProvider === "MTN" ? activeProvider : null
                }
                failCount={failCount}
                payerPhone={rawNum}
                availableSlots={slotsForFallback}
                defaultSelectedSlotIds={membershipSlotId ? [membershipSlotId] : undefined}
                transId={transId}
                onProofSubmitted={() => {
                  if (onProofSubmitted) {
                    onProofSubmitted();
                  } else {
                    onClose();
                  }
                }}
                onClose={() => setShowFallbackProof(false)}
                onDiscardDraft={onDiscardDraft}
              />
            );
          }

          const switchToOppositeOperator = () => {
            setSelectedMethodId("new");
            setPhone("");
            setPayError(null);
            setStep("form");
          };

          return (
            <div className="flex flex-col items-center text-center gap-4">
              <div
                className={`w-14 h-14 rounded-full flex items-center justify-center ${
                  isBalance ? "bg-rose-100 text-rose-600" : "bg-amber-100 text-amber-600"
                }`}
              >
                <span className="material-symbols-outlined text-3xl">
                  {isBalance ? "account_balance_wallet" : "error"}
                </span>
              </div>

              <div className="flex flex-col gap-1">
                <h2 className="font-headline-sm text-lg sm:text-xl font-bold text-on-surface">
                  {isBalance
                    ? (lang === "fr" ? "Solde insuffisant" : "Insufficient balance")
                    : (lang === "fr" ? "Échec du paiement" : "Payment failed")}
                </h2>
                {failCount > 0 && (
                  <span className="font-label-sm text-[11px] text-on-surface-variant font-medium">
                    {t("failureAttemptCount", { count: String(failCount) })}
                  </span>
                )}
              </div>

              <div
                className={`w-full text-left p-4 rounded-xl border text-on-surface flex flex-col gap-2.5 ${
                  isBalance ? "border-rose-300 bg-rose-50/70" : "border-amber-300 bg-amber-50/70"
                }`}
              >
                {isBalance ? (
                  <>
                    <p className="text-xs sm:text-sm text-rose-950 font-medium leading-relaxed">
                      {lang === "fr"
                        ? `Votre solde ${operatorName} est insuffisant pour effectuer ce paiement. Veuillez recharger votre compte puis réessayer.`
                        : `Your ${operatorName} balance is insufficient for this payment. Please top up your account and try again.`}
                    </p>
                    <p className="text-xs text-rose-800">
                      {lang === "fr"
                        ? `Vous pouvez également effectuer le paiement avec ${oppositeOperator} si vous disposez des fonds nécessaires.`
                        : `You can also pay with ${oppositeOperator} if you have sufficient funds with that operator.`}
                    </p>
                  </>
                ) : (
                  <div className="flex flex-col gap-2 text-xs sm:text-sm text-amber-950">
                    <p className="font-semibold text-amber-900">
                      {lang === "fr"
                        ? "Le paiement n'a pas pu aboutir. Veuillez suivre l'une de ces démarches :"
                        : "The payment could not be completed. Please follow one of these steps:"}
                    </p>
                    <ul className="flex flex-col gap-1.5 list-disc pl-4 text-xs text-amber-950">
                      <li>
                        <strong>{lang === "fr" ? "1. Consulter votre solde" : "1. Check your balance"} :</strong>{" "}
                        {lang === "fr"
                          ? `Vérifiez que votre solde ${operatorName} est bien suffisant.`
                          : `Verify that your ${operatorName} account has sufficient funds.`}
                      </li>
                      <li>
                        <strong>{lang === "fr" ? `2. Essayer avec ${oppositeOperator}` : `2. Try with ${oppositeOperator}`} :</strong>{" "}
                        {lang === "fr"
                          ? `Si le réseau de votre opérateur est indisponible, utilisez un numéro ${oppositeOperator}.`
                          : `If your operator network is unavailable, try an ${oppositeOperator} number.`}
                      </li>
                      <li>
                        <strong>{lang === "fr" ? "3. Réessayer plus tard" : "3. Try again later"} :</strong>{" "}
                        {lang === "fr"
                          ? "Le signal USSD ou réseau opérateur peut être rétabli dans un instant."
                          : "Operator USSD network prompt may be restored shortly."}
                      </li>
                    </ul>
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2 w-full pt-1">
                <button
                  type="button"
                  onClick={switchToOppositeOperator}
                  className="w-full px-4 py-2.5 rounded-lg bg-primary text-on-primary font-label-md text-xs sm:text-sm font-bold hover:opacity-90 active:scale-95 transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
                >
                  <span className="material-symbols-outlined text-[18px]">swap_horiz</span>
                  <span>{lang === "fr" ? `Essayer avec ${oppositeOperator}` : `Try with ${oppositeOperator}`}</span>
                </button>

                <div className="flex gap-2 w-full">
                  <button
                    type="button"
                    onClick={retry}
                    className="flex-1 px-3 py-2.5 rounded-lg border border-primary text-primary font-label-md text-xs sm:text-sm font-bold hover:bg-primary/10 active:scale-95 transition-all cursor-pointer flex items-center justify-center gap-1"
                  >
                    <span className="material-symbols-outlined text-[16px]">replay</span>
                    <span>{lang === "fr" ? "Réessayer" : "Try again"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="flex-1 px-3 py-2.5 rounded-lg border border-outline text-on-surface font-label-md text-xs sm:text-sm font-semibold hover:bg-surface-variant/50 transition-colors cursor-pointer"
                  >
                    {lang === "fr" ? "Réessayer plus tard" : "Try later"}
                  </button>
                </div>

                {Boolean(fallbackConfig?.isEnabled) && !fineId && (
                  <button
                    type="button"
                    onClick={() => setShowFallbackProof(true)}
                    className="w-full mt-1 px-3 py-2 rounded-lg border border-amber-400 bg-amber-50 hover:bg-amber-100 text-amber-950 font-label-sm text-xs font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[16px] text-amber-700">qr_code_2</span>
                    <span>{lang === "fr" ? "Payer par code marchand / capture" : "Pay via merchant code / proof"}</span>
                  </button>
                )}
              </div>

              {onDiscardDraft && (
                <button
                  type="button"
                  onClick={onDiscardDraft}
                  className="text-error font-label-sm text-label-sm hover:underline flex items-center gap-1 mt-1 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[16px]">delete</span>
                  {t("deleteDraftAction")}
                </button>
              )}
              {transId && (
                <p className="font-label-sm text-[11px] text-on-surface-variant">Ref: {transId}</p>
              )}
            </div>
          );
        })()}
      </div>
    </div>
  );
}
