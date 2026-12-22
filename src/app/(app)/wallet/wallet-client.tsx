"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type Lang } from "@/lib/i18n/translations";
import { formatXAF } from "@/lib/format-currency";
import { LoadingSpinner } from "@/components/loading-spinner";
import { getOperatorInfo, detectMobileMoneyProvider } from "@/lib/mobile-money-provider";
import { OperatorBadge } from "@/components/operator-badge";
import { WalletReceiptDownloadButton } from "@/components/wallet-receipt-download-button";

interface WalletOperation {
  id: string;
  type: string;
  direction: "IN" | "OUT";
  title: string;
  subtitle: string;
  amount: number;
  formattedAmount: string;
  fee: number;
  date: string;
  timestamp: number;
  status?: string;
  beneficiaryName?: string | null;
  payerPhone?: string | null;
  phoneLabel?: string | null;
  paymentChannel?: string | null;
  txRef?: string | null;
  receiptPdfUrl?: string | null;
  balanceBefore?: number | null;
  balanceAfter?: number | null;
}

interface DisbursementMethodItem {
  id: string;
  provider: "MTN" | "ORANGE";
  phone: string;
  accountName: string;
  status: string;
}

interface WithdrawalItem {
  id: string;
  amount: number;
  phone: string;
  provider: string;
  status: string;
  requiresAdminApproval: boolean;
  rejectionReason: string | null;
  createdAt: string;
}

interface WalletClientProps {
  lang: Lang;
  initialBalance: number;
  initialTotalContributed: number;
  initialFeePercentage: number;
  isPrivateMember: boolean;
  userPhone: string | null;
  userName: string;
  userStars: number;
  operations: WalletOperation[];
  olderOperationsCount: number;
  initialHasPin: boolean;
  withdrawalLockRemainingHours: number;
  isWalletWithdrawalBlocked?: boolean;
  walletBlockReason?: string | null;
  withdrawalLimits: {
    minAmount: number;
    maxAmount: number;
    minTopupAmount?: number;
    maxTopupAmount?: number;
  };
  operatorSuspension: {
    isOrangeSuspended: boolean;
    orangeSuspendedReason: string;
    isMtnSuspended: boolean;
    mtnSuspendedReason: string;
    orangeCashInEnabled?: boolean;
    orangeCashOutEnabled?: boolean;
    orangeCashInDisabledReason?: string;
    orangeCashOutDisabledReason?: string;
    mtnCashInEnabled?: boolean;
    mtnCashOutEnabled?: boolean;
    mtnCashInDisabledReason?: string;
    mtnCashOutDisabledReason?: string;
  };
  activeLoan: {
    id: string;
    remainingDue: number;
    dueDate: string;
    status: string;
  } | null;
  partialPayouts?: Array<{
    id: string;
    sessionId: string;
    sessionTitle: string;
    beneficiaryName: string;
    creditedAmount: number;
    expectedPot: number;
    remainingExpected: number;
    lateSlotsCount: number;
  }>;
  disbursementMethods: DisbursementMethodItem[];
  initialWithdrawals: WithdrawalItem[];
}

export function WalletClient({
  lang,
  initialBalance,
  initialTotalContributed,
  initialFeePercentage,
  isPrivateMember,
  userPhone,
  userStars,
  operations: initialOperations,
  olderOperationsCount,
  initialHasPin,
  withdrawalLockRemainingHours,
  isWalletWithdrawalBlocked = false,
  walletBlockReason = null,
  withdrawalLimits,
  operatorSuspension,
  activeLoan,
  partialPayouts = [],
  disbursementMethods,
  initialWithdrawals,
}: WalletClientProps) {
  const [balance, setBalance] = useState(initialBalance);
  const [operations, setOperations] = useState<WalletOperation[]>(initialOperations);
  const [withdrawals, setWithdrawals] = useState<WithdrawalItem[]>(initialWithdrawals);
  const [hasPin, setHasPin] = useState(initialHasPin);
  const [isBalanceHidden, setIsBalanceHidden] = useState(true);
  const [isExpanded, setIsExpanded] = useState(false);
  const [expandedTxId, setExpandedTxId] = useState<string | null>(null);
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialAction = searchParams.get("action");

  // Top-up modal state (string input so deleting never leaves a sticky "0")
  const [isTopUpOpen, setIsTopUpOpen] = useState(
    () => initialAction === "recharge" || initialAction === "topup",
  );
  const [topUpAmountInput, setTopUpAmountInput] = useState<string>("10000");
  const topUpAmount = parseInt(topUpAmountInput, 10) || 0;
  const [phone, setPhone] = useState<string>(
    disbursementMethods[0]?.phone || userPhone || "",
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [topUpMessage, setTopUpMessage] = useState<string | null>(null);
  const [topUpError, setTopUpError] = useState<string | null>(null);
  const [pollingTransId, setPollingTransId] = useState<string | null>(null);
  const [pollingSecondsLeft, setPollingSecondsLeft] = useState<number>(90);
  const [pollingState, setPollingState] = useState<"IDLE" | "POLLING" | "SUCCESS" | "FAILED">("IDLE");

  // Withdraw modal state (string input so deleting never leaves a sticky "0")
  const approvedMethods = disbursementMethods.filter((m) => m.status === "APPROVED");
  const isMethodSuspendedFn = (m: DisbursementMethodItem) =>
    m.provider === "ORANGE"
      ? Boolean(operatorSuspension.isOrangeSuspended || operatorSuspension.orangeCashOutEnabled === false)
      : m.provider === "MTN"
        ? Boolean(operatorSuspension.isMtnSuspended || operatorSuspension.mtnCashOutEnabled === false)
        : false;
  const initialAvailableMethod = approvedMethods.find((m) => !isMethodSuspendedFn(m)) || approvedMethods[0];
  const [isWithdrawOpen, setIsWithdrawOpen] = useState(
    () => initialAction === "withdraw" || initialAction === "retrait",
  );
  const [withdrawAmountInput, setWithdrawAmountInput] = useState<string>("5000");
  const withdrawAmount = parseInt(withdrawAmountInput, 10) || 0;
  const [selectedMethodId, setSelectedMethodId] = useState<string>(initialAvailableMethod?.id || "");
  const [withdrawPin, setWithdrawPin] = useState("");
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawError, setWithdrawError] = useState<string | null>(null);
  const [withdrawSuccess, setWithdrawSuccess] = useState<string | null>(null);
  const [pendingWithdrawalId, setPendingWithdrawalId] = useState<string | null>(
    () =>
      initialWithdrawals.find(
        (w) => w.status === "AUTO_PROCESSED" || w.status === "APPROVED",
      )?.id ?? null,
  );
  const [withdrawalNotice, setWithdrawalNotice] = useState<{
    type: "error" | "success";
    text: string;
  } | null>(null);
  const [withdrawalPollNonce, setWithdrawalPollNonce] = useState(0);

  // PIN modal state
  const [isPinOpen, setIsPinOpen] = useState(false);
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [savingPin, setSavingPin] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinSuccess, setPinSuccess] = useState<string | null>(null);
  const [pinResetStatus, setPinResetStatus] = useState<string>("NONE");
  const [requestingReset, setRequestingReset] = useState(false);

  // Transfer modal state
  const [isTransferOpen, setIsTransferOpen] = useState(
    () => initialAction === "transfer" || initialAction === "transferer",
  );
  const [recipientCode, setRecipientCode] = useState("");
  const [lookingUpRecipient, setLookingUpRecipient] = useState(false);
  const [recipientPreview, setRecipientPreview] = useState<{
    id: string;
    name: string;
    memberCode: string;
    avatar?: string | null;
  } | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [transferAmountInput, setTransferAmountInput] = useState("2500");
  const transferAmount = parseInt(transferAmountInput, 10) || 0;
  const [transferNote, setTransferNote] = useState("");
  const [transferPin, setTransferPin] = useState("");
  const [transferring, setTransferring] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [transferSuccess, setTransferSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (isPinOpen) {
      fetch("/api/wallet/pin")
        .then((res) => res.json())
        .then((data) => {
          if (data.hasPin) setHasPin(true);
          if (data.resetStatus) setPinResetStatus(data.resetStatus);
        })
        .catch(() => {});
    }
  }, [isPinOpen]);

  // Poll pending Fapshi withdrawal so asynchronous operator failure refunds immediately in UI.
  // Respects Fapshi's 6 req/min limit (11s interval) and covers up to ~6 min (MTN/Orange can take 2-3 min).
  useEffect(() => {
    if (!pendingWithdrawalId) return;
    let cancelled = false;
    let attempts = 0;
    let inFlight = false;
    let lastCheckedAt = 0;

    const pollWithdrawal = async () => {
      if (cancelled || inFlight) return;
      const now = Date.now();
      if (now - lastCheckedAt < 5000) return;
      inFlight = true;
      lastCheckedAt = now;
      attempts += 1;
      try {
        const res = await fetch(
          `/api/wallet/withdraw?withdrawalId=${encodeURIComponent(pendingWithdrawalId)}`,
          { cache: "no-store" },
        );
        if (!res.ok || cancelled) return;
        const data = await res.json();
        const item = Array.isArray(data.withdrawals)
          ? (data.withdrawals as WithdrawalItem[]).find((w) => w.id === pendingWithdrawalId)
          : undefined;
        if (!item || cancelled) return;

        if (item.status === "FAILED" || item.status === "REJECTED") {
          setWithdrawals((prev) =>
            prev.map((w) => (w.id === item.id ? { ...w, ...item } : w)),
          );
          if (typeof data.walletBalance === "number") {
            setBalance(data.walletBalance);
          }
          const nowStr = new Date().toLocaleString(lang === "en" ? "en-US" : "fr-FR", {
            day: "numeric",
            month: "short",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          });
          setOperations((prev) => {
            const updated = prev.map((op) =>
              op.id === `wop-${item.id}` || op.id === item.id
                ? {
                    ...op,
                    title: lang === "en" ? "Withdrawal failed" : "Retrait échoué",
                    status: lang === "en" ? "Failed · Refunded" : "Échoué · Remboursé",
                  }
                : op,
            );
            const refundId = `wrefund-${item.id}`;
            const refundRef = `REF-WDR-${item.id.slice(-12).toUpperCase()}`;
            if (updated.some((op) => op.id === refundId || op.txRef === refundRef)) {
              return updated;
            }
            return [
              {
                id: refundId,
                type: "REFUND",
                direction: "IN",
                title:
                  lang === "en"
                    ? "Failed withdrawal refund"
                    : "Remboursement retrait échoué",
                subtitle: `${item.provider} · ${item.phone}`,
                amount: item.amount,
                formattedAmount: `+ ${formatXAF(item.amount)}`,
                fee: 0,
                date: nowStr,
                timestamp: Date.now(),
                status: lang === "en" ? "Confirmed" : "Validé",
                payerPhone: item.phone,
                phoneLabel: lang === "en" ? "Recipient phone" : "Tél. destinataire",
                txRef: refundRef,
                balanceAfter:
                  typeof data.walletBalance === "number" ? data.walletBalance : undefined,
              },
              ...updated,
            ];
          });
          setWithdrawalNotice({
            type: "error",
            text:
              lang === "en"
                ? `Your ${formatXAF(item.amount)} Mobile Money payout failed and was refunded to your wallet.`
                : `Votre retrait Mobile Money de ${formatXAF(item.amount)} a échoué côté opérateur et a été remboursé dans votre portefeuille.`,
          });
          setPendingWithdrawalId(null);
          router.refresh();
          return;
        }

        if (item.status === "COMPLETED") {
          setWithdrawals((prev) =>
            prev.map((w) => (w.id === item.id ? { ...w, ...item } : w)),
          );
          if (typeof data.walletBalance === "number") {
            setBalance(data.walletBalance);
          }
          setOperations((prev) =>
            prev.map((op) =>
              op.id === `wop-${item.id}` || op.id === item.id
                ? {
                    ...op,
                    title: lang === "en" ? "Withdrawal completed" : "Retrait effectué",
                    status: lang === "en" ? "Confirmed" : "Validé",
                  }
                : op,
            ),
          );
          setWithdrawalNotice({
            type: "success",
            text:
              lang === "en"
                ? `Your ${formatXAF(item.amount)} withdrawal was confirmed.`
                : `Votre retrait de ${formatXAF(item.amount)} a été confirmé.`,
          });
          setPendingWithdrawalId(null);
          router.refresh();
          return;
        }
      } catch {
        // Ignore transient network errors during polling
      } finally {
        inFlight = false;
      }
      if (attempts >= 33 && !cancelled) {
        setPendingWithdrawalId(null);
      }
    };

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === "visible") {
        void pollWithdrawal();
      }
    };

    const initialTimer = setTimeout(pollWithdrawal, withdrawalPollNonce > 0 ? 50 : 6000);
    const interval = setInterval(pollWithdrawal, 11000);
    window.addEventListener("focus", handleVisibilityOrFocus);
    document.addEventListener("visibilitychange", handleVisibilityOrFocus);
    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      clearInterval(interval);
      window.removeEventListener("focus", handleVisibilityOrFocus);
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
    };
  }, [pendingWithdrawalId, withdrawalPollNonce, lang, router]);

  // Fee calculations & live operator detection for top-up + global operator suspension check
  const feeRate = initialFeePercentage / 100;
  const calculatedFee = Math.round(topUpAmount * feeRate);
  const totalDebit = topUpAmount + calculatedFee;
  const topUpOperatorInfo = getOperatorInfo(phone, lang);
  const topUpProvider = detectMobileMoneyProvider(phone.replace(/\D/g, "").replace(/^237/, ""));
  const isTopUpOperatorSuspended =
    topUpProvider === "ORANGE"
      ? Boolean(operatorSuspension.isOrangeSuspended || operatorSuspension.orangeCashInEnabled === false)
      : topUpProvider === "MTN"
        ? Boolean(operatorSuspension.isMtnSuspended || operatorSuspension.mtnCashInEnabled === false)
        : false;

  const topUpSuspendedReason =
    topUpProvider === "ORANGE"
      ? operatorSuspension.orangeCashInDisabledReason ||
        operatorSuspension.orangeSuspendedReason ||
        "Les dépôts et recharges Orange Money sont temporairement indisponibles."
      : operatorSuspension.mtnCashInDisabledReason ||
        operatorSuspension.mtnSuspendedReason ||
        "Les dépôts et recharges MTN Mobile Money sont temporairement indisponibles.";

  // Selected withdrawal method suspension check (Cash-Out)
  const selectedWithdrawMethod = approvedMethods.find((m) => m.id === selectedMethodId) || null;
  const isWithdrawOperatorSuspended =
    selectedWithdrawMethod?.provider === "ORANGE"
      ? Boolean(operatorSuspension.isOrangeSuspended || operatorSuspension.orangeCashOutEnabled === false)
      : selectedWithdrawMethod?.provider === "MTN"
        ? Boolean(operatorSuspension.isMtnSuspended || operatorSuspension.mtnCashOutEnabled === false)
        : false;

  const withdrawSuspendedReason =
    selectedWithdrawMethod?.provider === "ORANGE"
      ? operatorSuspension.orangeCashOutDisabledReason ||
        operatorSuspension.orangeSuspendedReason ||
        "Les retraits Orange Money sont temporairement suspendus par DIVA Asso. Veuillez sélectionner un autre numéro validé."
      : operatorSuspension.mtnCashOutDisabledReason ||
        operatorSuspension.mtnSuspendedReason ||
        "Les retraits MTN Mobile Money sont temporairement suspendus par DIVA Asso. Veuillez sélectionner un autre numéro validé.";

  // Live countdown ticker for active loan above Recent Operations
  const [nowTick, setNowTick] = useState<number | null>(null);
  useEffect(() => {
    const t0 = setTimeout(() => setNowTick(Date.now()), 0);
    if (!activeLoan) return () => clearTimeout(t0);
    const id = setInterval(() => setNowTick(Date.now()), 1000);
    return () => {
      clearTimeout(t0);
      clearInterval(id);
    };
  }, [activeLoan]);

  const formatNowDateTime = () =>
    new Date().toLocaleString("fr-FR", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Africa/Douala",
    });

  // Show 3 first operations by default
  const displayedOperations = isExpanded ? operations : operations.slice(0, 3);
  const hasMoreThanThree = operations.length > 3;

  // Live polling for Fapshi deposit confirmation
  useEffect(() => {
    if (!pollingTransId || pollingState !== "POLLING") return;

    let stopped = false;
    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/wallet/topup/status?transId=${encodeURIComponent(pollingTransId)}`);
        const data = await res.json().catch(() => null);
        if (stopped) return;

        if (data?.isSuccessful) {
          clearInterval(interval);
          setPollingState("SUCCESS");
          if (typeof data.newBalance === "number") {
            setBalance(data.newBalance);
          }
          const verifiedOp: WalletOperation = {
            id: `wtx-${pollingTransId}`,
            type: "DEPOSIT",
            direction: "IN",
            title: lang === "fr" ? "Recharge portefeuille" : "Wallet Top-up",
            subtitle: `Mobile Money · ${phone}`,
            amount: data.amount || topUpAmount,
            formattedAmount: `+ ${formatXAF(data.amount || topUpAmount)}`,
            fee: calculatedFee,
            date: formatNowDateTime(),
            timestamp: Date.now(),
            status: "SUCCESSFUL",
          };
          setOperations((prev) => [verifiedOp, ...prev.filter((op) => op.id !== verifiedOp.id)]);
          setTopUpMessage(data.message || (lang === "fr" ? "Recharge réussie avec succès !" : "Top-up successful!"));

          setTimeout(() => {
            setIsTopUpOpen(false);
            setPollingTransId(null);
            setPollingState("IDLE");
            setTopUpMessage(null);
          }, 2500);
        } else if (data?.isFailed) {
          clearInterval(interval);
          setPollingState("FAILED");
          const opName =
            topUpProvider === "ORANGE"
              ? "Orange Money"
              : topUpProvider === "MTN"
                ? "MTN Mobile Money"
                : "Orange Money ou MTN Mobile Money";
          setTopUpError(
            data.message ||
              (lang === "fr"
                ? `Le paiement ${opName} a été annulé, a expiré ou n'a pas pu aboutir.`
                : "Payment cancelled or failed."),
          );
        }
      } catch (err) {
        console.error("Top-up poll error:", err);
      }
    }, 2500);

    const countdown = setInterval(() => {
      setPollingSecondsLeft((prev) => {
        if (prev <= 1) {
          clearInterval(countdown);
          clearInterval(interval);
          setPollingState("FAILED");
          setTopUpError(
            lang === "fr"
              ? "Délai d'attente dépassé. Si votre compte a été débité, votre portefeuille sera crédité automatiquement dès confirmation de l'opérateur."
              : "Timeout. If charged, your wallet will be credited automatically once confirmed.",
          );
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      stopped = true;
      clearInterval(interval);
      clearInterval(countdown);
    };
  }, [pollingTransId, pollingState, phone, topUpAmount, calculatedFee, lang]);

  async function handleTopUp(e: React.FormEvent) {
    e.preventDefault();
    setTopUpError(null);
    setTopUpMessage(null);

    const minTopup = withdrawalLimits.minTopupAmount ?? 500;
    const maxTopup = withdrawalLimits.maxTopupAmount ?? 500000;

    if (!topUpAmount || topUpAmount < minTopup) {
      setTopUpError(
        lang === "fr"
          ? `Le montant minimum de rechargement est de ${minTopup.toLocaleString("fr-FR")} FCFA.`
          : `Minimum top-up amount is ${minTopup.toLocaleString("en-US")} FCFA.`,
      );
      return;
    }

    if (topUpAmount > maxTopup) {
      setTopUpError(
        lang === "fr"
          ? `Le montant maximum de rechargement est de ${maxTopup.toLocaleString("fr-FR")} FCFA par opération.`
          : `Maximum top-up amount is ${maxTopup.toLocaleString("en-US")} FCFA per operation.`,
      );
      return;
    }

    if (!phone || phone.trim().length < 9) {
      setTopUpError(
        lang === "fr"
          ? "Veuillez entrer un numéro Orange Money ou MTN Mobile Money valide."
          : "Please enter a valid Orange or MTN Mobile Money number.",
      );
      return;
    }

    if (isTopUpOperatorSuspended) {
      setTopUpError(topUpSuspendedReason);
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch("/api/wallet/topup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: topUpAmount, phone: phone.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setTopUpError(data.error || "Erreur lors du rechargement");
        setIsSubmitting(false);
        return;
      }

      // If Fapshi transaction ID returned, enter polling mode waiting for phone USSD PIN
      if (data.transId) {
        setPollingTransId(data.transId);
        setPollingSecondsLeft(90);
        setPollingState("POLLING");
        setTopUpMessage(
          data.message ||
            `Veuillez valider le débit de ${formatXAF(totalDebit)} sur votre téléphone (${phone}).`,
        );
      } else if (typeof data.newBalance === "number") {
        // Dev/Local immediate credit
        setBalance(data.newBalance);
        const newOp: WalletOperation = {
          id: `deposit-${Date.now()}`,
          type: "DEPOSIT",
          direction: "IN",
          title: lang === "fr" ? "Recharge portefeuille" : "Wallet Top-up",
          subtitle: `Mobile Money · ${phone}`,
          amount: topUpAmount,
          formattedAmount: `+ ${formatXAF(topUpAmount)}`,
          fee: calculatedFee,
          date: formatNowDateTime(),
          timestamp: Date.now(),
          status: "SUCCESSFUL",
        };
        setOperations((prev) => [newOp, ...prev]);
        setTopUpMessage(data.message || (lang === "fr" ? "Recharge réussie !" : "Top-up successful!"));

        setTimeout(() => {
          setIsTopUpOpen(false);
          setTopUpMessage(null);
        }, 2500);
      }
    } catch {
      setTopUpError(
        lang === "fr"
          ? "Erreur de connexion au serveur de paiement."
          : "Connection error with payment server.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleRequestPinReset() {
    setRequestingReset(true);
    setPinError(null);
    setPinSuccess(null);
    try {
      const res = await fetch("/api/wallet/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "request_reset" }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPinError(data.error || "Impossible d'envoyer la demande.");
      } else {
        setPinResetStatus("REQUESTED");
        setPinSuccess(data.message || "Demande de réinitialisation envoyée à l'administrateur !");
      }
    } catch {
      setPinError("Erreur réseau.");
    } finally {
      setRequestingReset(false);
    }
  }

  async function handleSavePin(e: React.FormEvent) {
    e.preventDefault();
    setPinError(null);
    setPinSuccess(null);

    if (!/^\d{4}$/.test(newPin)) {
      setPinError("Le code PIN doit contenir exactement 4 chiffres.");
      return;
    }
    if (newPin !== confirmPin) {
      setPinError("Les deux codes PIN ne correspondent pas.");
      return;
    }

    setSavingPin(true);
    try {
      const res = await fetch("/api/wallet/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pin: newPin,
          ...(hasPin && pinResetStatus !== "APPROVED" ? { currentPin } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPinError(data.error || "Erreur lors de l'enregistrement du PIN.");
        return;
      }
      setHasPin(true);
      setPinResetStatus("NONE");
      setPinSuccess(data.message || "Code PIN enregistré !");
      setCurrentPin("");
      setNewPin("");
      setConfirmPin("");
      setTimeout(() => {
        setIsPinOpen(false);
        setPinSuccess(null);
      }, 1800);
    } catch {
      setPinError("Erreur réseau.");
    } finally {
      setSavingPin(false);
    }
  }

  async function handleWithdraw(e: React.FormEvent) {
    e.preventDefault();
    setWithdrawError(null);
    setWithdrawSuccess(null);

    if (!selectedMethodId) {
      setWithdrawError("Veuillez choisir un numéro de retrait validé par DIVA Asso.");
      return;
    }
    if (isWithdrawOperatorSuspended) {
      setWithdrawError(withdrawSuspendedReason);
      return;
    }
    if (balance <= 0) {
      setWithdrawError("Votre solde est à 0 FCFA. Vous ne pouvez retirer que lorsque vous avez de l'argent disponible dans votre portefeuille.");
      return;
    }
    if (!withdrawAmount || withdrawAmount < withdrawalLimits.minAmount) {
      setWithdrawError(`Le montant minimum de retrait est de ${formatXAF(withdrawalLimits.minAmount)}.`);
      return;
    }
    if (withdrawAmount > withdrawalLimits.maxAmount) {
      setWithdrawError(`Le montant maximum autorisé pour vos retraits est de ${formatXAF(withdrawalLimits.maxAmount)}.`);
      return;
    }
    if (withdrawAmount > balance) {
      setWithdrawError("Votre solde disponible est insuffisant.");
      return;
    }
    if (!/^\d{4}$/.test(withdrawPin)) {
      setWithdrawError("Veuillez saisir votre code PIN à 4 chiffres.");
      return;
    }

    setWithdrawing(true);
    try {
      const res = await fetch("/api/wallet/withdraw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: withdrawAmount,
          paymentMethodId: selectedMethodId,
          pin: withdrawPin,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setWithdrawError(data.error || "Impossible d'effectuer le retrait.");
        return;
      }

      if (typeof data.newBalance === "number") {
        setBalance(data.newBalance);
      }
      setWithdrawSuccess(data.message);
      setWithdrawPin("");

      const isPendingFapshi = Boolean(data.pendingConfirmation);
      if (isPendingFapshi && data.withdrawalId) {
        setPendingWithdrawalId(String(data.withdrawalId));
      }

      const chosen = approvedMethods.find((m) => m.id === selectedMethodId);
      if (chosen) {
        setWithdrawals((prev) => [
          {
            id: data.withdrawalId || `w-${Date.now()}`,
            amount: withdrawAmount,
            phone: chosen.phone,
            provider: chosen.provider,
            status: data.status || "COMPLETED",
            requiresAdminApproval: Boolean(data.requiresAdminApproval),
            rejectionReason: null,
            createdAt: new Date().toISOString(),
          },
          ...prev,
        ]);

        setOperations((prev) => [
          {
            id: data.withdrawalId ? `wop-${data.withdrawalId}` : `wop-${Date.now()}`,
            type: "WITHDRAWAL",
            direction: "OUT",
            title: data.requiresAdminApproval
              ? lang === "en"
                ? "Withdrawal (pending Admin)"
                : "Retrait (en attente Admin)"
              : isPendingFapshi
                ? lang === "en"
                  ? "Withdrawal pending"
                  : "Retrait en cours"
                : lang === "en"
                  ? "Withdrawal completed"
                  : "Retrait effectué",
            subtitle: `${chosen.provider} · ${chosen.phone} (0% frais)`,
            amount: withdrawAmount,
            formattedAmount: `- ${formatXAF(withdrawAmount)}`,
            fee: 0,
            date: formatNowDateTime(),
            timestamp: Date.now(),
            status:
              data.requiresAdminApproval || isPendingFapshi
                ? lang === "en"
                  ? "Pending"
                  : "En cours"
                : lang === "en"
                  ? "Confirmed"
                  : "Validé",
            payerPhone: chosen.phone,
            phoneLabel: lang === "en" ? "Recipient phone" : "Tél. destinataire",
            txRef: data.fapshiTransId || data.withdrawalId || undefined,
            balanceAfter: typeof data.newBalance === "number" ? data.newBalance : undefined,
          },
          ...prev,
        ]);
      }

      setTimeout(() => {
        setIsWithdrawOpen(false);
        setWithdrawSuccess(null);
      }, 2800);
    } catch {
      setWithdrawError("Erreur réseau lors de la demande de retrait.");
    } finally {
      setWithdrawing(false);
    }
  }

  async function handleLookupRecipient() {
    const clean = recipientCode.trim().toUpperCase();
    setLookupError(null);
    setRecipientPreview(null);
    setTransferError(null);
    if (clean.length < 3) {
      setLookupError(
        lang === "fr"
          ? "Veuillez saisir le code personnel (matricule) du bénéficiaire."
          : "Please enter the recipient's personal member code.",
      );
      return;
    }
    setLookingUpRecipient(true);
    try {
      const res = await fetch(`/api/wallet/transfer/lookup?code=${encodeURIComponent(clean)}`);
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setLookupError(data?.error || "Membre introuvable.");
        return;
      }
      setRecipientPreview(data.recipient);
    } catch {
      setLookupError("Erreur réseau lors de la vérification du code.");
    } finally {
      setLookingUpRecipient(false);
    }
  }

  async function handleTransferSubmit(e: React.FormEvent) {
    e.preventDefault();
    setTransferError(null);
    setTransferSuccess(null);

    if (!recipientPreview) {
      setTransferError(
        lang === "fr"
          ? "Veuillez d'abord vérifier le code personnel pour confirmer le nom du bénéficiaire."
          : "Please verify the recipient's personal code and name first.",
      );
      return;
    }
    if (!transferAmount || transferAmount < 100) {
      setTransferError("Le montant minimum d'un transfert est de 100 FCFA.");
      return;
    }
    if (transferAmount > balance) {
      setTransferError(
        lang === "fr"
          ? `Solde insuffisant (${formatXAF(balance)}) pour transférer ${formatXAF(transferAmount)}.`
          : `Insufficient balance (${formatXAF(balance)}) to transfer ${formatXAF(transferAmount)}.`,
      );
      return;
    }
    if (hasPin && !/^\d{4}$/.test(transferPin)) {
      setTransferError("Veuillez saisir votre code PIN à 4 chiffres.");
      return;
    }

    setTransferring(true);
    try {
      const res = await fetch("/api/wallet/transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipientCode: recipientPreview.memberCode,
          amount: transferAmount,
          pin: hasPin ? transferPin : undefined,
          note: transferNote.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setTransferError(data?.error || "Erreur lors du transfert.");
        return;
      }
      const nextBal = typeof data.newBalance === "number" ? data.newBalance : balance - transferAmount;
      setBalance(nextBal);
      setOperations((prev) => [
        {
          id: `transfer-${Date.now()}`,
          type: "TRANSFER_OUT",
          direction: "OUT",
          title: lang === "fr" ? "Transfert envoyé" : "Transfer sent",
          subtitle: `Transfert envoyé à ${recipientPreview.name} (${recipientPreview.memberCode})${transferNote.trim() ? ` — ${transferNote.trim()}` : ""}`,
          amount: transferAmount,
          formattedAmount: `- ${formatXAF(transferAmount)}`,
          fee: 0,
          date: formatNowDateTime(),
          timestamp: Date.now(),
          status: "Validé",
          beneficiaryName: `${recipientPreview.name} (${recipientPreview.memberCode})`,
          payerPhone: data.recipient?.phone || null,
          phoneLabel: lang === "en" ? "Recipient phone" : "Tél. destinataire",
          txRef: data.reference || undefined,
          balanceAfter: nextBal,
        },
        ...prev,
      ]);
      setTransferSuccess(data.message || "Transfert effectué avec succès !");
      setTransferPin("");
      setTransferNote("");
      setTimeout(() => {
        setIsTransferOpen(false);
        setTransferSuccess(null);
        setRecipientPreview(null);
        setRecipientCode("");
      }, 2500);
    } catch {
      setTransferError("Erreur réseau lors de l'envoi du transfert.");
    } finally {
      setTransferring(false);
    }
  }

  return (
    <div className="fixed inset-x-0 top-16 bottom-20 md:bottom-0 md:left-60 z-20 flex flex-col bg-slate-50 overflow-hidden">
      {/* ── En-tête statique fixe (Retour + Mon Portefeuille + Carte Solde) ── */}
      <div className="flex-shrink-0 bg-slate-50/95 backdrop-blur-md border-b border-slate-200/70 shadow-2xs px-4 pt-2.5 pb-3.5">
        <div className="max-w-xl mx-auto w-full flex flex-col gap-2.5">
          <div>
            <button
              type="button"
              onClick={() => router.back()}
              className="inline-flex items-center gap-1 font-label-md text-label-md text-on-surface-variant hover:text-primary transition-colors -ml-1 px-1 py-0.5 rounded cursor-pointer"
            >
              <span className="material-symbols-outlined text-[20px]">arrow_back</span>
              <span>{lang === "fr" ? "Retour" : "Back"}</span>
            </button>
          </div>
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
                {lang === "fr" ? "Mon portefeuille" : "My Wallet"}
              </h1>
            </div>
            <button
              type="button"
              onClick={() => setIsPinOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-2xl bg-emerald-50 text-emerald-900 border border-emerald-200/80 text-xs font-bold hover:bg-emerald-100 transition-colors cursor-pointer"
              title="Sécurité Code PIN"
            >
              <span className="material-symbols-outlined text-[18px]">pin</span>
              <span>
                {hasPin
                  ? lang === "fr"
                    ? "PIN actif"
                    : "PIN active"
                  : lang === "fr"
                    ? "Définir PIN"
                    : "Set PIN"}
              </span>
            </button>
          </div>

          {pendingWithdrawalId && (
            <div className="rounded-xl px-3 py-2 text-xs font-semibold flex items-center justify-between gap-2 border bg-amber-50 text-amber-900 border-amber-200">
              <span>
                {lang === "en"
                  ? "Mobile Money payout verification in progress (can take 2–3 min). Auto-refunded if it fails."
                  : "Virement Mobile Money en cours de vérification (2 à 3 min max). Remboursement automatique en cas d'échec."}
              </span>
              <button
                type="button"
                onClick={() => setWithdrawalPollNonce((n) => n + 1)}
                className="text-[11px] font-bold underline underline-offset-2 shrink-0 cursor-pointer"
              >
                {lang === "en" ? "Check now" : "Vérifier"}
              </button>
            </div>
          )}

          {withdrawalNotice && (
            <div
              className={`rounded-xl px-3 py-2 text-xs font-semibold flex items-center justify-between gap-2 border ${
                withdrawalNotice.type === "error"
                  ? "bg-red-50 text-red-800 border-red-200"
                  : "bg-emerald-50 text-emerald-800 border-emerald-200"
              }`}
            >
              <span>{withdrawalNotice.text}</span>
              <button
                type="button"
                onClick={() => setWithdrawalNotice(null)}
                className="text-[11px] font-bold opacity-70 hover:opacity-100 cursor-pointer shrink-0"
              >
                ✕
              </button>
            </div>
          )}

          {/* ── Carte principale du solde (Vert Foncé DIVA Asso) ── */}
          <div className="bg-[#0b3d2e] rounded-2xl p-4 sm:p-5 text-white shadow-lg relative overflow-hidden flex flex-col gap-3 border border-emerald-900/40">
            <div className="absolute -right-8 -top-8 w-28 h-28 rounded-full bg-emerald-500/10 blur-xl pointer-events-none" />
            <div className="absolute -left-8 -bottom-8 w-24 h-24 rounded-full bg-emerald-400/10 blur-lg pointer-events-none" />

            <div className="flex items-center justify-between relative z-10">
              <div>
                <span className="text-[11px] sm:text-xs font-medium text-emerald-200/90 tracking-wide block">
                  {lang === "fr" ? "Solde disponible" : "Available balance"}
                </span>
                <p className="text-2xl sm:text-3xl font-extrabold tracking-tight mt-0.5">
                  {isBalanceHidden ? "•••••• FCFA" : formatXAF(balance)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsBalanceHidden((prev) => !prev)}
                className="p-1.5 rounded-full hover:bg-white/10 text-emerald-200 transition-colors cursor-pointer self-start"
                title={isBalanceHidden ? "Afficher le solde" : "Masquer le solde"}
              >
                <span className="material-symbols-outlined text-[20px]">
                  {isBalanceHidden ? "visibility_off" : "visibility"}
                </span>
              </button>
            </div>

            {/* Actions: Recharger + Retirer + Transférer */}
            <div className="relative z-10 grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setIsTopUpOpen(true)}
                className="inline-flex items-center justify-center gap-1 px-2 py-2 rounded-xl bg-white text-emerald-950 font-bold text-[11px] sm:text-xs hover:bg-emerald-50 active:scale-95 transition-all shadow-sm cursor-pointer whitespace-nowrap"
              >
                <span className="material-symbols-outlined text-[15px] text-emerald-800">add_circle</span>
                <span>{lang === "fr" ? "Recharger" : "Top up"}</span>
              </button>
              <button
                type="button"
                disabled={isWalletWithdrawalBlocked}
                onClick={() => setIsWithdrawOpen(true)}
                title={
                  isWalletWithdrawalBlocked
                    ? lang === "fr"
                      ? "Retraits temporairement bloqués par l'administrateur"
                      : "Withdrawals temporarily blocked by admin"
                    : undefined
                }
                className="inline-flex items-center justify-center gap-1 px-2 py-2 rounded-xl bg-emerald-600/40 hover:bg-emerald-600/60 text-white border border-emerald-300/30 font-bold text-[11px] sm:text-xs active:scale-95 transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <span className="material-symbols-outlined text-[15px]">
                  {isWalletWithdrawalBlocked ? "lock" : "payments"}
                </span>
                <span>{lang === "fr" ? "Retirer" : "Withdraw"}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setTransferError(null);
                  setTransferSuccess(null);
                  setLookupError(null);
                  setIsTransferOpen(true);
                }}
                className="inline-flex items-center justify-center gap-1 px-2 py-2 rounded-xl bg-amber-300/95 hover:bg-amber-300 !text-[#052e16] font-bold text-[11px] sm:text-xs active:scale-95 transition-all shadow-sm cursor-pointer whitespace-nowrap"
              >
                <span className="material-symbols-outlined text-[15px]">swap_horiz</span>
                <span>{lang === "fr" ? "Transférer" : "Transfer"}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* ── Zone scrollable uniquement (Historiques & Prêts) ── */}
      <div className="flex-1 overflow-y-auto overscroll-contain min-h-0 px-4 pt-4 pb-8">
        <div className="max-w-xl mx-auto w-full flex flex-col gap-5">

      {isWalletWithdrawalBlocked && (
        <div className="bg-red-50 border border-red-300 rounded-2xl p-4 flex items-start gap-3">
          <span className="material-symbols-outlined text-red-600 text-[22px] flex-shrink-0 mt-0.5">
            lock
          </span>
          <div className="text-xs text-red-900 leading-relaxed">
            <strong className="block font-bold">
              {lang === "fr"
                ? "Retraits portefeuille temporairement bloqués"
                : "Wallet withdrawals temporarily blocked"}
            </strong>
            <p className="mt-0.5">
              {lang === "fr"
                ? `L'administrateur DIVA Asso a bloqué les retraits depuis votre portefeuille.${walletBlockReason ? ` Motif : ${walletBlockReason}` : ""} Vos autres opérations restent accessibles.`
                : `The DIVA Asso administrator has blocked withdrawals from your wallet.${walletBlockReason ? ` Reason: ${walletBlockReason}` : ""}`}
            </p>
          </div>
        </div>
      )}

      {/* ── Retraits en attente de validation Admin ── */}
      {withdrawals.some((w) => w.status === "PENDING_ADMIN") && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex flex-col gap-2">
          <div className="flex items-center gap-2 text-amber-900 font-bold text-xs">
            <span className="material-symbols-outlined text-[18px]">hourglass_top</span>
            <span>Retraits en attente de validation Admin</span>
          </div>
          {withdrawals
            .filter((w) => w.status === "PENDING_ADMIN")
            .map((w) => (
              <div
                key={w.id}
                className="flex items-center justify-between text-xs bg-white/80 rounded-xl px-3 py-2 border border-amber-100"
              >
                <span className="font-semibold text-slate-800">
                  {w.provider} · {w.phone}
                </span>
                <span className="font-extrabold text-amber-900">{formatXAF(w.amount)}</span>
              </div>
            ))}
        </div>
      )}

      {/* ── Compte à rebours Prêt actif (en haut des Opérations récentes) ── */}
      {activeLoan && (() => {
        const dueMs = new Date(activeLoan.dueDate).getTime();
        const remainingMs = nowTick !== null ? Math.max(0, dueMs - nowTick) : 0;
        const days = Math.floor(remainingMs / (24 * 60 * 60 * 1000));
        const hours = Math.floor((remainingMs % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
        const mins = Math.floor((remainingMs % (60 * 60 * 1000)) / (60 * 1000));
        const secs = Math.floor((remainingMs % (60 * 1000)) / 1000);
        const isOverdue = activeLoan.status === "OVERDUE" || (nowTick !== null && remainingMs === 0);
        const dueLabel = new Date(activeLoan.dueDate).toLocaleDateString("fr-FR", {
          day: "numeric",
          month: "short",
          year: "numeric",
          timeZone: "Africa/Douala",
        });

        return (
          <div
            className={`rounded-2xl p-4 border-2 shadow-xs flex flex-col gap-2.5 ${
              isOverdue
                ? "bg-red-50 border-red-300"
                : "bg-amber-50/70 border-amber-300"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <span
                  className={
                    isOverdue
                      ? "text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-red-600 text-white"
                      : "text-[11px] font-extrabold uppercase text-amber-500"
                  }
                >
                  {isOverdue
                    ? lang === "fr"
                      ? "Prêt en retard"
                      : "Overdue loan"
                    : lang === "fr"
                      ? "Prêt en cours"
                      : "Active loan"}
                </span>
                <p className="text-sm font-extrabold text-slate-900 mt-1">
                  À rembourser : {formatXAF(activeLoan.remainingDue)}
                </p>
                <p className="text-[11px] text-slate-600">
                  Date limite : <strong>{dueLabel} à 18h00</strong>
                </p>
              </div>
              <div className="bg-slate-900 text-white rounded-xl px-2.5 py-1.5 text-right flex-shrink-0">
                <span className="text-[9px] uppercase text-emerald-300 block font-bold">Reste</span>
                <span className="font-mono text-xs font-extrabold">
                  {nowTick !== null
                    ? `${days}j ${String(hours).padStart(2, "0")}h ${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`
                    : "--j --h --m --s"}
                </span>
              </div>
            </div>
            <Link
              href="/loans"
              className="w-full py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs text-center transition-colors"
            >
              {lang === "fr" ? "Rembourser mon prêt" : "Repay my loan"}
            </Link>
          </div>
        );
      })()}

      {/* ── Bouffe partielle créditée à 18h31 : affiche le montant perçu et le reste attendu ── */}
      {partialPayouts.length > 0 && (
        <div className="flex flex-col gap-2.5">
          {partialPayouts.map((pp) => (
            <div
              key={pp.id}
              className="rounded-2xl p-4 border-2 border-emerald-500/40 bg-emerald-50/60 shadow-xs flex flex-col gap-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="text-[11px] font-extrabold uppercase text-amber-600">
                    {lang === "fr" ? "Bouffe partielle · En attente des retardataires" : "Partial pot · Waiting on latecomers"}
                  </span>
                  <p className="text-sm font-extrabold text-slate-900 mt-0.5">
                    {pp.sessionTitle} ({pp.beneficiaryName})
                  </p>
                </div>
                <Link
                  href={`/sessions/${pp.sessionId}`}
                  className="text-[11px] font-bold text-emerald-800 underline flex-shrink-0"
                >
                  {lang === "fr" ? "Voir la tontine" : "View tontine"}
                </Link>
              </div>
              <div className="grid grid-cols-3 gap-2 bg-white rounded-xl p-2.5 border border-emerald-200/80 text-xs">
                <div>
                  <span className="text-[10px] text-slate-500 block">
                    {lang === "fr" ? "Déjà crédité" : "Credited"}
                  </span>
                  <strong className="text-emerald-800 font-extrabold">{formatXAF(pp.creditedAmount)}</strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 block">
                    {lang === "fr" ? "Reste à recevoir" : "Remaining"}
                  </span>
                  <strong className="text-amber-700 font-extrabold">{formatXAF(pp.remainingExpected)}</strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 block">
                    {lang === "fr" ? "Total prévu" : "Total expected"}
                  </span>
                  <strong className="text-slate-900 font-extrabold">{formatXAF(pp.expectedPot)}</strong>
                </div>
              </div>
              <p className="text-[11px] text-slate-600 leading-snug">
                {lang === "fr"
                  ? `${pp.lateSlotsCount} nom(s) en retard n'ont pas encore cotisé. Dès qu'ils auront tous payé, les ${formatXAF(pp.remainingExpected)} restants seront automatiquement crédités.`
                  : `${pp.lateSlotsCount} late slot(s) still unpaid. Once all have paid, the remaining ${formatXAF(pp.remainingExpected)} will be credited automatically.`}
              </p>
            </div>
          ))}
        </div>
      )}

      {/* ── Section Historique des transactions (Accordéon replié par défaut) ── */}
      <div className="bg-white rounded-3xl p-4 sm:p-6 shadow-sm border border-slate-200/80 flex flex-col gap-3.5">
        <div className="flex items-center justify-between pb-2 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-emerald-800 text-xl">receipt_long</span>
            <h2 className="text-sm sm:text-base font-bold text-slate-900">
              {lang === "fr" ? "Historiques" : "History"}
            </h2>
          </div>
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
            {lang === "fr" ? "Détails au clic" : "Tap for details"}
          </span>
        </div>

        {operations.length === 0 ? (
          <div className="py-8 text-center flex flex-col items-center justify-center gap-2 text-slate-400">
            <span className="material-symbols-outlined text-4xl text-slate-300">receipt_long</span>
            <p className="text-xs font-medium text-slate-500">
              {lang === "fr"
                ? "Aucune transaction enregistrée."
                : "No transactions recorded."}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {displayedOperations.map((op) => {
              const isCredit = op.direction === "IN";
              const isTxOpen = expandedTxId === op.id;
              const receiptWithLang = op.receiptPdfUrl
                ? op.receiptPdfUrl.includes("?")
                  ? `${op.receiptPdfUrl}&lang=${lang}`
                  : `${op.receiptPdfUrl}?lang=${lang}`
                : "";
              const receiptFullUrl = receiptWithLang
                ? receiptWithLang.startsWith("http")
                  ? receiptWithLang
                  : `https://divaasso.com${receiptWithLang}`
                : "";

              const shareText =
                lang === "fr"
                  ? `🌿 DIVA Asso - Reçu de transaction\n${op.title} : ${op.formattedAmount}\n${op.subtitle ? `${op.subtitle}\n` : ""}${op.payerPhone ? `N° de paiement : ${op.payerPhone}\n` : ""}Date : ${op.date}\nRéf : #${op.txRef || op.id}${receiptFullUrl ? `\nTélécharger le reçu : ${receiptFullUrl}` : ""}`
                  : `🌿 DIVA Asso - Transaction Receipt\n${op.title}: ${op.formattedAmount}\n${op.subtitle ? `${op.subtitle}\n` : ""}${op.payerPhone ? `Payment: ${op.payerPhone}\n` : ""}Date: ${op.date}\nRef: #${op.txRef || op.id}${receiptFullUrl ? `\nDownload receipt: ${receiptFullUrl}` : ""}`;

              const handleShareOperation = (e: React.MouseEvent) => {
                e.stopPropagation();
                if (typeof navigator !== "undefined" && navigator.share) {
                  navigator
                    .share({
                      title: lang === "fr" ? "Reçu DIVA Asso" : "DIVA Asso Receipt",
                      text: shareText,
                      ...(receiptFullUrl ? { url: receiptFullUrl } : {}),
                    })
                    .catch(() => {});
                } else {
                  window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(shareText)}`, "_blank");
                }
              };

              return (
                <div
                  key={op.id}
                  className="rounded-2xl border border-slate-200/80 bg-slate-50/60 overflow-hidden transition-all shadow-2xs hover:border-slate-300"
                >
                  {/* ── Ligne fermée (Toujours visible et compacte) ── */}
                  <div
                    onClick={() => setExpandedTxId(isTxOpen ? null : op.id)}
                    className="p-3 sm:p-3.5 flex items-center justify-between gap-2.5 cursor-pointer select-none hover:bg-slate-100/70 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className={`w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0 ${
                          isCredit ? "bg-emerald-100 text-emerald-800" : "bg-red-50 text-red-600"
                        }`}
                      >
                        <span className="material-symbols-outlined text-[17px]">
                          {isCredit ? "south_west" : "north_east"}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                          {op.title}
                        </p>
                        <p className="text-[10px] text-slate-500 truncate">
                          {op.date}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-shrink-0">
                      <div className="text-right">
                        <span
                          className={`text-xs sm:text-sm font-extrabold font-mono ${
                            isCredit ? "text-emerald-700" : "text-red-600"
                          }`}
                        >
                          {op.formattedAmount}
                        </span>
                        <span
                          className={`block text-[9px] font-bold ${
                            op.status?.includes("Échoué") || op.status?.includes("Failed")
                              ? "text-red-600"
                              : op.status === "En cours" || op.status === "Pending"
                                ? "text-amber-600"
                                : "text-emerald-800"
                          }`}
                        >
                          {op.status}
                        </span>
                      </div>
                      <span
                        className={`material-symbols-outlined text-slate-400 text-lg transition-transform duration-200 ${
                          isTxOpen ? "rotate-180 text-emerald-700" : ""
                        }`}
                      >
                        expand_more
                      </span>
                    </div>
                  </div>

                  {/* ── Détails ouverts (Seulement si déroulé) ── */}
                  {isTxOpen && (
                    <div className="px-3.5 pb-3.5 pt-2 border-t border-slate-200/70 bg-white flex flex-col gap-2.5 animate-in fade-in duration-150">
                      <div className="text-xs text-slate-700 flex flex-col gap-1.5 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-[11px] font-bold text-slate-500">
                            {lang === "fr" ? "Raison :" : "Details:"}
                          </span>
                          <span className="font-semibold text-slate-900 text-right">{op.subtitle}</span>
                        </div>

                        {op.beneficiaryName && (
                          <div className="flex items-start justify-between gap-2">
                            <span className="text-[11px] font-bold text-slate-500">
                              {lang === "fr" ? "Nom(s) :" : "Name(s):"}
                            </span>
                            <span className="font-semibold text-slate-900 text-right">{op.beneficiaryName}</span>
                          </div>
                        )}

                        {op.paymentChannel && (
                          <div className="flex items-start justify-between gap-2">
                            <span className="text-[11px] font-bold text-slate-500">
                              {lang === "fr" ? "Mode :" : "Method:"}
                            </span>
                            <span className="font-semibold text-emerald-800 text-right">{op.paymentChannel}</span>
                          </div>
                        )}

                        {op.payerPhone && (
                          <div className="flex items-start justify-between gap-2">
                            <span className="text-[11px] font-bold text-slate-500">
                              {op.phoneLabel
                                ? `${op.phoneLabel} :`
                                : lang === "fr"
                                  ? "N° de paiement :"
                                  : "Payment phone:"}
                            </span>
                            <span className="font-mono text-slate-900 text-right">{op.payerPhone}</span>
                          </div>
                        )}

                        <div className="flex items-start justify-between gap-2">
                          <span className="text-[11px] font-bold text-slate-500">
                            {lang === "fr" ? "Date & heure :" : "Date & time:"}
                          </span>
                          <span className="text-slate-900 text-right">{op.date}</span>
                        </div>

                        {op.balanceAfter != null && (
                          <div className="flex items-start justify-between gap-2">
                            <span className="text-[11px] font-bold text-slate-500">
                              {lang === "fr" ? "Nouveau solde :" : "New balance:"}
                            </span>
                            <span className="font-bold text-emerald-900 text-right">
                              {formatXAF(op.balanceAfter)}
                            </span>
                          </div>
                        )}

                        <div className="flex items-start justify-between gap-2 pt-1 border-t border-slate-200/60">
                          <span className="text-[11px] font-bold text-slate-500">
                            {lang === "fr" ? "Réf. transaction :" : "Transaction ref:"}
                          </span>
                          <span className="font-mono text-[11px] text-slate-600 truncate max-w-[200px]">
                            #{op.txRef || op.id}
                          </span>
                        </div>
                      </div>

                      {/* ── Boutons d'actions avec UNIQUEMENT des icônes ── */}
                      <div className="flex items-center justify-end gap-2 pt-1">
                        <WalletReceiptDownloadButton
                          receipt={{
                            id: op.id,
                            direction: op.direction,
                            title: op.title,
                            subtitle: op.subtitle,
                            formattedAmount: op.formattedAmount,
                            fee: op.fee,
                            date: op.date,
                            status: op.status,
                            beneficiaryName: op.beneficiaryName,
                            payerPhone: op.payerPhone,
                            phoneLabel: op.phoneLabel,
                            paymentChannel: op.paymentChannel,
                            txRef: op.txRef,
                            balanceAfter: op.balanceAfter,
                            lang,
                          }}
                        />

                        <button
                          type="button"
                          onClick={handleShareOperation}
                          aria-label={lang === "fr" ? "Partager" : "Share"}
                          title={lang === "fr" ? "Partager" : "Share"}
                          className="w-8 h-8 rounded-xl bg-slate-900 hover:bg-slate-800 text-white flex items-center justify-center transition-all active:scale-95 shadow-xs cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[18px]">share</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {hasMoreThanThree && (
          <div className="pt-2 flex flex-col items-center justify-center">
            <button
              type="button"
              onClick={() => setIsExpanded((prev) => !prev)}
              className="w-10 h-10 rounded-full border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 flex items-center justify-center transition-all active:scale-95 cursor-pointer shadow-2xs"
              title={isExpanded ? "Réduire" : "Voir plus"}
            >
              <span
                className={`material-symbols-outlined text-[22px] transition-transform duration-200 ${
                  isExpanded ? "rotate-180" : ""
                }`}
              >
                keyboard_arrow_down
              </span>
            </button>
            <span className="text-[10px] text-slate-400 font-medium mt-1">
              {isExpanded
                ? lang === "fr"
                  ? "Réduire"
                  : "Show less"
                : lang === "fr"
                  ? "Voir plus"
                  : "See more"}
            </span>
          </div>
        )}

        {olderOperationsCount > 0 && (
          <div className="mt-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/60 text-[11px] text-slate-500 flex items-center gap-2">
            <span className="material-symbols-outlined text-slate-400 text-[16px]">inventory_2</span>
            <span>
              {lang === "fr"
                ? `${olderOperationsCount} opération(s) de plus d'un mois archivée(s) et conservée(s) chez l'administrateur.`
                : `${olderOperationsCount} transaction(s) older than 1 month archived and secured with admin.`}
            </span>
          </div>
        )}
      </div>

      {/* ── Accès rapide Prêt d'Urgence Garanti (en bas de l'historique) ── */}
      <Link
        href="/loans"
        className="bg-gradient-to-r from-amber-50 to-emerald-50 rounded-2xl p-4 border border-amber-200/80 flex items-center justify-between gap-3 hover:shadow-md transition-all"
      >
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center flex-shrink-0">
            <span className="material-symbols-outlined text-[22px]">workspace_premium</span>
          </div>
          <div>
            <p className="text-xs sm:text-sm font-extrabold text-slate-900">
              {lang === "fr" ? "Prêt d'urgence garanti" : "Guaranteed Emergency Loan"}
            </p>
            <p className="text-[11px]">
              {userStars >= 4 ? (
                <span className="text-emerald-800 font-bold">★ 4/5 étoiles · Éligible aux prêts</span>
              ) : (
                <span className="text-slate-500 font-medium">★ 4 étoiles requises</span>
              )}
            </p>
          </div>
        </div>
        <span className="material-symbols-outlined text-slate-400">chevron_right</span>
      </Link>
        </div>
      </div>

      {/* ── MODALE 1 : Recharger mon portefeuille ── */}
      {isTopUpOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100 flex flex-col gap-4">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center">
                  <span className="material-symbols-outlined text-xl">add_card</span>
                </div>
                <div>
                  <h3 className="font-bold text-sm text-slate-900">
                    {lang === "fr" ? "Recharger mon portefeuille" : "Top up my wallet"}
                  </h3>
                  <p className="text-[11px] text-slate-500">Orange Money ou MTN Mobile Money</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsTopUpOpen(false)}
                className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-slate-100 text-slate-500 cursor-pointer"
              >
                <span className="material-symbols-outlined text-xl">close</span>
              </button>
            </div>

            {topUpError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 font-medium">
                {topUpError}
              </div>
            )}
            {topUpMessage && pollingState !== "POLLING" && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 font-medium flex items-center gap-2">
                <span className="material-symbols-outlined text-emerald-700 text-[18px]">check_circle</span>
                <span>{topUpMessage}</span>
              </div>
            )}

            {pollingState === "POLLING" ? (
              <div className="flex flex-col items-center justify-center py-6 px-2 text-center gap-4">
                <div className="relative flex items-center justify-center">
                  <div className="w-16 h-16 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-800 animate-pulse">
                    <span className="material-symbols-outlined text-3xl">phone_iphone</span>
                  </div>
                  <div className="absolute inset-0 rounded-full border-2 border-emerald-500 border-t-transparent animate-spin" />
                </div>

                <div>
                  <h4 className="font-extrabold text-sm text-slate-900">
                    {lang === "fr" ? "Validation requise sur votre téléphone" : "Phone validation required"}
                  </h4>
                  <p className="text-xs text-slate-600 mt-1 max-w-xs leading-relaxed">
                    {lang === "fr"
                      ? `Veuillez composer votre code secret sur votre téléphone (${phone}) pour valider le débit de ${formatXAF(totalDebit)}.`
                      : `Please enter your PIN on your phone (${phone}) to approve ${formatXAF(totalDebit)}.`}
                  </p>
                  <div className="mt-2.5 p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900 text-left">
                    <p className="font-bold flex items-center gap-1 mb-0.5">
                      <span className="material-symbols-outlined text-[15px] text-amber-700">info</span>
                      <span>Invite automatique non reçue sur votre mobile ?</span>
                    </p>
                    <p>
                      {topUpProvider === "ORANGE"
                        ? "Composez le #150*50# sur votre téléphone Orange Money pour valider manuellement la transaction."
                        : "Composez le *126# sur votre téléphone MTN Mobile Money pour valider manuellement la transaction."}
                    </p>
                  </div>
                  <div className="mt-2 p-2.5 bg-red-50 border border-red-300 rounded-xl text-[11px] text-red-800 text-left flex items-start gap-1.5">
                    <span className="material-symbols-outlined text-[16px] text-red-600 flex-shrink-0 mt-0.5">warning</span>
                    <p className="font-bold leading-snug">
                      {lang === "fr"
                        ? "Important : Veuillez attendre la confirmation du paiement sur cet écran avant de quitter cette page."
                        : "Important: Please wait for payment confirmation on this screen before leaving this page."}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold">
                  <span className="material-symbols-outlined text-[16px] animate-spin">sync</span>
                  <span>
                    {lang === "fr" ? `Vérification automatique (${pollingSecondsLeft}s)` : `Checking status (${pollingSecondsLeft}s)`}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setPollingTransId(null);
                    setPollingState("IDLE");
                  }}
                  className="text-xs text-slate-500 hover:text-slate-800 underline font-medium mt-2 cursor-pointer"
                >
                  {lang === "fr" ? "Annuler l'attente" : "Cancel waiting"}
                </button>
              </div>
            ) : pollingState === "SUCCESS" ? (
              <div className="flex flex-col items-center justify-center py-6 px-2 text-center gap-3">
                <div className="w-14 h-14 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center">
                  <span className="material-symbols-outlined text-3xl">check_circle</span>
                </div>
                <h4 className="font-extrabold text-base text-slate-900">
                  {lang === "fr" ? "Recharge réussie !" : "Top-up successful!"}
                </h4>
                <p className="text-xs text-slate-600">
                  {topUpMessage || (lang === "fr" ? "Votre portefeuille a été crédité avec succès." : "Your wallet has been credited.")}
                </p>
              </div>
            ) : (
              <form onSubmit={handleTopUp} className="flex flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-bold text-slate-700">Montant à recharger :</label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {[5000, 10000, 25000, 50000].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setTopUpAmountInput(String(amt))}
                        className={`py-1.5 px-2 rounded-xl text-xs font-bold transition-all cursor-pointer border ${
                          topUpAmount === amt
                            ? "bg-emerald-700 text-white border-emerald-700"
                            : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                        }`}
                      >
                        {amt.toLocaleString("fr-FR")} F
                      </button>
                    ))}
                  </div>
                  <div className="relative mt-1">
                    <input
                      type="text"
                      inputMode="numeric"
                      value={topUpAmountInput}
                      onChange={(e) => {
                        const clean = e.target.value.replace(/\D/g, "").replace(/^0+/, "");
                        setTopUpAmountInput(clean);
                      }}
                      placeholder="Montant (ex: 5000)"
                      className="w-full bg-white border-2 border-emerald-600 focus:border-emerald-700 focus:ring-2 focus:ring-emerald-600/25 focus:outline-none rounded-xl px-3 py-2.5 text-sm font-bold text-slate-900"
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-emerald-700">
                      FCFA
                    </span>
                  </div>
                  <p className="text-[10px] text-slate-500 mt-0.5">
                    {lang === "fr"
                      ? `Min : ${(withdrawalLimits.minTopupAmount ?? 500).toLocaleString("fr-FR")} FCFA · Max par recharge : ${(withdrawalLimits.maxTopupAmount ?? 500000).toLocaleString("fr-FR")} FCFA · Solde cumulable sans limite`
                      : `Min: ${(withdrawalLimits.minTopupAmount ?? 500).toLocaleString("en-US")} FCFA · Max per top-up: ${(withdrawalLimits.maxTopupAmount ?? 500000).toLocaleString("en-US")} FCFA · Unlimited balance accumulation`}
                  </p>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-bold text-slate-700">Numéro MTN / Orange Money :</label>
                  <input
                    type="tel"
                    inputMode="tel"
                    maxLength={9}
                    value={phone}
                    onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 9))}
                    placeholder={lang === "fr" ? "ex: 677123456" : "e.g. 677123456"}
                    className="w-full bg-white border-2 border-emerald-600 focus:border-emerald-700 focus:ring-2 focus:ring-emerald-600/25 focus:outline-none rounded-xl px-3 py-2.5 text-sm font-bold text-slate-900"
                  />
                  <OperatorBadge operator={topUpOperatorInfo} lang={lang} className="mt-1" />
                  {isTopUpOperatorSuspended && (
                    <div className="mt-1.5 p-2.5 rounded-xl bg-red-50 border-2 border-red-400 text-xs text-red-800 font-semibold flex items-start gap-2">
                      <span className="material-symbols-outlined text-red-600 text-[18px] flex-shrink-0">warning</span>
                      <span>{topUpSuspendedReason}</span>
                    </div>
                  )}
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-2xl flex flex-col gap-1.5 text-xs">
                  <div className="flex justify-between text-slate-600">
                    <span>Montant crédité :</span>
                    <span className="font-bold text-slate-900">{formatXAF(topUpAmount)}</span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>Frais ({initialFeePercentage}%) :</span>
                    <span className="font-bold text-slate-900">{formatXAF(calculatedFee)}</span>
                  </div>
                  <div className="pt-1 border-t border-slate-200 flex justify-between font-extrabold text-sm text-emerald-950">
                    <span>Total prélevé :</span>
                    <span className="text-emerald-800">{formatXAF(totalDebit)}</span>
                  </div>
                  <p className="text-[10px] text-slate-500 mt-0.5">
                    {isPrivateMember
                      ? "Frais de 5,1% appliqués uniquement sur tout argent qui entre (dépôts/cotisations). 0% de frais sur les retraits."
                      : "Frais de 3,1% appliqués uniquement sur tout argent qui entre (dépôts/cotisations). 0% de frais sur les retraits."}
                  </p>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setIsTopUpOpen(false)}
                    className="flex-1 py-1.5 px-3 rounded-xl border border-slate-200 text-slate-700 font-bold text-xs cursor-pointer hover:bg-slate-50 transition-colors"
                  >
                    Annuler
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmitting || isTopUpOperatorSuspended || topUpAmount < 500 || phone.length < 9}
                    className="flex-1 py-1.5 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:bg-slate-400 flex items-center justify-center gap-1.5 transition-all active:scale-95"
                  >
                    {isSubmitting ? (
                      <LoadingSpinner />
                    ) : isTopUpOperatorSuspended ? (
                      <span>Dépôts {topUpProvider === "ORANGE" ? "Orange" : "MTN"} suspendus</span>
                    ) : topUpAmount < 500 ? (
                      <span>Montant min. 500 FCFA</span>
                    ) : (
                      <span>Payer {formatXAF(totalDebit)}</span>
                    )}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* ── MODALE 2 : Retirer vers MTN Mobile Money ou Orange Money (Sécurisé PIN + Whitelist + Validation Admin) ── */}
      {isWithdrawOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100 flex flex-col gap-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center">
                  <span className="material-symbols-outlined text-xl">payments</span>
                </div>
                <div>
                  <h3 className="font-bold text-sm text-slate-900">
                    {lang === "fr" ? "Retirer vers MTN ou Orange Money" : "Withdraw to MTN or Orange Money"}
                  </h3>
                  <p className="text-[11px] text-emerald-700 font-semibold">
                    {lang === "fr" ? "0% de frais sur les retraits · Virement direct" : "0% withdrawal fees"}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsWithdrawOpen(false)}
                className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-slate-100 text-slate-500 cursor-pointer"
              >
                <span className="material-symbols-outlined text-xl">close</span>
              </button>
            </div>

            {withdrawalLockRemainingHours > 0 ? (
              <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-900 flex flex-col gap-2">
                <p className="font-bold flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-red-600 text-[18px]">lock_clock</span>
                  Verrouillage de sécurité 48h actif
                </p>
                <p>
                  Suite à un changement récent de numéro de téléphone, les retraits sont temporairement bloqués pendant encore{" "}
                  <strong>{withdrawalLockRemainingHours} heure(s)</strong> pour protéger vos fonds.
                </p>
              </div>
            ) : !hasPin ? (
              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex flex-col gap-3">
                <p className="font-bold">Code PIN à 4 chiffres requis</p>
                <p>
                  {lang === "fr"
                    ? "Pour la sécurité de vos fonds, vous devez définir un code PIN à 4 chiffres avant d'effectuer un retrait vers MTN Mobile Money ou Orange Money."
                    : "For the security of your funds, you must set a 4-digit PIN code before making a withdrawal to MTN Mobile Money or Orange Money."}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setIsWithdrawOpen(false);
                    setIsPinOpen(true);
                  }}
                  className="py-2.5 px-4 rounded-xl bg-amber-700 text-white font-bold text-xs cursor-pointer"
                >
                  Configurer mon code PIN maintenant
                </button>
              </div>
            ) : approvedMethods.length === 0 ? (
              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex flex-col gap-3">
                <p className="font-bold">Aucun numéro de retrait validé par l&apos;Admin</p>
                {disbursementMethods.some((m) => m.status === "PENDING") ? (
                  <div className="p-2.5 bg-amber-100/70 border border-amber-300 rounded-xl text-[11px] text-amber-950">
                    <p className="font-semibold flex items-center gap-1 mb-1">
                      <span className="material-symbols-outlined text-[16px] text-amber-800">hourglass_top</span>
                      Numéro(s) en cours de validation :
                    </p>
                    {disbursementMethods
                      .filter((m) => m.status === "PENDING")
                      .map((m) => (
                        <p key={m.id} className="text-slate-800">
                          • {m.provider} {m.phone} ({m.accountName}) — en attente d&apos;approbation par l&apos;administration DIVA Asso.
                        </p>
                      ))}
                  </div>
                ) : (
                  <p>
                    Enregistrez votre numéro MTN Mobile Money ou Orange Money avec son nom officiel dans votre profil. Une fois vérifié et validé par l&apos;administration DIVA Asso, vous pourrez effectuer vos retraits.
                  </p>
                )}
                <Link
                  href="/profile"
                  className="py-2.5 px-4 rounded-xl bg-emerald-700 text-white font-bold text-xs text-center"
                >
                  Gérer mes numéros de retrait
                </Link>
              </div>
            ) : (
              <form onSubmit={handleWithdraw} className="flex flex-col gap-4">
                {withdrawError && (
                  <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 font-medium">
                    {withdrawError}
                  </div>
                )}
                {withdrawSuccess && (
                  <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 font-medium">
                    {withdrawSuccess}
                  </div>
                )}

                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-bold text-slate-700">
                    Numéro de retrait validé (Whitelist DIVA) :
                  </label>
                  <div className="flex flex-col gap-2">
                    {approvedMethods.map((m) => {
                      const isMethodSuspended =
                        (m.provider === "ORANGE" && (operatorSuspension.isOrangeSuspended || operatorSuspension.orangeCashOutEnabled === false)) ||
                        (m.provider === "MTN" && (operatorSuspension.isMtnSuspended || operatorSuspension.mtnCashOutEnabled === false));
                      return (
                        <label
                          key={m.id}
                          className={`flex items-center justify-between p-3 rounded-xl border transition-all ${
                            isMethodSuspended
                              ? "border-red-300 bg-red-50/70 opacity-80 cursor-not-allowed"
                              : selectedMethodId === m.id
                                ? "border-emerald-600 bg-emerald-50/70 cursor-pointer shadow-xs"
                                : "border-slate-200 cursor-pointer hover:border-slate-300"
                          }`}
                        >
                          <div className="flex items-center gap-2.5">
                            <input
                              type="radio"
                              name="withdraw-method"
                              checked={selectedMethodId === m.id}
                              onChange={() => !isMethodSuspended && setSelectedMethodId(m.id)}
                              disabled={isMethodSuspended}
                              className="accent-emerald-700"
                            />
                            <div>
                              <p className="text-xs font-bold text-slate-900">
                                {m.provider} · {m.phone}
                              </p>
                              <p className="text-[11px] text-slate-500">{m.accountName}</p>
                            </div>
                          </div>
                          {isMethodSuspended ? (
                            <span className="px-2 py-0.5 rounded-full bg-red-100 border border-red-300 text-red-700 text-[10px] font-bold">
                              Retraits indisponibles
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                              Validé
                            </span>
                          )}
                        </label>
                      );
                    })}
                  </div>
                  {isWithdrawOperatorSuspended && (
                    <div className="mt-1 p-2.5 rounded-xl bg-red-50 border-2 border-red-400 text-xs text-red-800 font-semibold flex items-start gap-2">
                      <span className="material-symbols-outlined text-red-600 text-[18px] flex-shrink-0">block</span>
                      <span>
                        {withdrawSuspendedReason}
                        {approvedMethods.length > 1
                          ? " Sélectionnez un autre numéro validé ci-dessus pour continuer."
                          : ""}
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-bold text-slate-700">
                    Montant à retirer (Solde : {formatXAF(balance)}) :
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={withdrawAmountInput}
                    onChange={(e) => {
                      const clean = e.target.value.replace(/\D/g, "").replace(/^0+/, "");
                      setWithdrawAmountInput(clean);
                    }}
                    placeholder="Montant à retirer"
                    className="w-full bg-white border-2 border-emerald-600 focus:border-emerald-700 focus:ring-2 focus:ring-emerald-600/25 focus:outline-none rounded-xl px-3.5 py-2.5 text-sm font-bold text-slate-900"
                  />
                  <p className="text-[11px] font-semibold text-slate-600">
                    Min : <strong className="text-slate-900">{formatXAF(withdrawalLimits.minAmount)}</strong> · Max autorisé :{" "}
                    <strong className="text-emerald-800">{formatXAF(withdrawalLimits.maxAmount)}</strong>
                  </p>
                  {balance < withdrawalLimits.minAmount && (
                    <p className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                      Solde disponible insuffisant pour effectuer un retrait.
                    </p>
                  )}
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-bold text-slate-700">Code PIN de sécurité (4 chiffres) :</label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    value={withdrawPin}
                    onChange={(e) => setWithdrawPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
                    placeholder="••••"
                    className="w-full bg-white border-2 border-emerald-600 focus:border-emerald-700 focus:ring-2 focus:ring-emerald-600/25 focus:outline-none rounded-xl px-3.5 py-2.5 text-center text-lg font-mono tracking-[0.5em] font-extrabold text-slate-900"
                  />
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setIsWithdrawOpen(false)}
                    className="flex-1 py-1.5 px-3 rounded-xl border border-slate-200 text-slate-700 font-bold text-xs cursor-pointer hover:bg-slate-50 transition-colors"
                  >
                    Annuler
                  </button>
                  <button
                    type="submit"
                    disabled={withdrawing || isWithdrawOperatorSuspended || balance < withdrawalLimits.minAmount}
                    className="flex-1 py-1.5 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:bg-slate-400 flex items-center justify-center gap-1.5 transition-all active:scale-95"
                  >
                    {withdrawing ? (
                      <LoadingSpinner />
                    ) : isWithdrawOperatorSuspended ? (
                      <span>Retraits {selectedWithdrawMethod?.provider === "ORANGE" ? "Orange" : "MTN"} indisponibles</span>
                    ) : balance < withdrawalLimits.minAmount ? (
                      <span>Solde insuffisant</span>
                    ) : (
                      <span>Confirmer le retrait</span>
                    )}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* ── MODALE 3 : Configurer / Modifier le Code PIN 4 chiffres ── */}
      {isPinOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-3xl max-w-sm w-full p-6 shadow-2xl border border-slate-100 flex flex-col gap-4">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <h3 className="font-bold text-sm text-slate-900">
                {hasPin ? "Modifier mon code PIN de retrait" : "Créer mon code PIN (4 chiffres)"}
              </h3>
              <button
                type="button"
                onClick={() => setIsPinOpen(false)}
                className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-slate-100 text-slate-500 cursor-pointer"
              >
                <span className="material-symbols-outlined text-xl">close</span>
              </button>
            </div>

            {pinError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 font-medium">
                {pinError}
              </div>
            )}
            {pinSuccess && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 font-medium">
                {pinSuccess}
              </div>
            )}

            {pinResetStatus === "APPROVED" && (
              <div className="p-3 bg-emerald-50 border border-emerald-300 rounded-xl text-xs text-emerald-900 font-medium flex items-start gap-2">
                <span className="material-symbols-outlined text-[18px] text-emerald-700 shrink-0">verified_user</span>
                <span>Votre réinitialisation a été approuvée par l&apos;administrateur ! Vous pouvez définir votre nouveau code PIN sans saisir l&apos;ancien.</span>
              </div>
            )}
            {pinResetStatus === "REQUESTED" && (
              <div className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-xs text-amber-900 font-medium flex items-start gap-2">
                <span className="material-symbols-outlined text-[18px] text-amber-700 shrink-0">hourglass_top</span>
                <span>Votre demande de réinitialisation est en attente de validation par l&apos;administrateur.</span>
              </div>
            )}

            <form onSubmit={handleSavePin} className="flex flex-col gap-3">
              {hasPin && pinResetStatus !== "APPROVED" && (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-slate-700">Code PIN actuel</label>
                    <button
                      type="button"
                      disabled={requestingReset || pinResetStatus === "REQUESTED"}
                      onClick={handleRequestPinReset}
                      className="text-[11px] text-emerald-700 hover:text-emerald-900 font-bold underline cursor-pointer disabled:opacity-50"
                    >
                      {pinResetStatus === "REQUESTED"
                        ? "En attente admin..."
                        : requestingReset
                        ? "Envoi..."
                        : "Code PIN oublié ?"}
                    </button>
                  </div>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    value={currentPin}
                    onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
                    placeholder="••••"
                    className="w-full bg-white border-2 border-emerald-600 focus:border-emerald-700 focus:ring-2 focus:ring-emerald-600/25 focus:outline-none rounded-xl px-3 py-2 text-center font-mono tracking-[0.5em] text-base font-bold"
                  />
                </div>
              )}
              <div className="flex flex-col gap-1">
                <label className="text-xs font-bold text-slate-700">Nouveau code PIN (4 chiffres)</label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  required
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
                  placeholder="••••"
                  className="w-full bg-white border-2 border-emerald-600 focus:border-emerald-700 focus:ring-2 focus:ring-emerald-600/25 focus:outline-none rounded-xl px-3 py-2 text-center font-mono tracking-[0.5em] text-base font-bold"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs font-bold text-slate-700">Confirmer le code PIN</label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  required
                  value={confirmPin}
                  onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
                  placeholder="••••"
                  className="w-full bg-white border-2 border-emerald-600 focus:border-emerald-700 focus:ring-2 focus:ring-emerald-600/25 focus:outline-none rounded-xl px-3 py-2 text-center font-mono tracking-[0.5em] text-base font-bold"
                />
              </div>
              <button
                type="submit"
                disabled={savingPin}
                className="mt-2 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs cursor-pointer disabled:opacity-50"
              >
                {savingPin ? "Enregistrement..." : "Enregistrer mon PIN"}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL DE TRANSFERT PORTEFEUILLE À PORTEFEUILLE ── */}
      {isTransferOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
          onClick={() => setIsTransferOpen(false)}
        >
          <div
            className="bg-white rounded-3xl w-full max-w-md p-6 shadow-2xl border border-slate-100 relative max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center">
                  <span className="material-symbols-outlined text-[22px]">swap_horiz</span>
                </div>
                <div>
                  <h2 className="text-base font-extrabold text-slate-900">
                    {lang === "fr" ? "Transférer de l'argent" : "Wallet Transfer"}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {lang === "fr" ? "De portefeuille à portefeuille (0% de frais)" : "Wallet to wallet (0% fee)"}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsTransferOpen(false)}
                className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 hover:bg-slate-200 flex items-center justify-center cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            <form onSubmit={handleTransferSubmit} className="flex flex-col gap-3.5">
              {/* Étape 1 : Recherche par code personnel */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-bold text-slate-700">
                  {lang === "fr" ? "Code personnel (matricule) du destinataire" : "Recipient personal code"}
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={recipientCode}
                    onChange={(e) => {
                      setRecipientCode(e.target.value.toUpperCase());
                      setRecipientPreview(null);
                      setLookupError(null);
                    }}
                    placeholder="Ex: DIVA-1234"
                    className="flex-1 bg-white border-2 border-emerald-600 focus:border-emerald-700 focus:outline-none rounded-xl px-3 py-2 text-sm font-mono font-bold uppercase text-slate-900"
                  />
                  <button
                    type="button"
                    onClick={handleLookupRecipient}
                    disabled={lookingUpRecipient || recipientCode.trim().length < 3}
                    className="px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    {lookingUpRecipient ? "..." : lang === "fr" ? "Vérifier" : "Verify"}
                  </button>
                </div>
                {lookupError && (
                  <p className="text-xs text-red-600 font-semibold">{lookupError}</p>
                )}
              </div>

              {/* Aperçu vérifié du destinataire */}
              {recipientPreview && (
                <div className="rounded-2xl border-2 border-emerald-300 bg-emerald-50/70 p-3 flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-emerald-700 text-white font-bold text-sm flex items-center justify-center flex-shrink-0">
                    {recipientPreview.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                      {lang === "fr" ? "Destinataire vérifié — Confirmez le nom :" : "Verified recipient — Confirm name:"}
                    </p>
                    <p className="text-sm font-extrabold text-emerald-950 truncate">
                      {recipientPreview.name}
                    </p>
                    <p className="text-xs font-mono text-emerald-800">
                      {recipientPreview.memberCode}
                    </p>
                  </div>
                  <span className="material-symbols-outlined text-emerald-700 text-[22px]">
                    verified
                  </span>
                </div>
              )}

              {/* Étape 2 : Montant + note + PIN */}
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-slate-700">
                    {lang === "fr" ? "Montant à transférer (FCFA)" : "Transfer amount (XAF)"}
                  </label>
                  <span className="text-[11px] font-semibold text-slate-500">
                    {lang === "fr" ? `Solde : ${formatXAF(balance)}` : `Balance: ${formatXAF(balance)}`}
                  </span>
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  value={transferAmountInput}
                  onChange={(e) => setTransferAmountInput(e.target.value.replace(/\D/g, ""))}
                  placeholder="2500"
                  className="w-full bg-white border-2 border-emerald-600 focus:border-emerald-700 focus:outline-none rounded-xl px-3 py-2 text-base font-extrabold text-slate-900"
                />
                {transferAmount > balance && (
                  <p className="text-xs text-red-600 font-semibold">
                    {lang === "fr" ? "Solde insuffisant pour ce montant." : "Insufficient balance for this amount."}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1">
                <label className="text-xs font-bold text-slate-700">
                  {lang === "fr" ? "Motif (optionnel)" : "Note (optional)"}
                </label>
                <input
                  type="text"
                  maxLength={120}
                  value={transferNote}
                  onChange={(e) => setTransferNote(e.target.value)}
                  placeholder={lang === "fr" ? "Ex: Part de cotisation" : "Ex: Contribution share"}
                  className="w-full bg-white border border-slate-300 focus:border-emerald-600 focus:outline-none rounded-xl px-3 py-2 text-xs text-slate-900"
                />
              </div>

              {hasPin && (
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-bold text-slate-700">
                    {lang === "fr" ? "Code PIN à 4 chiffres" : "4-digit Wallet PIN"}
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    required
                    value={transferPin}
                    onChange={(e) => setTransferPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
                    placeholder="••••"
                    className="w-full bg-white border-2 border-emerald-600 focus:border-emerald-700 focus:outline-none rounded-xl px-3 py-2 text-center font-mono tracking-[0.5em] text-base font-bold"
                  />
                </div>
              )}

              {transferError && (
                <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs font-semibold text-red-700">
                  {transferError}
                </div>
              )}
              {transferSuccess && (
                <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs font-semibold text-emerald-800">
                  {transferSuccess}
                </div>
              )}

              <button
                type="submit"
                disabled={
                  transferring ||
                  !recipientPreview ||
                  transferAmount < 100 ||
                  transferAmount > balance
                }
                className="mt-1 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold text-sm cursor-pointer disabled:opacity-50 transition-all"
              >
                {transferring
                  ? lang === "fr"
                    ? "Transfert en cours..."
                    : "Sending transfer..."
                  : lang === "fr"
                    ? `Confirmer le transfert (${formatXAF(transferAmount)})`
                    : `Confirm transfer (${formatXAF(transferAmount)})`}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
