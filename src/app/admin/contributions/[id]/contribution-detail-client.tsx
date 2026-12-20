"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { translate, type Lang } from "@/lib/i18n/translations";
import { getCycleDateForRound } from "@/lib/tontine-engine";
import type { TontineType } from "@/generated/prisma/enums";
import { NotificationsTab } from "./notifications-tab";
import { ActivityTab } from "./activity-tab";
import { LoadingSpinner } from "@/components/loading-spinner";
import { MemberArchivesToggle } from "@/components/admin/member-archives-toggle";
import { formatXAF } from "@/lib/format-currency";
import { sessionStatusKey } from "@/lib/session-status-label";
import { CONTRIBUTION_STATUS_KEY } from "@/lib/contribution-status-label";
import { FINE_STATUS_KEY } from "@/lib/fine-status-label";
import { PAYOUT_CLAIM_STATUS_KEY } from "@/lib/payout-claim-status-label";
import { TONTINE_TYPE_LABELS } from "@/lib/tontine-labels";
import { detectMobileMoneyProvider } from "@/lib/mobile-money-provider";

interface MembershipRequest {
  id: string;
  joinedAt: string;
  user: { id: string; name: string; avatar: string | null; image: string | null };
  tontineSession: { id: string; title: string | null; type: string; status: string };
  kycVerification: {
    documentType: string;
    matchConfidence: number | null;
    documentImageUrl: string | null;
    verifiedAt: string | null;
  } | null;
}

interface AdminSlot {
  id: string;
  membershipId: string;
  userId: string;
  beneficiaryName: string;
  name: string;
  memberCode: string | null;
  avatar: string | null;
  stars?: number;
  hasPhone: boolean;
  phone?: string | null;
  officialPosition: number | null;
  ballDrawn: number | null;
  paidThisCycle: boolean;
  nextUnpaidDueDate?: string | null;
  nextUnpaidRound?: number | null;
  overdueRoundsCount?: number;
  isOverdue?: boolean;
  unpaidFineAmount?: number;
  hasPendingProof?: boolean;
  hasReceivedPayout?: boolean;
  payoutStatus?: "NONE" | "DETAILS_SUBMITTED" | "RELEASED" | "CONFIRMED";
  payoutId?: string | null;
}

interface AdminSession {
  id: string;
  title: string | null;
  description: string | null;
  type: string;
  status: string;
  amount: number;
  fee: number;
  validatedMembersCount?: number;
  fineAmountPerPeriod: number | null;
  fineIntervalHours: number | null;
  limitTime: string;
  startDate: string;
  drawDate: string | null;
  maxSlots: number | null;
  isPaused: boolean;
  lockedAt: string | null;
  registeredSlots: number;
  activeRound?: number;
  activeDueDate?: string;
  slots: AdminSlot[];
}

interface Ledger {
  totalFees: number;
  totalUnpaidFines: number;
  feeSplit: { president: number; winner: number } | null;
}

interface PayoutClaim {
  id: string;
  status: "DETAILS_SUBMITTED" | "RELEASED" | "CONFIRMED";
  dueDate?: string;
  membershipSlotId?: string;
  beneficiaryName: string;
  memberName: string;
  payoutPhone: string;
  payoutAccountName: string;
  payoutMtnPhone?: string | null;
  payoutMtnName?: string | null;
  payoutOrangePhone?: string | null;
  payoutOrangeName?: string | null;
  pot?: number | null;
  deducted?: number;
  netPayout: number | null;
  expectedTotalPot?: number;
  fapshiTransId?: string | null;
  detailsSubmittedAt: string;
  releasedAt: string | null;
  memberConfirmedAt: string | null;
  confirmedByAdmin: boolean;
  walletCredits?: Array<{
    id: string;
    amount: number;
    stage: string | null;
    description: string | null;
    createdAt: string;
  }>;
}

interface Transaction {
  id: string;
  beneficiaryName: string;
  memberName: string;
  memberUserId?: string;
  paidByName: string | null;
  amount: number;
  status: string;
  dueDate: string;
  paidAt: string | null;
  transRef: string;
  membershipSlotId?: string;
  proofImageUrl?: string | null;
  proofImageUrls?: string[];
  proofUploadedAt?: string | null;
  payerPhone?: string | null;
}

interface FineRow {
  id: string;
  beneficiaryName: string;
  memberName: string;
  amount: number;
  status: string;
  dueDate: string;
  indemnityPaid?: boolean;
  indemnityPct?: number | null;
  indemnityAmount?: number | null;
  indemnityRecipientName?: string | null;
  indemnityDistributedAt?: string | null;
}

const TABS = ["overview", "members", "payments", "foodTurn", "fines", "notifications", "activity"] as const;
type Tab = (typeof TABS)[number];

export function ContributionDetailClient({ tontineSessionId, lang }: { tontineSessionId: string; lang: Lang }) {
  const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string>) => translate(lang, key, vars);
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<Tab>("overview");
  const [session, setSession] = useState<AdminSession | null>(null);
  const [order, setOrder] = useState<AdminSlot[]>([]);
  const [assignedSlots, setAssignedSlots] = useState<(AdminSlot | null)[]>([]);
  const [placeFilterQuery, setPlaceFilterQuery] = useState("");
  const [modalPlaceIndex, setModalPlaceIndex] = useState<number | null>(null);
  const [modalSearchQuery, setModalSearchQuery] = useState("");
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [payoutClaims, setPayoutClaims] = useState<PayoutClaim[]>([]);
  const [reviewingClaimId, setReviewingClaimId] = useState<string | null>(null);
  const [payoutChannel, setPayoutChannel] = useState<"FAPSHI" | "DIRECT">("DIRECT");
  const [directPayoutChannel, setDirectPayoutChannel] = useState<"FAPSHI" | "DIRECT">("DIRECT");
  const [payoutResult, setPayoutResult] = useState<string | null>(null);
  const [payoutError, setPayoutError] = useState<string | null>(null);
  const [payoutPreview, setPayoutPreview] = useState<{
    pot: number;
    deducted: number;
    netPayout: number;
    beneficiaryName: string;
    memberName: string;
    payoutPhone: string;
    payoutAccountName: string;
    payoutMtnPhone?: string | null;
    payoutMtnName?: string | null;
    payoutOrangePhone?: string | null;
    payoutOrangeName?: string | null;
  } | null>(null);
  const [selectedPayoutOperator, setSelectedPayoutOperator] = useState<"MTN" | "ORANGE">("MTN");
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [confirmingOverrideId, setConfirmingOverrideId] = useState<string | null>(null);
  const [directPayoutSlotId, setDirectPayoutSlotId] = useState<string>("");
  const [directPayoutName, setDirectPayoutName] = useState<string>("");
  const [directPayoutPhone, setDirectPayoutPhone] = useState<string>("");
  const [directPayoutAmount, setDirectPayoutAmount] = useState<string>("");
  const [directPayoutLoading, setDirectPayoutLoading] = useState(false);
  const [directPayoutResult, setDirectPayoutResult] = useState<string | null>(null);
  const [directPayoutError, setDirectPayoutError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  function handleCopy(text: string, key: string, e?: React.MouseEvent) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => {
      setCopiedKey((cur) => (cur === key ? null : cur));
    }, 2000);
  }

  function handleFillIntoDirectPayout(c: PayoutClaim, operator?: "MTN" | "ORANGE") {
    setActiveTab("foodTurn");
    if (c.membershipSlotId) {
      setDirectPayoutSlotId(c.membershipSlotId);
    } else {
      const found = session?.slots.find((s) => s.beneficiaryName === c.beneficiaryName || s.name === c.memberName);
      if (found) setDirectPayoutSlotId(found.id);
    }

    const useOrange = operator === "ORANGE" || (!operator && c.payoutOrangePhone && !c.payoutMtnPhone);
    const chosenName = useOrange
      ? (c.payoutOrangeName || c.payoutAccountName || c.beneficiaryName)
      : (c.payoutMtnName || c.payoutAccountName || c.beneficiaryName);
    const rawChosenPhone = useOrange
      ? (c.payoutOrangePhone || c.payoutPhone || "")
      : (c.payoutMtnPhone || c.payoutPhone || "");
    const cleanDigits = rawChosenPhone.replace(/\D/g, "").slice(-9);

    setDirectPayoutName(chosenName);
    setDirectPayoutPhone(cleanDigits);
    if (c.netPayout) {
      setDirectPayoutAmount(String(c.netPayout));
    } else {
      const pot = (session?.amount ?? 0) * (session?.slots.length ?? 1);
      setDirectPayoutAmount(String(pot));
    }
    setDirectPayoutError(null);
    setDirectPayoutResult(null);

    setTimeout(() => {
      const formEl = document.getElementById("direct-payout-form-container");
      if (formEl) {
        formEl.scrollIntoView({ behavior: "smooth", block: "center" });
        formEl.classList.add("ring-4", "ring-emerald-500/40");
        setTimeout(() => formEl.classList.remove("ring-4", "ring-emerald-500/40"), 2500);
      }
    }, 100);
  }
  const [publishing, setPublishing] = useState(false);
  const [startingDraw, setStartingDraw] = useState(false);
  const [userQuery, setUserQuery] = useState("");
  const [userResults, setUserResults] = useState<
    { id: string; name: string; email: string; phone?: string | null; memberCode?: string | null }[]
  >([]);
  const [selectedUser, setSelectedUser] = useState<{ id: string; name: string } | null>(null);
  const [addSlotCount, setAddSlotCount] = useState(1);
  const [addNames, setAddNames] = useState<string[]>([""]);
  const [addingMember, setAddingMember] = useState(false);
  const [addMemberResult, setAddMemberResult] = useState<string | null>(null);
  const [addMemberIsError, setAddMemberIsError] = useState(false);
  const [membershipQueue, setMembershipQueue] = useState<MembershipRequest[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [fines, setFines] = useState<FineRow[]>([]);

  const [showEditModal, setShowEditModal] = useState(false);
  const [editFields, setEditFields] = useState<{
    title: string;
    description: string;
    amount: string;
    fee: string;
    fineAmountPerPeriod: string;
    fineIntervalHours: string;
    startDate: string;
    drawDate: string;
    limitTime: string;
    maxSlots: string;
    status: string;
    validatedMembersCount: string;
  } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [pausing, setPausing] = useState(false);
  const [locking, setLocking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [showSettingsAccordion, setShowSettingsAccordion] = useState(false);
  const [showPayoutOrderAccordion, setShowPayoutOrderAccordion] = useState(false);

  const [showRelaunchModal, setShowRelaunchModal] = useState(false);
  const [relaunchFields, setRelaunchFields] = useState<{
    startDate: string;
    drawDate: string;
    amount: string;
    fee: string;
    maxSlots: string;
  }>({
    startDate: "",
    drawDate: "",
    amount: "",
    fee: "",
    maxSlots: "",
  });
  const [relaunching, setRelaunching] = useState(false);
  const [relaunchError, setRelaunchError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);

  // Slot Transfer State
  const [transferModalSlot, setTransferModalSlot] = useState<AdminSlot | null>(null);
  const [transferSelectedSlotIds, setTransferSelectedSlotIds] = useState<string[]>([]);
  const [transferTargetEmail, setTransferTargetEmail] = useState("");
  const [transferCustomNames, setTransferCustomNames] = useState<Record<string, string>>({});
  const [transferSearchingUser, setTransferSearchingUser] = useState(false);
  const [transferUserResults, setTransferUserResults] = useState<{ id: string; name: string; email: string; avatar?: string | null }[]>([]);
  const [transferSelectedUser, setTransferSelectedUser] = useState<{ id: string; name: string; email: string } | null>(null);
  const [transferSubmitting, setTransferSubmitting] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [transferSuccess, setTransferSuccess] = useState<string | null>(null);

  function openTransferModal(slot: AdminSlot) {
    setTransferModalSlot(slot);
    setTransferSelectedSlotIds([slot.id]);
    setTransferTargetEmail("");
    setTransferSelectedUser(null);
    setTransferUserResults([]);
    setTransferError(null);
    setTransferSuccess(null);
    setTransferCustomNames({ [slot.id]: slot.beneficiaryName });
  }

  useEffect(() => {
    if (!transferTargetEmail.trim() || transferSelectedUser) {
      const clearTimer = setTimeout(() => setTransferUserResults([]), 0);
      return () => clearTimeout(clearTimer);
    }
    const timer = setTimeout(async () => {
      setTransferSearchingUser(true);
      try {
        const res = await fetch(`/api/admin/users/search?q=${encodeURIComponent(transferTargetEmail.trim())}`);
        const data = await res.json().catch(() => ({}));
        setTransferUserResults(data.users || []);
      } catch (e) {
        console.error("Transfer user search failed:", e);
      } finally {
        setTransferSearchingUser(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [transferTargetEmail, transferSelectedUser]);

  async function handleConfirmTransfer() {
    if (!transferTargetEmail.trim()) {
      setTransferError(lang === "fr" ? "Veuillez entrer l'email du nouveau compte." : "Please enter the target user email.");
      return;
    }
    if (transferSelectedSlotIds.length === 0) {
      setTransferError(lang === "fr" ? "Veuillez sélectionner au moins une part." : "Please select at least one slot.");
      return;
    }
    setTransferSubmitting(true);
    setTransferError(null);
    try {
      const res = await fetch(`/api/admin/sessions/${tontineSessionId}/transfer-slots`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slotIds: transferSelectedSlotIds,
          targetEmail: transferTargetEmail.trim(),
          newBeneficiaryNames: transferCustomNames,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setTransferError(data.error || (lang === "fr" ? "Échec du transfert." : "Transfer failed."));
      } else {
        setTransferSuccess(data.message || (lang === "fr" ? "Transfert effectué avec succès !" : "Transfer completed successfully!"));
        await refreshSession();
        setTimeout(() => {
          setTransferModalSlot(null);
          setTransferSuccess(null);
        }, 1800);
      }
    } catch (err) {
      console.error("Transfer error:", err);
      setTransferError(lang === "fr" ? "Erreur réseau. Veuillez réessayer." : "Network error. Please try again.");
    } finally {
      setTransferSubmitting(false);
    }
  }

  function buildInitialAssignedSlots(slots: AdminSlot[]): (AdminSlot | null)[] {
    const hasOfficial = slots.some((s) => s.officialPosition !== null);
    if (hasOfficial) {
      const arr: (AdminSlot | null)[] = Array(slots.length).fill(null);
      slots.forEach((s) => {
        if (s.officialPosition !== null && s.officialPosition >= 1 && s.officialPosition <= slots.length) {
          arr[s.officialPosition - 1] = s;
        }
      });
      return arr;
    }
    return Array(slots.length).fill(null);
  }

  const refreshSession = useCallback(async () => {
    const s: AdminSession = await fetch(`/api/admin/sessions/${tontineSessionId}`).then((r) => r.json());
    if (!s.id) return;
    setSession(s);
    setOrder(s.slots);
    setAssignedSlots((current) => {
      if (current.length === s.slots.length && current.some((x) => x !== null)) {
        return current.map((c) => (c ? s.slots.find((ns) => ns.id === c.id) ?? c : null));
      }
      return buildInitialAssignedSlots(s.slots);
    });
  }, [tontineSessionId]);

  const [markingPaidSlotId, setMarkingPaidSlotId] = useState<string | null>(null);
  const [cancellingFineId, setCancellingFineId] = useState<string | null>(null);
  const [memberSearchQuery, setMemberSearchQuery] = useState("");
  const [memberFilterStatus, setMemberFilterStatus] = useState<"ALL" | "OVERDUE" | "UNPAID" | "PAID">("ALL");

  function formatShortDate(iso?: string | null): string | null {
    if (!iso) return null;
    return new Date(iso).toLocaleDateString(lang === "fr" ? "fr-FR" : "en-GB", {
      timeZone: "Africa/Douala",
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  }

  function formatDateTimeCmr(iso?: string | null): string | null {
    if (!iso) return null;
    return new Date(iso).toLocaleString(lang === "fr" ? "fr-FR" : "en-GB", {
      timeZone: "Africa/Douala",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  const overdueSlots = useMemo(
    () => (session?.slots ?? []).filter((s) => Boolean(s.isOverdue)),
    [session?.slots],
  );
  const unpaidSlots = useMemo(
    () => (session?.slots ?? []).filter((s) => !s.paidThisCycle),
    [session?.slots],
  );

  const filteredSlots = useMemo(() => {
    if (!session?.slots) return [];
    return session.slots.filter((s) => {
      if (memberFilterStatus === "OVERDUE" && !s.isOverdue) return false;
      if (memberFilterStatus === "UNPAID" && s.paidThisCycle) return false;
      if (memberFilterStatus === "PAID" && !s.paidThisCycle) return false;
      if (memberSearchQuery.trim()) {
        const q = memberSearchQuery.toLowerCase();
        const matchesName = s.name?.toLowerCase().includes(q);
        const matchesBeneficiary = s.beneficiaryName?.toLowerCase().includes(q);
        const matchesPhone = s.phone?.includes(q);
        const matchesCode = s.memberCode?.toLowerCase().includes(q);
        const matchesPos = s.officialPosition ? String(s.officialPosition) === q : false;
        return Boolean(matchesName || matchesBeneficiary || matchesPhone || matchesCode || matchesPos);
      }
      return true;
    });
  }, [session?.slots, memberFilterStatus, memberSearchQuery]);

  async function markSlotPaidManually(slot: AdminSlot) {
    const dueLabel = formatShortDate(slot.nextUnpaidDueDate);
    const confirmMsg =
      lang === "fr"
        ? `Confirmer que ${slot.beneficiaryName} (${slot.name}) a bien cotisé${dueLabel ? ` pour l'échéance du ${dueLabel}` : " pour ce cycle"} ? (Validation manuelle — les éventuelles amendes du membre restent dues)`
        : `Confirm that ${slot.beneficiaryName} (${slot.name}) has paid${dueLabel ? ` for ${dueLabel}` : " for this cycle"}? (Manual validation — any member fines remain due)`;
    if (!window.confirm(confirmMsg)) return;

    setMarkingPaidSlotId(slot.id);
    try {
      const res = await fetch("/api/admin/contributions/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          membershipSlotId: slot.id,
          ...(slot.nextUnpaidDueDate ? { dueDate: slot.nextUnpaidDueDate } : {}),
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        alert(body?.error || (lang === "fr" ? "Erreur lors de la validation." : "Validation error."));
        return;
      }
      await refreshSession();
      fetch(`/api/admin/sessions/${tontineSessionId}/ledger`).then((r) => r.json()).then(setLedger);
      fetch(`/api/admin/sessions/${tontineSessionId}/fines`).then((r) => r.json()).then((b) => setFines(b.fines ?? []));
      fetch(`/api/admin/transactions?tontineSessionId=${tontineSessionId}`)
        .then((r) => r.json())
        .then((b) => setTransactions(b.transactions ?? []));
    } catch {
      alert(lang === "fr" ? "Erreur réseau. Veuillez réessayer." : "Network error. Please try again.");
    } finally {
      setMarkingPaidSlotId(null);
    }
  }

  async function unmarkSlotPaidManually(slot: AdminSlot) {
    const confirmMsg =
      lang === "fr"
        ? `Voulez-vous vraiment décocher la cotisation de ${slot.beneficiaryName} (${slot.name}) et la remettre en impayée ?`
        : `Do you really want to unmark the contribution for ${slot.beneficiaryName} (${slot.name}) and set it back to unpaid?`;
    if (!window.confirm(confirmMsg)) return;

    setMarkingPaidSlotId(slot.id);
    try {
      const res = await fetch("/api/admin/contributions/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ membershipSlotId: slot.id, action: "unmark" }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        alert(body?.error || (lang === "fr" ? "Erreur lors de l'opération." : "Error while unmarking."));
        return;
      }
      await refreshSession();
      fetch(`/api/admin/sessions/${tontineSessionId}/ledger`).then((r) => r.json()).then(setLedger);
      fetch(`/api/admin/sessions/${tontineSessionId}/fines`).then((r) => r.json()).then((b) => setFines(b.fines ?? []));
      fetch(`/api/admin/transactions?tontineSessionId=${tontineSessionId}`)
        .then((r) => r.json())
        .then((b) => setTransactions(b.transactions ?? []));
    } catch {
      alert(lang === "fr" ? "Erreur réseau. Veuillez réessayer." : "Network error. Please try again.");
    } finally {
      setMarkingPaidSlotId(null);
    }
  }

  async function cancelFine(fineId: string, memberLabel: string) {
    const confirmMsg =
      lang === "fr"
        ? `Voulez-vous annuler l'amende de ${memberLabel} ? (Elle sera supprimée)`
        : `Do you want to cancel the fine for ${memberLabel}? (It will be deleted)`;
    if (!window.confirm(confirmMsg)) return;

    setCancellingFineId(fineId);
    try {
      const res = await fetch(`/api/admin/sessions/${tontineSessionId}/fines?fineId=${fineId}`, {
        method: "DELETE",
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        alert(body?.error || (lang === "fr" ? "Erreur lors de l'annulation." : "Error while cancelling fine."));
        return;
      }
      fetch(`/api/admin/sessions/${tontineSessionId}/fines`)
        .then((r) => r.json())
        .then((b) => setFines(b.fines ?? []));
      fetch(`/api/admin/sessions/${tontineSessionId}/ledger`).then((r) => r.json()).then(setLedger);
    } catch {
      alert(lang === "fr" ? "Erreur réseau." : "Network error.");
    } finally {
      setCancellingFineId(null);
    }
  }

  // Initial load. Inlined (rather than calling refreshSession) so each
  // fetch's setState lives directly in a `.then`, avoiding the
  // set-state-in-effect lint rule that a bare async-function call trips.
  useEffect(() => {
    fetch(`/api/admin/sessions/${tontineSessionId}`)
      .then((r) => r.json())
      .then((s: AdminSession) => {
        if (!s.id) return;
        setSession(s);
        setOrder(s.slots);
        setAssignedSlots(buildInitialAssignedSlots(s.slots));
      });
    fetch(`/api/admin/sessions/${tontineSessionId}/ledger`)
      .then((r) => r.json())
      .then(setLedger);
    fetch(`/api/admin/sessions/${tontineSessionId}/payout-claims`)
      .then((r) => r.json())
      .then((b) => setPayoutClaims(b.claims ?? []));
    fetch(`/api/admin/membership-queue?tontineSessionId=${tontineSessionId}`)
      .then((r) => r.json())
      .then((b) => setMembershipQueue(b.memberships ?? []));
    fetch(`/api/admin/transactions?tontineSessionId=${tontineSessionId}`)
      .then((r) => r.json())
      .then((b) => setTransactions(b.transactions ?? []));
    fetch(`/api/admin/sessions/${tontineSessionId}/fines`)
      .then((r) => r.json())
      .then((b) => setFines(b.fines ?? []));

    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const tabParam = params.get("tab");
      const filterParam = params.get("filter")?.toLowerCase();
      const fillSlot = params.get("fillSlot");
      const fillName = params.get("fillName");
      const fillPhone = params.get("fillPhone");
      if (tabParam || filterParam || fillSlot || fillName || fillPhone) {
        queueMicrotask(() => {
          if (tabParam && TABS.includes(tabParam as Tab)) {
            setActiveTab(tabParam as Tab);
          }
          if (filterParam === "overdue") setMemberFilterStatus("OVERDUE");
          else if (filterParam === "unpaid") setMemberFilterStatus("UNPAID");
          else if (filterParam === "paid") setMemberFilterStatus("PAID");
          if (fillSlot) setDirectPayoutSlotId(fillSlot);
          if (fillName) setDirectPayoutName(fillName);
          if (fillPhone) setDirectPayoutPhone(fillPhone);
          if (fillSlot || fillName || fillPhone) {
            setActiveTab("foodTurn");
            setTimeout(() => {
              const formEl = document.getElementById("direct-payout-form-container");
              if (formEl) {
                formEl.scrollIntoView({ behavior: "smooth", block: "center" });
                formEl.classList.add("ring-4", "ring-emerald-500/40");
                setTimeout(() => formEl.classList.remove("ring-4", "ring-emerald-500/40"), 2500);
              }
            }, 400);
          }
        });
      }
    }
  }, [tontineSessionId]);

  useEffect(() => {
    if (!userQuery.trim() || selectedUser) return;
    const handle = setTimeout(() => {
      fetch(`/api/admin/users/search?q=${encodeURIComponent(userQuery.trim())}`)
        .then((r) => r.json())
        .then((b) => setUserResults(b.users ?? []));
    }, 300);
    return () => clearTimeout(handle);
  }, [userQuery, selectedUser]);
  const visibleUserResults = !selectedUser && userQuery.trim() ? userResults : [];

  async function decideMembership(request: MembershipRequest, action: "approve" | "reject" | "ban") {
    let reason: string | null = null;
    if (action === "reject") {
      reason = window.prompt(t("rejectionReasonLabel"), "");
      if (reason === null) return;
    } else if (action === "ban") {
      const confirmMsg =
        lang === "fr"
          ? `Voulez-vous vraiment bannir ${request.user.name} de cette cotisation ? Ce membre ne pourra plus faire de demande.`
          : `Are you sure you want to ban ${request.user.name} from this cotisation? They will not be able to re-apply.`;
      if (!window.confirm(confirmMsg)) return;
      reason = window.prompt(lang === "fr" ? "Motif du bannissement (optionnel) :" : "Ban reason (optional):", "") || null;
    }
    setMembershipQueue((q) => q.filter((m) => m.id !== request.id));
    const res = await fetch(`/api/admin/membership/${request.id}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, reason: reason || undefined }),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => null);
      setMembershipQueue((q) => [...q, request]);
      window.alert(errBody?.error || t("couldNotUpdateMembership"));
    } else {
      await refreshSession();
    }
  }

  const assignedIds = useMemo(
    () => new Set(assignedSlots.filter((s): s is AdminSlot => s !== null).map((s) => s.id)),
    [assignedSlots]
  );
  const unassignedSlots = useMemo(
    () => (session?.slots ?? []).filter((s) => !assignedIds.has(s.id)),
    [session?.slots, assignedIds]
  );
  const sortedUnassignedSlots = useMemo(
    () =>
      [...unassignedSlots].sort((a, b) =>
        a.beneficiaryName.localeCompare(b.beneficiaryName, undefined, { sensitivity: "base" })
      ),
    [unassignedSlots]
  );

  // Les membres déjà placés en haut (places 0 à modalPlaceIndex - 1) sont masqués
  const higherAssignedIds = useMemo(() => {
    if (modalPlaceIndex === null) return new Set<string>();
    const ids = new Set<string>();
    for (let i = 0; i < modalPlaceIndex; i++) {
      const s = assignedSlots[i];
      if (s) ids.add(s.id);
    }
    return ids;
  }, [modalPlaceIndex, assignedSlots]);

  // Tout les noms qui sont en bas (non attribués aux places supérieures 0..modalPlaceIndex-1)
  const modalAvailableSlots = useMemo(() => {
    if (modalPlaceIndex === null || !session?.slots) return [];
    let list = session.slots.filter((s) => !higherAssignedIds.has(s.id));
    list.sort((a, b) =>
      a.beneficiaryName.localeCompare(b.beneficiaryName, undefined, { sensitivity: "base" })
    );
    if (modalSearchQuery.trim()) {
      const q = modalSearchQuery
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim();
      list = list.filter((m) => {
        const b = m.beneficiaryName.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
        const n = m.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
        const code = (m.memberCode ?? "").toLowerCase();
        return b.includes(q) || n.includes(q) || code.includes(q);
      });
    }
    return list;
  }, [modalPlaceIndex, session?.slots, higherAssignedIds, modalSearchQuery]);

  function openPickerForPlace(index: number) {
    setModalPlaceIndex(index);
    setModalSearchQuery("");
  }

  function closePicker() {
    setModalPlaceIndex(null);
    setModalSearchQuery("");
  }

  function handleSelectInModal(slotId: string) {
    if (modalPlaceIndex === null) return;
    const curIdx = modalPlaceIndex;
    handleAssignMember(curIdx, slotId);

    const nextIdx = curIdx + 1;
    const total = session?.slots.length ?? 0;
    if (nextIdx < total) {
      setModalPlaceIndex(nextIdx);
      setModalSearchQuery("");
    } else {
      closePicker();
    }
  }

  function handleAssignNextEmpty(slotId: string) {
    const emptyIdx = assignedSlots.findIndex((s) => s === null);
    if (emptyIdx !== -1) {
      handleAssignMember(emptyIdx, slotId);
    }
  }

  function handleAssignMember(positionIndex: number, slotId: string) {
    if (!slotId) {
      setAssignedSlots((prev) => {
        const copy = [...prev];
        copy[positionIndex] = null;
        return copy;
      });
      return;
    }
    const slotToAssign = session?.slots.find((s) => s.id === slotId);
    if (!slotToAssign) return;

    setAssignedSlots((prev) => {
      const copy = [...prev];
      const prevIdx = copy.findIndex((s) => s?.id === slotId);
      const currentSlotAtPos = copy[positionIndex];
      if (prevIdx !== -1 && prevIdx !== positionIndex) {
        // Swap: previous position gets what was currently at positionIndex
        copy[prevIdx] = currentSlotAtPos;
      }
      copy[positionIndex] = slotToAssign;
      return copy;
    });
  }

  function handleUnassignMember(positionIndex: number) {
    setAssignedSlots((prev) => {
      const copy = [...prev];
      copy[positionIndex] = null;
      return copy;
    });
  }

  function autoAssignRemaining() {
    if (!session?.slots) return;
    const remaining = [...unassignedSlots];
    for (let i = remaining.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [remaining[i], remaining[j]] = [remaining[j], remaining[i]];
    }
    setAssignedSlots((prev) => {
      const copy = [...prev];
      let remIdx = 0;
      for (let i = 0; i < copy.length; i++) {
        if (copy[i] === null && remIdx < remaining.length) {
          copy[i] = remaining[remIdx];
          remIdx++;
        }
      }
      return copy;
    });
  }

  function clearAllAssignments() {
    if (!session?.slots) return;
    if (!window.confirm(t("clearAllConfirmMessage"))) return;
    setAssignedSlots(Array(session.slots.length).fill(null));
  }

  function fillFromRegistrationOrder() {
    if (!session?.slots) return;
    setAssignedSlots([...session.slots]);
  }

  function shuffleRemainingPositions() {
    if (assignedSlots.length <= 2) return;
    let full = [...assignedSlots];
    if (full.some((s) => s === null)) {
      const remaining = [...unassignedSlots];
      for (let i = remaining.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [remaining[i], remaining[j]] = [remaining[j], remaining[i]];
      }
      let r = 0;
      full = full.map((s) => (s === null && r < remaining.length ? remaining[r++] : s));
    }
    const first = full[0];
    const rest = full.slice(1);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    setAssignedSlots([first, ...rest]);
  }

  function shuffleAllPositions() {
    if (!session?.slots) return;
    const full = [...session.slots];
    for (let i = full.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [full[i], full[j]] = [full[j], full[i]];
    }
    setAssignedSlots(full);
  }

  function moveItem(from: number, to: number) {
    if (to < 0 || to >= assignedSlots.length) return;
    setAssignedSlots((current) => {
      const next = [...current];
      const temp = next[from];
      next[from] = next[to];
      next[to] = temp;
      return next;
    });
  }

  const [savingPositions, setSavingPositions] = useState(false);
  const [positionsFeedback, setPositionsFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  function prepareOrderForSubmission(): string[] | null {
    if (!session?.slots || session.slots.length === 0) return null;
    let list = [...assignedSlots];
    if (list.some((s) => s === null)) {
      const remainingCount = session.slots.length - list.filter((s) => s !== null).length;
      const confirm = window.confirm(
        lang === "fr"
          ? `Il reste encore ${remainingCount} place(s) non attribuée(s). Voulez-vous attribuer automatiquement le reste des places avant d'enregistrer ?`
          : `There are ${remainingCount} unassigned place(s). Would you like to auto-assign the remaining places before saving?`
      );
      if (!confirm) return null;

      const assignedNow = new Set(list.filter((s): s is AdminSlot => s !== null).map((s) => s.id));
      const remaining = session.slots.filter((s) => !assignedNow.has(s.id));
      for (let i = remaining.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [remaining[i], remaining[j]] = [remaining[j], remaining[i]];
      }
      let r = 0;
      list = list.map((s) => (s === null && r < remaining.length ? remaining[r++] : s));
      setAssignedSlots(list);
    }
    return list.map((s) => s!.id);
  }

  async function savePositionsOnly() {
    const slotIds = prepareOrderForSubmission();
    if (!slotIds) return;

    setSavingPositions(true);
    setPositionsFeedback(null);
    try {
      const res = await fetch(`/api/admin/sessions/${tontineSessionId}/publish-ranking`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order: slotIds, saveOnly: true }),
      });
      if (res.ok) {
        await refreshSession();
        setPositionsFeedback({ type: "success", text: t("positionsSavedSuccess") });
        setTimeout(() => setPositionsFeedback(null), 3500);
      } else {
        const data = await res.json().catch(() => ({}));
        setPositionsFeedback({ type: "error", text: data.error || t("somethingWentWrong") });
      }
    } catch {
      setPositionsFeedback({ type: "error", text: t("somethingWentWrong") });
    } finally {
      setSavingPositions(false);
    }
  }

  async function publishRanking() {
    const slotIds = prepareOrderForSubmission();
    if (!slotIds) return;

    setPublishing(true);
    setPositionsFeedback(null);
    try {
      const res = await fetch(`/api/admin/sessions/${tontineSessionId}/publish-ranking`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order: slotIds }),
      });
      if (res.ok) {
        await refreshSession();
        setPositionsFeedback({ type: "success", text: t("positionsSavedSuccess") });
        setTimeout(() => setPositionsFeedback(null), 3500);
      } else {
        const data = await res.json().catch(() => ({}));
        setPositionsFeedback({ type: "error", text: data.error || t("somethingWentWrong") });
      }
    } finally {
      setPublishing(false);
    }
  }

  async function startDrawingPhase() {
    const slotIds = prepareOrderForSubmission();
    if (!slotIds) return;

    setStartingDraw(true);
    setPositionsFeedback(null);
    try {
      const res = await fetch(`/api/admin/sessions/${tontineSessionId}/start-drawing`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order: slotIds }),
      });
      if (res.ok) {
        await refreshSession();
      } else {
        const body = await res.json().catch(() => ({}));
        window.alert(body.error || t("somethingWentWrong"));
      }
    } finally {
      setStartingDraw(false);
    }
  }

  const [validatingProofKey, setValidatingProofKey] = useState<string | null>(null);
  const [uncheckedProofTxIds, setUncheckedProofTxIds] = useState<Record<string, boolean>>({});
  const [lightboxImageUrl, setLightboxImageUrl] = useState<string | null>(null);

  function toggleProofTxChecked(txId: string) {
    setUncheckedProofTxIds((prev) => ({
      ...prev,
      [txId]: !prev[txId],
    }));
  }

  async function handleApproveProofGroup(groupKey: string, contributionIds: string[]) {
    if (contributionIds.length === 0) return;
    setValidatingProofKey(groupKey);
    try {
      const res = await fetch("/api/admin/contributions/proofs/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contributionIds }),
      });
      if (res.ok) {
        await refreshSession();
        fetch(`/api/admin/sessions/${tontineSessionId}/ledger`).then((r) => r.json()).then(setLedger);
        fetch(`/api/admin/transactions?tontineSessionId=${tontineSessionId}`)
          .then((r) => r.json())
          .then((b) => setTransactions(b.transactions ?? []));
      } else {
        const err = await res.json().catch(() => ({}));
        window.alert(err.error || t("couldNotRecordContribution"));
      }
    } finally {
      setValidatingProofKey(null);
    }
  }

  async function handleRejectProofGroup(groupKey: string, contributionIds: string[]) {
    if (contributionIds.length === 0) return;
    const reason = window.prompt(
      lang === "fr" ? "Motif du rejet (optionnel) :" : "Rejection reason (optional):",
      lang === "fr" ? "Capture illisible ou paiement non reçu" : "Unreadable screenshot or payment not received",
    );
    if (reason === null) return;
    setValidatingProofKey(groupKey);
    try {
      const res = await fetch("/api/admin/contributions/proofs/reject", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contributionIds, reason }),
      });
      if (res.ok) {
        await refreshSession();
        fetch(`/api/admin/transactions?tontineSessionId=${tontineSessionId}`)
          .then((r) => r.json())
          .then((b) => setTransactions(b.transactions ?? []));
      }
    } finally {
      setValidatingProofKey(null);
    }
  }

  async function refreshPayoutClaims() {
    const body = await fetch(`/api/admin/sessions/${tontineSessionId}/payout-claims`).then((r) => r.json());
    setPayoutClaims(body.claims ?? []);
  }

  async function reviewClaim(claimId: string) {
    setReviewingClaimId(claimId);
    setLoadingPreview(true);
    setPayoutResult(null);
    setPayoutError(null);
    setPayoutPreview(null);
    try {
      const res = await fetch(`/api/admin/payouts/preview?payoutClaimId=${claimId}`);
      const body = await res.json();
      if (!res.ok) {
        if (body?.error) console.error("[reviewClaim] server error:", body.error);
        setPayoutError(body?.error || t("failedToReleasePayout"));
        return;
      }
      setPayoutPreview(body);
    } finally {
      setLoadingPreview(false);
    }
  }

  async function confirmReleasePayout(forceOverride = false) {
    if (!reviewingClaimId) return;
    setReleasing(true);
    setPayoutResult(null);
    setPayoutError(null);
    try {
      const res = await fetch("/api/admin/payouts/release", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          payoutClaimId: reviewingClaimId,
          channel: payoutChannel,
          overrideUnpaid: forceOverride,
          selectedOperator: selectedPayoutOperator,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        if (body?.canOverride && !forceOverride) {
          const proceed = window.confirm(
            (body.error || "Tous les membres n'ont pas encore cotisé.") +
              "\n\nÊtes-vous sûr de vouloir forcer le versement de la cagnotte maintenant ?",
          );
          if (proceed) {
            setReleasing(false);
            return confirmReleasePayout(true);
          }
        }
        if (body?.error) console.error("[confirmReleasePayout] server error:", body.error);
        setPayoutError(body?.error || t("failedToReleasePayout"));
        return;
      }
      const refMsg = body.transId ? ` (Réf: ${body.transId})` : "";
      const channelLabel =
        payoutChannel === "DIRECT"
          ? (lang === "fr" ? " [Virement direct validé]" : " [Direct payout validated]")
          : " [Fapshi]";
      setPayoutResult(
        `${t("payoutResultLine", {
          pot: formatXAF(body.pot),
          deducted: formatXAF(body.deducted),
          net: formatXAF(body.netPayout),
        })}${refMsg}${channelLabel}`,
      );
      setPayoutPreview(null);
      setReviewingClaimId(null);
      await refreshPayoutClaims();
      fetch(`/api/admin/sessions/${tontineSessionId}/ledger`).then((r) => r.json()).then(setLedger);
    } finally {
      setReleasing(false);
    }
  }

  async function confirmOverride(claimId: string) {
    setConfirmingOverrideId(claimId);
    try {
      const res = await fetch(`/api/admin/payouts/${claimId}/confirm-override`, { method: "POST" });
      if (res.ok) await refreshPayoutClaims();
    } finally {
      setConfirmingOverrideId(null);
    }
  }

  async function handleMarkPotBouffed(slotId: string, beneficiaryName: string) {
    const confirmMsg =
      lang === "fr"
        ? `Confirmer que ${beneficiaryName} a bien reçu / bouffé son argent et passer à la cotisation suivante ?`
        : `Confirm that ${beneficiaryName} has received their payout and advance to the next round?`;
    if (!window.confirm(confirmMsg)) return;

    try {
      const res = await fetch("/api/admin/payouts/confirm-turn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tontineSessionId,
          membershipSlotId: slotId,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        window.alert(body?.error || "Erreur lors de la validation du gain.");
        return;
      }
      await refreshSession();
      window.alert(
        lang === "fr"
          ? `Cagnotte de ${beneficiaryName} validée avec succès ! Passage au tour suivant effectué.`
          : `Payout for ${beneficiaryName} confirmed! Next round unlocked.`,
      );
    } catch {
      window.alert("Erreur de connexion.");
    }
  }

  function handleSelectDirectPayoutSlot(slotId: string) {
    setDirectPayoutSlotId(slotId);
    setDirectPayoutResult(null);
    setDirectPayoutError(null);
    const foundSlot = session?.slots.find((s) => s.id === slotId);
    if (foundSlot) {
      setDirectPayoutName(foundSlot.beneficiaryName || foundSlot.name);
      if (foundSlot.phone) {
        const cleanDigits = foundSlot.phone.replace(/\D/g, "").replace(/^(00237|237)/, "");
        setDirectPayoutPhone(cleanDigits);
      }
      const pot = (session?.amount ?? 0) * (session?.slots.length ?? 1);
      setDirectPayoutAmount(String(pot));
    } else {
      setDirectPayoutName("");
      setDirectPayoutPhone("");
      setDirectPayoutAmount("");
    }
  }

  async function executeDirectPayout(e?: React.FormEvent, forceOverride = false) {
    if (e) e.preventDefault();
    if (!directPayoutSlotId || !directPayoutName.trim() || !directPayoutPhone.trim()) {
      return;
    }
    setDirectPayoutLoading(true);
    setDirectPayoutError(null);
    setDirectPayoutResult(null);
    try {
      const res = await fetch("/api/admin/payouts/direct", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tontineSessionId,
          membershipSlotId: directPayoutSlotId,
          payoutAccountName: directPayoutName.trim(),
          payoutPhone: directPayoutPhone.trim(),
          customAmount: directPayoutAmount ? Number(directPayoutAmount) : undefined,
          channel: directPayoutChannel,
          overrideUnpaid: forceOverride,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        if (data?.canOverride && !forceOverride) {
          const proceed = window.confirm(
            (data.error || "Tous les membres n'ont pas encore cotisé.") +
              "\n\nÊtes-vous sûr de vouloir forcer le versement de la cagnotte maintenant ?",
          );
          if (proceed) {
            setDirectPayoutLoading(false);
            return executeDirectPayout(undefined, true);
          }
        }
        setDirectPayoutError(data?.error || t("failedToReleasePayout"));
      } else {
        const refStr = data?.transId ? ` — Réf: ${data.transId}` : "";
        setDirectPayoutResult(
          `${t("payoutSentSuccess")} (${formatXAF(data.netPayout)})${refStr}`
        );
        await refreshPayoutClaims();
      }
    } catch {
      setDirectPayoutError(t("failedToReleasePayout"));
    } finally {
      setDirectPayoutLoading(false);
    }
  }

  function scrollToAddMemberForm(preselectUser?: { id: string; name: string }) {
    setActiveTab("members");
    setAddMemberResult(null);
    setAddMemberIsError(false);
    if (preselectUser) {
      setSelectedUser(preselectUser);
      setUserResults([]);
      setAddSlotCount(1);
      setAddNames([preselectUser.name]);
    }
    setTimeout(() => {
      const formEl = document.getElementById("admin-add-member-section");
      if (formEl) {
        formEl.scrollIntoView({ behavior: "smooth", block: "center" });
        formEl.classList.add("ring-4", "ring-emerald-500/40");
        setTimeout(() => formEl.classList.remove("ring-4", "ring-emerald-500/40"), 2200);
      }
    }, 120);
  }

  function handleAddSlotCountChange(next: number) {
    setAddSlotCount(next);
    setAddNames((current) => {
      const copy = current.slice(0, next);
      while (copy.length < next) copy.push("");
      return copy;
    });
  }

  async function addMemberManually() {
    if (!selectedUser || addNames.some((n) => !n.trim())) return;
    setAddingMember(true);
    setAddMemberResult(null);
    setAddMemberIsError(false);
    try {
      const res = await fetch("/api/admin/memberships/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: selectedUser.id,
          tontineSessionId,
          slotCount: addSlotCount,
          beneficiaryNames: addNames.map((n) => n.trim()),
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        if (body?.error) console.error("[addMember] server error:", body.error);
        setAddMemberIsError(true);
        setAddMemberResult(body?.error || t("couldNotAddMember"));
        return;
      }
      const addedNames: string[] = Array.isArray(body?.beneficiaryNames) ? body.beneficiaryNames : [];
      const assignedPositions: number[] = Array.isArray(body?.assignedPositions) ? body.assignedPositions : [];
      const posSuffix =
        assignedPositions.length > 0
          ? lang === "fr"
            ? ` — classé(s) à la fin : ${assignedPositions.map((p) => `#${p}`).join(", ")}`
            : ` — ranked at the end: ${assignedPositions.map((p) => `#${p}`).join(", ")}`
          : "";
      const namesLabel = addedNames.length > 0 ? ` (${addedNames.join(", ")})` : "";
      setAddMemberIsError(false);
      setAddMemberResult(`${t("memberAddedSuccessfully")}${namesLabel}${posSuffix}`);
      setSelectedUser(null);
      setUserQuery("");
      setAddSlotCount(1);
      setAddNames([""]);
      await refreshSession();
    } finally {
      setAddingMember(false);
    }
  }

  function openEditModal() {
    if (!session) return;
    setEditFields({
      title: session.title ?? "",
      description: session.description ?? "",
      amount: String(session.amount),
      fee: String(session.fee),
      fineAmountPerPeriod: String(session.fineAmountPerPeriod ?? ""),
      fineIntervalHours: String(session.fineIntervalHours ?? ""),
      startDate: session.startDate.slice(0, 10),
      drawDate: session.drawDate ? session.drawDate.slice(0, 10) : "",
      limitTime: session.limitTime,
      maxSlots: session.maxSlots !== null ? String(session.maxSlots) : "",
      status: session.status,
      validatedMembersCount: String(session.validatedMembersCount ?? 0),
    });
    setEditError(null);
    setShowEditModal(true);
  }

  async function saveEdit() {
    if (!editFields) return;
    setSavingEdit(true);
    setEditError(null);
    try {
      const res = await fetch(`/api/admin/sessions/${tontineSessionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: editFields.title,
          description: editFields.description || undefined,
          amount: Number(editFields.amount),
          fee: Number(editFields.fee),
          fineAmountPerPeriod: Number(editFields.fineAmountPerPeriod),
          fineIntervalHours: Number(editFields.fineIntervalHours),
          startDate: editFields.startDate,
          drawDate: editFields.drawDate,
          limitTime: editFields.limitTime,
          maxSlots: editFields.maxSlots ? Number(editFields.maxSlots) : null,
          status: editFields.status,
          validatedMembersCount: editFields.status === "ACTIVE" ? Number(editFields.validatedMembersCount || 0) : 0,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        if (body?.error) console.error("[saveEdit] server error:", body.error);
        setEditError(t("couldNotUpdateCotisation"));
        return;
      }
      setShowEditModal(false);
      await refreshSession();
    } finally {
      setSavingEdit(false);
    }
  }

  async function togglePause() {
    if (!session) return;
    setPausing(true);
    try {
      const res = await fetch(`/api/admin/sessions/${tontineSessionId}/pause`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paused: !session.isPaused }),
      });
      if (res.ok) await refreshSession();
    } finally {
      setPausing(false);
    }
  }

  async function lockSession() {
    if (!window.confirm(t("lockConfirmMessage"))) return;
    setLocking(true);
    try {
      const res = await fetch(`/api/admin/sessions/${tontineSessionId}/lock`, { method: "POST" });
      if (res.ok) await refreshSession();
      else window.alert(t("couldNotLockCotisation"));
    } finally {
      setLocking(false);
    }
  }

  function openRelaunchModal() {
    if (!session) return;
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = tomorrow.toISOString().slice(0, 10);
    setRelaunchFields({
      startDate: tomorrowStr,
      drawDate: tomorrowStr,
      amount: String(session.amount),
      fee: String(session.fee),
      maxSlots: session.maxSlots !== null ? String(session.maxSlots) : "",
    });
    setRelaunchError(null);
    setShowRelaunchModal(true);
  }

  async function executeRelaunch() {
    if (!relaunchFields.startDate) {
      setRelaunchError(t("couldNotRelaunchCotisation"));
      return;
    }
    setRelaunching(true);
    setRelaunchError(null);
    try {
      const res = await fetch(`/api/admin/sessions/${tontineSessionId}/relaunch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startDate: relaunchFields.startDate,
          drawDate: relaunchFields.drawDate ? relaunchFields.drawDate : null,
          amount: relaunchFields.amount ? Number(relaunchFields.amount) : undefined,
          fee: relaunchFields.fee ? Number(relaunchFields.fee) : undefined,
          maxSlots: relaunchFields.maxSlots ? Number(relaunchFields.maxSlots) : null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRelaunchError(data.error || t("couldNotRelaunchCotisation"));
        return;
      }
      setShowRelaunchModal(false);
      await refreshSession();
    } catch {
      setRelaunchError(t("couldNotRelaunchCotisation"));
    } finally {
      setRelaunching(false);
    }
  }

  async function closeSession() {
    if (!window.confirm(t("closeCotisationConfirm"))) return;
    setClosing(true);
    try {
      const res = await fetch(`/api/admin/sessions/${tontineSessionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "CLOSED" }),
      });
      if (!res.ok) {
        window.alert(t("couldNotCloseCotisation"));
        return;
      }
      await refreshSession();
    } finally {
      setClosing(false);
    }
  }

  async function deleteSession() {
    if (!window.confirm(t("deleteConfirmMessage"))) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetch(`/api/admin/sessions/${tontineSessionId}`, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (body?.error) console.error("[deleteSession] server error:", body.error);
        setDeleteError(body?.error || t("couldNotDeleteCotisation"));
        return;
      }
      router.refresh();
      router.push("/admin/contributions");
    } catch {
      setDeleteError(t("couldNotDeleteCotisation"));
    } finally {
      setDeleting(false);
    }
  }

  if (!session) {
    return (
      <main className="px-container-padding py-stack-gap-lg max-w-4xl mx-auto">
        <LoadingSpinner fullPage />
      </main>
    );
  }

  const drawUnlocked = session.drawDate ? new Date() >= new Date(session.drawDate) : false;
  const drawUnlocksAtLabel = session.drawDate
    ? new Date(session.drawDate).toLocaleString("en-US", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : "";
  const sessionLabel = session.title || TONTINE_TYPE_LABELS[session.type as keyof typeof TONTINE_TYPE_LABELS] || session.type;

  const TAB_LABELS: Record<Tab, string> = {
    overview: t("overviewTab"),
    members: t("membersTab"),
    payments: t("paymentsTab"),
    foodTurn: t("foodTurnTab"),
    fines: t("finesTab"),
    notifications: t("notificationsTab"),
    activity: t("activityTab"),
  };
  const TAB_ICONS: Record<Tab, string> = {
    overview: "dashboard",
    members: "group",
    payments: "payments",
    foodTurn: "restaurant",
    fines: "warning",
    notifications: "notifications",
    activity: "history",
  };
  const foodTurnActionCount = payoutClaims.filter((c) => c.status !== "CONFIRMED").length;
  const pendingProofTransactions = transactions.filter(
    (tx) =>
      tx.status !== "PAID" &&
      Boolean(tx.proofImageUrl || (tx.proofImageUrls && tx.proofImageUrls.length > 0)),
  );
  const pendingProofsCount = pendingProofTransactions.length;

  return (
    <main className="px-container-padding pt-stack-gap-lg pb-32 max-w-4xl mx-auto w-full flex flex-col gap-stack-gap-lg">
      <div>
        <Link href="/admin/contributions" className="font-label-sm text-label-sm text-primary underline mb-2 inline-flex items-center gap-1">
          <span className="material-symbols-outlined text-[16px]">arrow_back</span>
          {t("myCotisationsCard")}
        </Link>
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div>
            <h2 className="font-headline-lg-mobile text-headline-lg-mobile md:font-headline-lg md:text-headline-lg text-primary">
              {sessionLabel}
            </h2>
            {session.description && (
              <p className="font-body-md text-sm text-on-surface-variant mt-1.5 max-w-2xl bg-surface-container-low/70 p-3 rounded-lg border border-surface-variant/70 whitespace-pre-line">
                {session.description}
              </p>
            )}
            <div className="flex items-center gap-2 mt-2 flex-wrap">
              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-secondary-container/30 text-on-secondary-container font-label-sm text-label-sm">
                {t(sessionStatusKey(session.status))}
              </span>
              {session.activeDueDate && session.status !== "DRAFT" && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-primary/10 text-primary font-label-sm text-label-sm font-semibold">
                  <span className="material-symbols-outlined text-[14px]">event</span>
                  {lang === "fr"
                    ? `Séance active : ${formatShortDate(session.activeDueDate)}`
                    : `Active round: ${formatShortDate(session.activeDueDate)}`}
                </span>
              )}
              {session.isPaused && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-secondary-container/40 text-on-secondary-container font-label-sm text-label-sm">
                  {t("pausedBadge")}
                </span>
              )}
            </div>
          </div>
          <button
            onClick={deleteSession}
            disabled={deleting}
            className="px-3 py-1.5 rounded-lg border border-error/50 text-error hover:bg-error/5 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50"
            title={t("delete")}
          >
            <span className="material-symbols-outlined text-[16px]">delete</span>
            {deleting ? t("savingEllipsis") : t("delete")}
          </button>
        </div>
        {deleteError && (
          <div className="p-3 rounded-lg bg-error-container/40 border border-error/30 text-error text-xs md:text-sm font-medium mt-3">
            {deleteError}
          </div>
        )}
      </div>

      {session.status !== "DRAFT" && (overdueSlots.length > 0 || unpaidSlots.length > 0) && (
        <div
          className={`p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-2xs ${
            overdueSlots.length > 0
              ? "bg-red-50/90 border-red-300 text-red-950"
              : "bg-amber-50/80 border-amber-200 text-amber-950"
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span className={`material-symbols-outlined text-[22px] flex-shrink-0 ${overdueSlots.length > 0 ? "text-red-600" : "text-amber-600"}`}>
              {overdueSlots.length > 0 ? "schedule" : "pending_actions"}
            </span>
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-bold">
                {overdueSlots.length > 0
                  ? lang === "fr"
                    ? `${overdueSlots.length} nom(s) en retard (échéance passée non cotisée)`
                    : `${overdueSlots.length} overdue slot(s) (past due unpaid)`
                  : lang === "fr"
                    ? `${unpaidSlots.length} nom(s) n'ont pas encore cotisé pour la séance active`
                    : `${unpaidSlots.length} slot(s) not yet paid for the active round`}
              </p>
              <p className="text-[11px] opacity-85">
                {lang === "fr"
                  ? `${new Set((overdueSlots.length > 0 ? overdueSlots : unpaidSlots).map((s) => s.userId)).size} membre(s) distinct(s) · ${unpaidSlots.length}/${session.slots.length} impayé(s) sur la séance du ${formatShortDate(session.activeDueDate) ?? ""}`
                  : `${new Set((overdueSlots.length > 0 ? overdueSlots : unpaidSlots).map((s) => s.userId)).size} distinct member(s) · ${unpaidSlots.length}/${session.slots.length} unpaid for ${formatShortDate(session.activeDueDate) ?? ""}`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap flex-shrink-0">
            {overdueSlots.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab("members");
                  setMemberFilterStatus("OVERDUE");
                }}
                className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer transition-colors"
              >
                {lang === "fr" ? `Voir les retardataires (${overdueSlots.length})` : `View overdue (${overdueSlots.length})`}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setActiveTab("members");
                setMemberFilterStatus("UNPAID");
              }}
              className="px-3 py-1.5 rounded-lg bg-white border border-amber-400 text-amber-950 hover:bg-amber-100 text-xs font-bold cursor-pointer transition-colors"
            >
              {lang === "fr" ? `Voir non cotisés (${unpaidSlots.length})` : `View unpaid (${unpaidSlots.length})`}
            </button>
          </div>
        </div>
      )}

      {pendingProofsCount > 0 && activeTab !== "payments" && (
        <div className="p-4 rounded-xl bg-amber-50 border-2 border-amber-400 text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm">
          <div className="flex items-center gap-3">
            <span className="material-symbols-outlined text-amber-600 text-2xl flex-shrink-0">
              add_photo_alternate
            </span>
            <span className="font-label-md text-sm font-bold">
              {t("pendingProofsAlertBanner", { count: String(pendingProofsCount) })}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab("payments")}
            className="px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold self-start sm:self-center flex-shrink-0 cursor-pointer transition-colors"
          >
            {t("viewAndValidateProofsAction", { count: String(pendingProofsCount) })}
          </button>
        </div>
      )}

      <div className="flex gap-1 overflow-x-auto border-b border-surface-variant">
        {TABS.map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`flex items-center gap-1.5 px-3 py-2 font-label-sm text-label-sm whitespace-nowrap border-b-2 transition-colors ${
              activeTab === tab
                ? "border-primary text-primary"
                : "border-transparent text-on-surface-variant hover:text-on-surface"
            }`}
          >
            <span className="material-symbols-outlined text-[16px]">{TAB_ICONS[tab]}</span>
            {TAB_LABELS[tab]}
            {tab === "members" && membershipQueue.length > 0 && (
              <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-error text-on-error font-label-sm text-[10px] leading-none">
                {membershipQueue.length}
              </span>
            )}
            {tab === "payments" && pendingProofsCount > 0 && (
              <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-error text-on-error font-label-sm text-[10px] leading-none">
                {pendingProofsCount}
              </span>
            )}
            {tab === "foodTurn" && foodTurnActionCount > 0 && (
              <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-error text-on-error font-label-sm text-[10px] leading-none">
                {foodTurnActionCount}
              </span>
            )}
          </button>
        ))}
      </div>

      {activeTab === "overview" && (
        <div className="flex flex-col gap-stack-gap-lg">
          {/* Section Paramètres repliable (fermée par défaut à la demande de l'administrateur) */}
          <div className="rounded-2xl border border-outline-variant/60 bg-white overflow-hidden shadow-2xs transition-all">
            <button
              type="button"
              onClick={() => setShowSettingsAccordion((prev) => !prev)}
              className="w-full px-4 py-3.5 sm:px-5 sm:py-4 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors cursor-pointer"
              aria-expanded={showSettingsAccordion}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-emerald-50 text-primary flex items-center justify-center flex-shrink-0">
                  <span className="material-symbols-outlined text-[20px]">settings</span>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-title-md text-sm sm:text-base font-bold text-on-surface">
                      {t("settingsTab")}
                    </h3>
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                      {lang === "fr" ? "Actions cotisation" : "Session actions"}
                    </span>
                  </div>
                  <p className="text-[11px] sm:text-xs text-on-surface-variant mt-0.5 truncate">
                    {lang === "fr"
                      ? "Relance, modification, pause, clôture ou suppression"
                      : "Relaunch, edit, pause, close, or delete"}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 text-xs font-semibold text-primary flex-shrink-0">
                <span>{showSettingsAccordion ? (lang === "fr" ? "Fermer" : "Close") : (lang === "fr" ? "Ouvrir" : "Open")}</span>
                <span
                  className={`material-symbols-outlined text-[20px] transition-transform duration-200 ${
                    showSettingsAccordion ? "rotate-180" : ""
                  }`}
                >
                  expand_more
                </span>
              </div>
            </button>

            {showSettingsAccordion && (
              <div className="p-4 sm:p-5 pt-2 border-t border-outline-variant/30 bg-slate-50/50 animate-in fade-in duration-200">
                <div className="flex items-center gap-2 flex-wrap">
                  {session.status === "DRAFT" && (
                    <button
                      onClick={startDrawingPhase}
                      disabled={startingDraw || !drawUnlocked}
                      title={drawUnlocked ? undefined : t("drawUnlocksAt", { date: drawUnlocksAtLabel })}
                      className="px-3 py-2 rounded-lg bg-primary text-on-primary font-label-sm text-label-sm hover:opacity-90 disabled:opacity-60 cursor-pointer shadow-xs"
                    >
                      {startingDraw ? t("startingEllipsis") : drawUnlocked ? t("startDrawingPhase") : t("drawUnlocksAt", { date: drawUnlocksAtLabel })}
                    </button>
                  )}
                  {(session.status === "CLOSED" || session.status === "ACTIVE") && (
                    <button
                      onClick={openRelaunchModal}
                      className="px-3 py-2 rounded-lg bg-emerald-600 text-white font-label-sm text-label-sm hover:bg-emerald-700 flex items-center gap-1.5 shadow-xs cursor-pointer font-bold"
                    >
                      <span className="material-symbols-outlined text-[16px]">restart_alt</span>
                      {t("relaunchCotisation")}
                    </button>
                  )}
                  {(session.status === "ACTIVE" || session.status === "DRAWING") && (
                    <button
                      onClick={closeSession}
                      disabled={closing}
                      className="px-3 py-2 rounded-lg border border-amber-600/50 text-amber-800 bg-amber-50 hover:bg-amber-100 disabled:opacity-60 flex items-center gap-1.5 font-label-sm text-label-sm cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[16px]">check_circle</span>
                      {closing ? t("closing") : t("closeCotisation")}
                    </button>
                  )}
                  <button
                    onClick={openEditModal}
                    className="px-3 py-2 rounded-lg border border-outline-variant text-on-surface bg-white hover:bg-slate-100 font-label-sm text-label-sm flex items-center gap-1.5 cursor-pointer shadow-2xs"
                  >
                    <span className="material-symbols-outlined text-[16px]">edit</span>
                    {t("editCotisation")}
                  </button>
                  <button
                    onClick={togglePause}
                    disabled={pausing}
                    className="px-3 py-2 rounded-lg border border-outline-variant text-on-surface bg-white hover:bg-slate-100 disabled:opacity-60 flex items-center gap-1.5 font-label-sm text-label-sm cursor-pointer shadow-2xs"
                  >
                    <span className="material-symbols-outlined text-[16px]">{session.isPaused ? "play_arrow" : "pause"}</span>
                    {session.isPaused ? t("resume") : t("pause")}
                  </button>
                  {!session.lockedAt && (
                    <button
                      onClick={lockSession}
                      disabled={locking}
                      className="px-3 py-2 rounded-lg border border-outline-variant text-on-surface bg-white hover:bg-slate-100 disabled:opacity-60 flex items-center gap-1.5 font-label-sm text-label-sm cursor-pointer shadow-2xs"
                    >
                      <span className="material-symbols-outlined text-[16px]">lock</span>
                      {t("lock")}
                    </button>
                  )}
                  <button
                    onClick={deleteSession}
                    disabled={deleting}
                    className="px-3 py-2 rounded-lg border border-error/40 text-error bg-error/5 hover:bg-error/15 disabled:opacity-60 flex items-center gap-1.5 font-label-sm text-label-sm cursor-pointer shadow-2xs"
                  >
                    <span className="material-symbols-outlined text-[16px]">delete</span>
                    {deleting ? t("savingEllipsis") : t("delete")}
                  </button>
                </div>
                {deleteError && <p className="font-label-sm text-label-sm text-error mt-2">{deleteError}</p>}
              </div>
            )}
          </div>

          {/* Section Ordre de bouffe repliable (fermée par défaut à la demande de l'administrateur) */}
          <div className="rounded-2xl border border-outline-variant/60 bg-surface overflow-hidden shadow-2xs transition-all">
            <button
              type="button"
              onClick={() => setShowPayoutOrderAccordion((prev) => !prev)}
              className="w-full px-4 py-3.5 sm:px-5 sm:py-4 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors cursor-pointer"
              aria-expanded={showPayoutOrderAccordion}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-emerald-50 text-primary flex items-center justify-center flex-shrink-0">
                  <span className="material-symbols-outlined text-[20px]">format_list_numbered</span>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-title-md text-sm sm:text-base font-bold text-on-surface">
                      {t("payoutOrder")}
                    </h3>
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                      {t("assignedCountBadge", {
                        assigned: String(assignedIds.size),
                        total: String(session?.slots.length ?? 0),
                      })}
                    </span>
                  </div>
                  <p className="text-[11px] sm:text-xs text-on-surface-variant mt-0.5 truncate">
                    {lang === "fr"
                      ? "Attribution et ordre des bénéficiaires de la cagnotte"
                      : "Beneficiary order and assignment"}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 text-xs font-semibold text-primary flex-shrink-0">
                <span>{showPayoutOrderAccordion ? (lang === "fr" ? "Fermer" : "Close") : (lang === "fr" ? "Ouvrir" : "Open")}</span>
                <span
                  className={`material-symbols-outlined text-[20px] transition-transform duration-200 ${
                    showPayoutOrderAccordion ? "rotate-180" : ""
                  }`}
                >
                  expand_more
                </span>
              </div>
            </button>

            {showPayoutOrderAccordion && (
              <div className="p-4 sm:p-5 pt-2 border-t border-outline-variant/30 animate-in fade-in duration-200 flex flex-col">

            {positionsFeedback && (
              <div
                className={`p-3 rounded-xl mb-3 flex items-center justify-between text-xs font-semibold ${
                  positionsFeedback.type === "success"
                    ? "bg-[#ecfdf5] text-[#065f46] border border-[#a7f3d0]"
                    : "bg-error-container text-on-error-container border border-error/20"
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[16px]">
                    {positionsFeedback.type === "success" ? "check_circle" : "error"}
                  </span>
                  <span>{positionsFeedback.text}</span>
                </div>
              </div>
            )}

            {/* Header / Action Bar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4 p-4 rounded-2xl bg-surface-container-low border border-outline-variant/60 shadow-sm">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold text-sm sm:text-base text-on-surface">
                    {t("rankingAssignmentTitle")}
                  </span>
                  <span
                    className={`text-xs font-black px-2.5 py-0.5 rounded-full ${
                      unassignedSlots.length === 0
                        ? "bg-emerald-100 text-emerald-800 border border-emerald-300"
                        : "bg-primary/10 text-primary border border-primary/20"
                    }`}
                  >
                    {t("assignedCountBadge", {
                      assigned: String(assignedIds.size),
                      total: String(session?.slots.length ?? 0),
                    })}
                  </span>
                </div>
                <p className="text-xs text-on-surface-variant mt-1">
                  {unassignedSlots.length === 0
                    ? t("allPlacesAssignedSuccess")
                    : t("rankingAssignmentSubtitle")}
                </p>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap self-start sm:self-center">
                {session.status !== "CLOSED" && (
                  <button
                    type="button"
                    onClick={() => scrollToAddMemberForm()}
                    className="px-3 py-1.5 rounded-xl bg-primary hover:bg-primary/90 text-on-primary text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-sm active:scale-95"
                  >
                    <span className="material-symbols-outlined text-[16px]">person_add</span>
                    <span>
                      {session.status === "DRAFT"
                        ? lang === "fr"
                          ? "Ajouter des noms"
                          : "Add names"
                        : lang === "fr"
                          ? "Ajouter des noms (à la fin)"
                          : "Add names (at the end)"}
                    </span>
                  </button>
                )}
                {unassignedSlots.length > 0 && (
                  <button
                    type="button"
                    onClick={autoAssignRemaining}
                    title={t("autoAssignRemainingAction", { count: String(unassignedSlots.length) })}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-sm active:scale-95"
                  >
                    <span className="material-symbols-outlined text-[16px]">casino</span>
                    {t("autoAssignRemainingAction", { count: String(unassignedSlots.length) })}
                  </button>
                )}
                <button
                  type="button"
                  onClick={clearAllAssignments}
                  title={t("clearAllPositionsAction")}
                  className="px-3 py-1.5 rounded-xl bg-white border border-outline-variant text-xs font-bold text-error hover:bg-error/5 transition-all flex items-center gap-1.5 cursor-pointer shadow-sm active:scale-95"
                >
                  <span className="material-symbols-outlined text-[16px]">restart_alt</span>
                  {t("clearAllPositionsAction")}
                </button>
                <button
                  type="button"
                  onClick={fillFromRegistrationOrder}
                  title={t("fillFromRegistrationOrderAction")}
                  className="px-3 py-1.5 rounded-xl bg-white border border-outline-variant text-xs font-semibold text-on-surface-variant hover:text-on-surface hover:bg-surface-container transition-all flex items-center gap-1.5 cursor-pointer shadow-sm active:scale-95"
                >
                  <span className="material-symbols-outlined text-[15px]">list_alt</span>
                  {t("fillFromRegistrationOrderAction")}
                </button>
                <button
                  type="button"
                  onClick={shuffleAllPositions}
                  title={t("shuffleAllAction")}
                  className="px-3 py-1.5 rounded-xl bg-white border border-outline-variant text-xs font-semibold text-on-surface-variant hover:text-on-surface hover:bg-surface-container transition-all flex items-center gap-1.5 cursor-pointer shadow-sm active:scale-95"
                >
                  <span className="material-symbols-outlined text-[15px]">shuffle</span>
                  {t("shuffleAllAction")}
                </button>
              </div>
            </div>

            {/* Panel: Membres non encore cochés */}
            <div className="p-4 rounded-2xl bg-surface-container-low border border-outline-variant/60 shadow-sm mb-4">
              <div className="flex items-center justify-between gap-2 mb-2.5 pb-2 border-b border-surface-variant/40">
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-primary text-[20px]">
                    group
                  </span>
                  <h4 className="font-bold text-sm sm:text-base text-on-surface">
                    {t("unassignedMembersPoolTitle")}
                  </h4>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-xs font-black ${
                      unassignedSlots.length === 0
                        ? "bg-emerald-100 text-emerald-800 border border-emerald-300"
                        : "bg-primary/10 text-primary border border-primary/20"
                    }`}
                  >
                    {unassignedSlots.length} restant(s)
                  </span>
                </div>

                {unassignedSlots.length > 0 && (
                  <span className="text-[11px] text-on-surface-variant hidden sm:inline">
                    {t("unassignedMembersPoolSubtitle")}
                  </span>
                )}
              </div>

              {unassignedSlots.length === 0 ? (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs sm:text-sm font-semibold flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px] text-emerald-600">check_circle</span>
                  <span>{t("allMembersAssignedMessage")}</span>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2 max-h-[160px] overflow-y-auto pr-1">
                  {sortedUnassignedSlots.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => handleAssignNextEmpty(m.id)}
                      title={`Attribuer ${m.beneficiaryName} à la prochaine place disponible`}
                      className="px-3 py-1.5 rounded-xl border border-outline-variant bg-white hover:border-primary hover:bg-primary/5 hover:text-primary transition-all text-xs font-bold text-on-surface flex items-center gap-2 shadow-xs cursor-pointer active:scale-95 group"
                    >
                      <div className="w-5 h-5 rounded-full bg-primary/10 text-primary font-bold text-[10px] flex items-center justify-center flex-shrink-0 group-hover:bg-primary group-hover:text-white transition-colors">
                        {m.beneficiaryName.charAt(0).toUpperCase()}
                      </div>
                      <span className="truncate max-w-[140px]">{m.beneficiaryName}</span>
                      <span className="material-symbols-outlined text-[14px] text-primary/60 group-hover:text-primary">
                        add
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Quick Filter Bar if more than 5 places */}
            {(session?.slots.length ?? 0) > 5 && (
              <div className="relative mb-3">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 material-symbols-outlined text-on-surface-variant text-[18px]">
                  search
                </span>
                <input
                  type="text"
                  value={placeFilterQuery}
                  onChange={(e) => setPlaceFilterQuery(e.target.value)}
                  placeholder={t("filterPlacesPlaceholder")}
                  className="w-full pl-9 pr-8 py-2 text-xs sm:text-sm rounded-xl border border-outline-variant bg-white focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary font-medium"
                />
                {placeFilterQuery && (
                  <button
                    type="button"
                    onClick={() => setPlaceFilterQuery("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-on-surface-variant hover:text-on-surface"
                  >
                    <span className="material-symbols-outlined text-[16px]">close</span>
                  </button>
                )}
              </div>
            )}

            {/* Positions List */}
            <div className="flex flex-col gap-2.5 max-h-[600px] overflow-y-auto pr-1 mb-4">
              {assignedSlots.map((slot, index) => {
                if (placeFilterQuery.trim()) {
                  const q = placeFilterQuery.toLowerCase().trim();
                  const posNum = String(index + 1);
                  const matchesPos = posNum === q || `#${posNum}` === q;
                  const matchesMember = slot
                    ? slot.beneficiaryName.toLowerCase().includes(q) || slot.name.toLowerCase().includes(q)
                    : "libre".includes(q) || "vide".includes(q) || "unassigned".includes(q);
                  if (!matchesPos && !matchesMember) return null;
                }

                const isFirst = index === 0;
                const isSecond = index === 1;
                const isThird = index === 2;
                const isAssigned = slot !== null;

                if (!isAssigned) {
                  return (
                    <div
                      key={`position-${index}`}
                      onClick={() => openPickerForPlace(index)}
                      className="p-3.5 rounded-2xl border-2 border-dashed border-primary/40 bg-primary/[0.02] hover:bg-primary/5 hover:border-primary transition-all cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs group"
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-12 h-12 rounded-xl flex flex-col items-center justify-center font-bold font-numeric-data shadow-sm flex-shrink-0 bg-surface-container text-on-surface-variant border border-dashed border-outline-variant group-hover:border-primary group-hover:text-primary transition-colors">
                          <span className="text-[12px] leading-none">
                            {isFirst ? "🥇" : isSecond ? "🥈" : isThird ? "🥉" : "#"}
                          </span>
                          <span className="text-sm font-black leading-none mt-0.5">{index + 1}</span>
                        </div>
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-bold text-on-surface-variant">
                              Place #{index + 1} {isFirst && `• ${t("firstBeneficiaryBadge")}`}
                            </span>
                            {session?.startDate && (
                              <span className="text-[11px] text-on-surface-variant/80 font-medium bg-surface-container px-2 py-0.5 rounded-md">
                                ~{getCycleDateForRound(session.type as TontineType, new Date(session.startDate), index + 1).toLocaleDateString("en-US", { day: "numeric", month: "short" })}
                              </span>
                            )}
                          </div>
                          <p className="text-xs sm:text-sm font-bold text-primary flex items-center gap-1.5 mt-0.5">
                            <span className="material-symbols-outlined text-[18px]">person_add</span>
                            <span>
                              {isFirst
                                ? t("clickToChooseFirstPlace")
                                : t("clickToChoosePlace", { place: String(index + 1) })}
                            </span>
                          </p>
                        </div>
                      </div>

                      <span className="px-3 py-1.5 rounded-xl bg-primary/10 text-primary text-xs font-bold group-hover:bg-primary group-hover:text-white transition-all shadow-xs flex items-center gap-1 self-start sm:self-center">
                        {t("chooseAction")}
                      </span>
                    </div>
                  );
                }

                return (
                  <div
                    key={`position-${index}`}
                    className={`p-3.5 rounded-2xl border-2 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm ${
                      isFirst
                        ? "border-amber-400 bg-amber-50/80 hover:bg-amber-100/60"
                        : isSecond
                        ? "border-slate-300 bg-slate-50/80 hover:bg-slate-100/60"
                        : isThird
                        ? "border-amber-600/30 bg-amber-50/40 hover:bg-amber-100/40"
                        : "border-outline-variant/60 bg-white hover:border-primary/40"
                    }`}
                  >
                    {/* Place info */}
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-12 h-12 rounded-xl flex flex-col items-center justify-center font-bold font-numeric-data shadow-sm flex-shrink-0 ${
                          isFirst
                            ? "bg-amber-400 text-amber-950 ring-2 ring-amber-300"
                            : isSecond
                            ? "bg-slate-200 text-slate-800"
                            : isThird
                            ? "bg-amber-700/20 text-amber-900"
                            : "bg-surface-container-high text-on-surface"
                        }`}
                      >
                        <span className="text-[12px] leading-none">
                          {isFirst ? "🥇" : isSecond ? "🥈" : isThird ? "🥉" : "#"}
                        </span>
                        <span className="text-sm font-black leading-none mt-0.5">{index + 1}</span>
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-bold text-on-surface-variant">
                            Place #{index + 1} {isFirst && `• ${t("firstBeneficiaryBadge")}`}
                          </span>
                          {session?.startDate && (
                            <span className="text-[11px] text-on-surface-variant/80 font-medium bg-surface-container px-2 py-0.5 rounded-md">
                              ~{getCycleDateForRound(session.type as TontineType, new Date(session.startDate), index + 1).toLocaleDateString("en-US", { day: "numeric", month: "short" })}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2 mt-1 min-w-0">
                          <div className="w-7 h-7 rounded-full bg-primary/10 text-primary font-bold text-xs flex items-center justify-center flex-shrink-0">
                            {slot.beneficiaryName.charAt(0).toUpperCase()}
                          </div>
                          <div className="min-w-0">
                            <p className="font-bold text-sm text-on-surface truncate">
                              {slot.beneficiaryName}
                            </p>
                            <p className="text-[11px] text-on-surface-variant truncate">
                              {slot.name} {!slot.hasPhone && <span className="text-error font-medium">⚠️ Pas WhatsApp</span>}
                            </p>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-1.5 flex-shrink-0 w-full sm:w-auto justify-end flex-wrap">
                      {/* Statut de versement de la cagnotte (A bouffé son argent) */}
                      {slot.hasReceivedPayout ? (
                        <span className="px-2.5 py-1.5 rounded-xl bg-emerald-100 text-emerald-900 border border-emerald-300 text-xs font-bold flex items-center gap-1 shadow-2xs">
                          <span className="material-symbols-outlined text-[15px] text-emerald-700">check_circle</span>
                          <span>{lang === "fr" ? "A bouffé ✅" : "Pot received ✅"}</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleMarkPotBouffed(slot.id, slot.beneficiaryName)}
                          className="px-2.5 py-1.5 rounded-xl border border-emerald-600 bg-emerald-50 text-emerald-900 hover:bg-emerald-100 text-xs font-bold transition-all shadow-xs flex items-center gap-1 cursor-pointer active:scale-95"
                          title={lang === "fr" ? "Cocher que ce membre a bouffé son argent et passer au tour suivant" : "Mark payout received"}
                        >
                          <span className="material-symbols-outlined text-[15px] text-emerald-700">restaurant</span>
                          <span>{lang === "fr" ? "A bouffé son argent" : "Mark pot received"}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => openPickerForPlace(index)}
                        title={t("changeMemberAction")}
                        className="px-2.5 py-1.5 rounded-xl border border-outline-variant hover:border-primary text-primary hover:bg-primary/5 text-xs font-bold transition-all shadow-xs flex items-center gap-1 cursor-pointer active:scale-95"
                      >
                        <span className="material-symbols-outlined text-[15px]">edit</span>
                        {t("changeMemberAction")}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleUnassignMember(index)}
                        title={t("unassignMemberAction")}
                        className="px-2.5 py-1.5 rounded-xl border border-error/40 text-error hover:bg-error/5 text-xs font-bold transition-all shadow-xs flex items-center gap-1 cursor-pointer active:scale-95"
                      >
                        <span className="material-symbols-outlined text-[15px]">close</span>
                        {t("unassignMemberAction")}
                      </button>

                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          aria-label={t("moveUp")}
                          onClick={() => moveItem(index, index - 1)}
                          className="w-7 h-7 rounded-lg border border-outline-variant/60 hover:bg-surface-container flex items-center justify-center text-on-surface-variant hover:text-primary disabled:opacity-20 disabled:pointer-events-none transition-colors cursor-pointer"
                          disabled={index === 0}
                        >
                          <span className="material-symbols-outlined text-[16px]">keyboard_arrow_up</span>
                        </button>
                        <button
                          type="button"
                          aria-label={t("moveDown")}
                          onClick={() => moveItem(index, index + 1)}
                          className="w-7 h-7 rounded-lg border border-outline-variant/60 hover:bg-surface-container flex items-center justify-center text-on-surface-variant hover:text-primary disabled:opacity-20 disabled:pointer-events-none transition-colors cursor-pointer"
                          disabled={index === assignedSlots.length - 1}
                        >
                          <span className="material-symbols-outlined text-[16px]">keyboard_arrow_down</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-col sm:flex-row gap-2 mt-auto pt-2">
              <button
                type="button"
                onClick={savePositionsOnly}
                disabled={savingPositions || (session?.slots.length ?? 0) === 0}
                className="flex-1 px-4 py-2.5 rounded-xl border-2 border-primary/40 text-primary hover:bg-primary/5 font-label-md text-label-md transition-all font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer shadow-sm"
              >
                <span className="material-symbols-outlined text-[18px]">save</span>
                {savingPositions ? t("savingPositionsAction") : t("savePositionsAction")}
              </button>

              {session.status === "DRAFT" ? (
                <button
                  type="button"
                  onClick={startDrawingPhase}
                  disabled={startingDraw || (session?.slots.length ?? 0) === 0}
                  className="flex-1 px-4 py-2.5 rounded-xl bg-primary text-on-primary font-label-md text-label-md hover:bg-primary/95 transition-all shadow-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[18px]">casino</span>
                  {startingDraw ? t("startingEllipsis") : t("startDrawingPhase")}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={publishRanking}
                  disabled={publishing || (session?.slots.length ?? 0) === 0}
                  className="flex-1 px-4 py-2.5 rounded-xl bg-primary text-on-primary font-label-md text-label-md hover:bg-primary/95 transition-all shadow-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[18px]">publish</span>
                  {publishing ? t("publishingEllipsis") : t("publishOfficialRanking")}
                </button>
              )}
            </div>

            {/* Modal: Choisir un membre pour la place */}
            {modalPlaceIndex !== null && (
              <div
                className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
                onClick={closePicker}
              >
                <div
                  className="bg-white rounded-2xl max-w-lg w-full max-h-[85vh] flex flex-col shadow-2xl border border-outline-variant/60 overflow-hidden"
                  onClick={(e) => e.stopPropagation()}
                >
                  {/* Modal Header */}
                  <div className="p-4 border-b border-surface-variant flex items-center justify-between gap-3 bg-surface-container-low">
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        disabled={modalPlaceIndex === 0}
                        onClick={() => openPickerForPlace(modalPlaceIndex - 1)}
                        title={t("previousPlaceButton")}
                        className="w-8 h-8 rounded-xl bg-white border border-outline-variant hover:bg-surface-container text-on-surface-variant disabled:opacity-30 disabled:pointer-events-none flex items-center justify-center transition-colors cursor-pointer flex-shrink-0 shadow-2xs"
                      >
                        <span className="material-symbols-outlined text-[18px]">chevron_left</span>
                      </button>

                      <span className="w-8 h-8 rounded-xl bg-primary text-on-primary font-black text-xs flex items-center justify-center flex-shrink-0 shadow-xs">
                        #{modalPlaceIndex + 1}
                      </span>

                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h3 className="font-bold text-sm sm:text-base text-on-surface truncate">
                            {t("chooseMemberModalTitle", { place: String(modalPlaceIndex + 1) })}
                          </h3>
                          {modalPlaceIndex === 0 && (
                            <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-200 text-amber-950 border border-amber-300">
                              🥇 1er
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-on-surface-variant mt-0.5 truncate">
                          {t("chooseMemberModalSubtitleEnHaut", { count: String(modalAvailableSlots.length) })}
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={modalPlaceIndex >= (session?.slots.length ?? 0) - 1}
                        onClick={() => openPickerForPlace(modalPlaceIndex + 1)}
                        title={t("nextPlaceButton")}
                        className="w-8 h-8 rounded-xl bg-white border border-outline-variant hover:bg-surface-container text-on-surface-variant disabled:opacity-30 disabled:pointer-events-none flex items-center justify-center transition-colors cursor-pointer flex-shrink-0 shadow-2xs"
                      >
                        <span className="material-symbols-outlined text-[18px]">chevron_right</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={closePicker}
                      className="w-8 h-8 rounded-xl bg-surface-container hover:bg-surface-container-high text-on-surface-variant flex items-center justify-center transition-colors cursor-pointer flex-shrink-0"
                    >
                      <span className="material-symbols-outlined text-[20px]">close</span>
                    </button>
                  </div>

                  {/* Search Input */}
                  <div className="p-3 border-b border-surface-variant/40 bg-surface-container-lowest">
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 material-symbols-outlined text-on-surface-variant text-[18px]">
                        search
                      </span>
                      <input
                        autoFocus
                        type="text"
                        value={modalSearchQuery}
                        onChange={(e) => setModalSearchQuery(e.target.value)}
                        placeholder={t("searchMemberInModal")}
                        className="w-full pl-9 pr-8 py-2 text-xs sm:text-sm rounded-xl border border-outline-variant bg-white focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary font-medium"
                      />
                      {modalSearchQuery && (
                        <button
                          type="button"
                          onClick={() => setModalSearchQuery("")}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-on-surface-variant hover:text-on-surface"
                        >
                          <span className="material-symbols-outlined text-[16px]">close</span>
                        </button>
                      )}
                    </div>

                    {modalPlaceIndex > 0 && (
                      <div className="mt-2 text-[11px] text-on-surface-variant flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-[15px] text-primary">visibility_off</span>
                        <span>{t("higherMembersHiddenNotice")}</span>
                      </div>
                    )}
                  </div>

                  {/* Current slot at this place if already assigned */}
                  {assignedSlots[modalPlaceIndex] && (
                    <div className="p-3 bg-amber-50/90 border-b border-amber-200 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs text-amber-900 font-medium">{t("currentlyAssignedToThisPlace")}</span>
                        <span className="text-xs font-bold text-amber-950 truncate">
                          {assignedSlots[modalPlaceIndex]!.beneficiaryName}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          handleUnassignMember(modalPlaceIndex);
                        }}
                        className="text-xs text-error font-bold hover:underline flex items-center gap-1 cursor-pointer flex-shrink-0"
                      >
                        <span className="material-symbols-outlined text-[14px]">close</span>
                        {t("clearThisPlaceAction")}
                      </button>
                    </div>
                  )}

                  {/* Available Members List */}
                  <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-2">
                    {modalAvailableSlots.length === 0 ? (
                      <div className="py-8 text-center text-on-surface-variant text-xs sm:text-sm">
                        {session?.slots.length === higherAssignedIds.size
                          ? t("allMembersAssignedMessage")
                          : "Aucun membre ne correspond à votre recherche."}
                      </div>
                    ) : (
                      modalAvailableSlots.map((m) => {
                        const isCurrent = assignedSlots[modalPlaceIndex]?.id === m.id;
                        const currentPos = assignedSlots.findIndex((s) => s?.id === m.id);

                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => handleSelectInModal(m.id)}
                            className={`w-full p-2.5 rounded-xl border text-left flex items-center justify-between gap-3 transition-all cursor-pointer shadow-xs active:scale-[0.99] group ${
                              isCurrent
                                ? "border-amber-400 bg-amber-50/70 ring-2 ring-amber-300/40"
                                : "border-outline-variant/60 hover:border-primary hover:bg-primary/5 bg-white"
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div className="w-9 h-9 rounded-full bg-primary/10 text-primary font-bold text-xs flex items-center justify-center flex-shrink-0 group-hover:bg-primary group-hover:text-white transition-colors">
                                {m.beneficiaryName.charAt(0).toUpperCase()}
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <p className="font-bold text-xs sm:text-sm text-on-surface group-hover:text-primary transition-colors truncate">
                                    {m.beneficiaryName}
                                  </p>
                                  {isCurrent && (
                                    <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-200 text-amber-950 border border-amber-300">
                                      {t("currentlyAtThisPlaceBadge")}
                                    </span>
                                  )}
                                  {!isCurrent && currentPos !== -1 && (
                                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-surface-container text-on-surface-variant">
                                      {t("currentlyAtPlaceBadge", { place: String(currentPos + 1) })}
                                    </span>
                                  )}
                                  {!isCurrent && currentPos === -1 && (
                                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                                      {t("unassignedBadge")}
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] text-on-surface-variant truncate">
                                  {m.name} {!m.hasPhone && <span className="text-error font-medium">⚠️ Pas WhatsApp</span>}
                                </p>
                              </div>
                            </div>

                            <span
                              className={`px-3 py-1 rounded-lg font-bold text-xs flex items-center gap-1 flex-shrink-0 transition-colors shadow-xs ${
                                isCurrent
                                  ? "bg-amber-200 text-amber-950"
                                  : "bg-primary/10 group-hover:bg-primary text-primary group-hover:text-white"
                              }`}
                            >
                              {isCurrent ? "✓ Déjà choisi" : t("chooseAction")}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>

                  {/* Modal Footer */}
                  <div className="p-3 border-t border-surface-variant bg-surface-container-low flex items-center justify-between gap-2">
                    <span className="text-xs text-on-surface-variant font-medium truncate">
                      {modalAvailableSlots.length} disponible(s) en bas
                    </span>
                    <div className="flex items-center gap-2">
                      {modalPlaceIndex < (session?.slots.length ?? 0) - 1 && (
                        <button
                          type="button"
                          onClick={() => openPickerForPlace(modalPlaceIndex + 1)}
                          className="px-3 py-1.5 rounded-xl bg-primary/10 hover:bg-primary/20 text-xs font-bold text-primary transition-all cursor-pointer shadow-xs flex items-center gap-1"
                        >
                          {t("nextPlaceButton")}
                          <span className="material-symbols-outlined text-[16px]">chevron_right</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={closePicker}
                        className="px-4 py-1.5 rounded-xl bg-white border border-outline-variant text-xs font-bold text-on-surface hover:bg-surface-container transition-all cursor-pointer shadow-xs"
                      >
                        {t("finishAction")}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
              </div>
            )}
          </div>

          <section className="bg-primary text-on-primary rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] p-4 relative overflow-hidden">
            <h3 className="font-title-md text-title-md flex items-center gap-2 mb-4 relative z-10">
              <span className="material-symbols-outlined">account_balance</span>
              {t("financialLedger")}
            </h3>
            <div className="mb-4 relative z-10">
              <p className="font-label-sm text-label-sm text-primary-fixed-dim">{t("totalCollectedFees")}</p>
              <p className="font-numeric-data text-numeric-data text-white">{formatXAF(ledger?.totalFees ?? 0)}</p>
            </div>
            {ledger?.feeSplit && (
              <div className="bg-on-primary-fixed-variant/50 rounded-lg p-3 mb-4 backdrop-blur-sm relative z-10">
                <div className="flex justify-between items-center border-b border-primary-fixed-dim/20 pb-2 mb-2">
                  <span className="font-label-sm text-label-sm text-primary-fixed-dim">{t("presidentLabel")}</span>
                  <span className="font-label-md text-label-md text-white">{formatXAF(ledger.feeSplit.president)}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="font-label-sm text-label-sm text-primary-fixed-dim">{t("winnerLabel")}</span>
                  <span className="font-label-md text-label-md text-white">{formatXAF(ledger.feeSplit.winner)}</span>
                </div>
              </div>
            )}
            <div className="flex justify-between items-center bg-surface-container-lowest text-on-surface rounded-lg p-3 relative z-10 shadow-sm">
              <div className="flex items-center gap-2 text-error">
                <span className="material-symbols-outlined text-[20px]">warning</span>
                <span className="font-label-md text-label-md font-bold">{t("unpaidFines")}</span>
              </div>
              <span className="font-numeric-data text-[18px] text-on-surface">{formatXAF(ledger?.totalUnpaidFines ?? 0)}</span>
            </div>
          </section>
        </div>
      )}

      {activeTab === "members" && (
        <div className="flex flex-col gap-stack-gap-lg">
          <section>
            <div className="flex justify-between items-end mb-stack-gap-md">
              <h3 className="font-title-md text-title-md text-primary flex items-center gap-2">
                <span className="material-symbols-outlined">group_add</span>
                {t("pendingMembershipRequests")}
              </h3>
              {membershipQueue.length > 0 && (
                <span className="bg-error/10 text-error font-label-sm text-label-sm px-2 py-0.5 rounded-full">
                  {membershipQueue.length} {t("actionRequired")}
                </span>
              )}
            </div>
            {membershipQueue.length === 0 ? (
              <p className="font-label-sm text-label-sm text-on-surface-variant">{t("noPendingRequests")}</p>
            ) : (
              <div className="flex flex-col gap-0 border border-outline-variant/30 rounded-lg overflow-hidden">
                {membershipQueue.map((m) => (
                  <div key={m.id} className="flex items-center justify-between p-3 bg-surface-container-lowest border-b last:border-b-0 border-outline-variant/30">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-full bg-tertiary-container text-on-tertiary flex items-center justify-center font-label-md text-label-md overflow-hidden flex-shrink-0">
                        {m.user.avatar ?? m.user.image ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={m.user.avatar ?? m.user.image!} alt={m.user.name} className="w-full h-full object-cover" />
                        ) : (
                          m.user.name.slice(0, 2).toUpperCase()
                        )}
                      </div>
                      <Link
                        href={`/admin/support?with=${encodeURIComponent(m.user.id)}&name=${encodeURIComponent(m.user.name)}`}
                        className="font-label-md text-label-md text-on-surface hover:text-primary hover:underline truncate flex items-center gap-1.5 group"
                        title={lang === "fr" ? `Écrire à ${m.user.name}` : `Message ${m.user.name}`}
                      >
                        <span className="truncate">{m.user.name}</span>
                        <span className="material-symbols-outlined text-[15px] text-primary opacity-60 group-hover:opacity-100 flex-shrink-0">
                          chat
                        </span>
                      </Link>
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <Link
                        href={`/admin/support?with=${encodeURIComponent(m.user.id)}&name=${encodeURIComponent(m.user.name)}`}
                        className="px-2 py-1 rounded border border-primary/30 text-primary hover:bg-primary/10 font-label-sm text-xs flex items-center gap-1"
                        title={lang === "fr" ? `Écrire à ${m.user.name}` : `Message ${m.user.name}`}
                      >
                        <span className="material-symbols-outlined text-[15px]">chat</span>
                        <span>{lang === "fr" ? "Écrire" : "Chat"}</span>
                      </Link>
                      <button onClick={() => decideMembership(m, "reject")} className="px-2 py-1 rounded border border-outline-variant text-on-surface-variant font-label-sm text-label-sm hover:bg-surface">
                        {t("reject")}
                      </button>
                      <button
                        onClick={() => {
                          const confirmMsg =
                            lang === "fr"
                              ? `Voulez-vous vraiment bannir ${m.user.name} ? Cette personne ne pourra plus se connecter à l'application avec son email ou son numéro de téléphone.`
                              : `Are you sure you want to ban ${m.user.name}? This user will not be able to log in to the application.`;
                          if (window.confirm(confirmMsg)) {
                            decideMembership(m, "ban");
                          }
                        }}
                        className="px-2 py-1 rounded border border-error/30 text-error bg-error-container/20 font-label-sm text-label-sm hover:bg-error-container/40"
                      >
                        {lang === "fr" ? "Bannir" : "Ban"}
                      </button>
                      {session.status !== "CLOSED" ? (
                        <button onClick={() => decideMembership(m, "approve")} className="px-2 py-1 rounded bg-primary text-on-primary font-label-sm text-label-sm hover:opacity-90">
                          {t("approve")}
                        </button>
                      ) : (
                        <span className="px-2 py-1 text-xs text-on-surface-variant italic">
                          {lang === "fr" ? "Clôturée" : "Closed"}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section>
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-3">
              <h3 className="font-title-md text-title-md text-primary flex items-center gap-2">
                <span className="material-symbols-outlined">group</span>
                {t("membersLabel")} ({session.slots.filter((s) => s.paidThisCycle).length}/{session.slots.length})
              </h3>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
                {session.status !== "CLOSED" && (
                  <button
                    type="button"
                    onClick={() => scrollToAddMemberForm()}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl bg-primary text-on-primary font-label-md text-xs font-bold hover:opacity-90 shadow-xs transition-all active:scale-95 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[18px]">person_add</span>
                    <span>
                      {session.status === "DRAFT"
                        ? lang === "fr"
                          ? "Ajouter des noms"
                          : "Add names"
                        : lang === "fr"
                          ? "Ajouter des noms (en fin de liste)"
                          : "Add names (at the end)"}
                    </span>
                  </button>
                )}
                {session.slots.length > 0 && (
                  <button
                    type="button"
                    onClick={() => openTransferModal(session.slots[0])}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl bg-indigo-600 text-white font-label-md text-xs font-bold hover:bg-indigo-700 shadow-xs transition-all active:scale-95"
                  >
                    <span className="material-symbols-outlined text-[18px]">swap_horiz</span>
                    <span>{lang === "fr" ? "Transférer des parts (ex: cousine)" : "Transfer slots (e.g. cousin)"}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Barre de recherche et filtres pour cocher les noms facilement */}
            <div className="bg-white rounded-xl border border-outline-variant/30 p-3 mb-3 shadow-2xs flex flex-col md:flex-row items-stretch md:items-center justify-between gap-2.5">
              <div className="relative flex-1">
                <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-[18px]">
                  search
                </span>
                <input
                  type="text"
                  value={memberSearchQuery}
                  onChange={(e) => setMemberSearchQuery(e.target.value)}
                  placeholder={
                    lang === "fr"
                      ? "Rechercher un membre ou un nom de part (ex: Ecladore)..."
                      : "Search member, slot alias (e.g. Ecladore)..."
                  }
                  className="w-full pl-9 pr-7 py-2 text-xs sm:text-sm rounded-lg border border-outline-variant/40 focus:border-primary focus:outline-none bg-slate-50/50"
                />
                {memberSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setMemberSearchQuery("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs cursor-pointer"
                  >
                    ✕
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => setMemberFilterStatus("ALL")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    memberFilterStatus === "ALL"
                      ? "bg-slate-900 text-white shadow-2xs"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  {lang === "fr" ? "Tous" : "All"} ({session.slots.length})
                </button>
                <button
                  type="button"
                  onClick={() => setMemberFilterStatus("OVERDUE")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    memberFilterStatus === "OVERDUE"
                      ? "bg-red-600 text-white shadow-2xs"
                      : "bg-red-50 text-red-900 border border-red-200/80 hover:bg-red-100"
                  }`}
                >
                  {lang === "fr" ? "En retard (Passées)" : "Overdue"} ({overdueSlots.length})
                </button>
                <button
                  type="button"
                  onClick={() => setMemberFilterStatus("UNPAID")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    memberFilterStatus === "UNPAID"
                      ? "bg-amber-600 text-white shadow-2xs"
                      : "bg-amber-50 text-amber-900 border border-amber-200/60 hover:bg-amber-100"
                  }`}
                >
                  {lang === "fr" ? "Non cotisés (Séance)" : "Unpaid (Current)"} ({unpaidSlots.length})
                </button>
                <button
                  type="button"
                  onClick={() => setMemberFilterStatus("PAID")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    memberFilterStatus === "PAID"
                      ? "bg-emerald-700 text-white shadow-2xs"
                      : "bg-emerald-50 text-emerald-900 border border-emerald-200/60 hover:bg-emerald-100"
                  }`}
                >
                  {lang === "fr" ? "Cotisés" : "Paid"} ({session.slots.filter((s) => s.paidThisCycle).length})
                </button>
              </div>
            </div>

            {(memberFilterStatus === "OVERDUE" || memberFilterStatus === "UNPAID") && filteredSlots.length > 0 && (
              <div className="mb-3 px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="text-slate-700">
                  <span className="font-bold text-slate-900">
                    {new Set(filteredSlots.map((s) => s.userId)).size} {lang === "fr" ? "membre(s)" : "member(s)"}
                  </span>{" "}
                  · {filteredSlots.length} {lang === "fr" ? "nom(s)" : "slot(s)"} ·{" "}
                  <span className="font-bold text-primary">
                    {formatXAF(filteredSlots.length * (session.amount + session.fee))}
                  </span>
                  {filteredSlots.some((s) => (s.unpaidFineAmount ?? 0) > 0) && (
                    <span className="text-red-700 font-semibold">
                      {" "}
                      + {formatXAF(filteredSlots.reduce((sum, s) => sum + (s.unpaidFineAmount ?? 0), 0))}{" "}
                      {lang === "fr" ? "d'amendes" : "fines"}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const lines = filteredSlots.map((s, idx) => {
                      const d = formatShortDate(s.nextUnpaidDueDate) ?? "";
                      const fineTxt = (s.unpaidFineAmount ?? 0) > 0 ? ` + Amende ${formatXAF(s.unpaidFineAmount!)}` : "";
                      return `${idx + 1}. ${s.beneficiaryName} (${s.name})${d ? ` — ${d}` : ""}${fineTxt}`;
                    });
                    handleCopy(lines.join("\n"), "unpaid-list");
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 font-bold cursor-pointer self-start sm:self-auto"
                >
                  <span className="material-symbols-outlined text-[14px]">
                    {copiedKey === "unpaid-list" ? "check" : "content_copy"}
                  </span>
                  <span>
                    {copiedKey === "unpaid-list"
                      ? lang === "fr"
                        ? "Liste copiée !"
                        : "List copied!"
                      : lang === "fr"
                        ? "Copier la liste"
                        : "Copy list"}
                  </span>
                </button>
              </div>
            )}

            <div className="bg-surface rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-outline-variant/30 overflow-hidden divide-y divide-outline-variant/20">
              {filteredSlots.length === 0 ? (
                <div className="p-8 text-center text-slate-500 text-xs sm:text-sm">
                  {lang === "fr" ? "Aucun membre ne correspond à cette recherche." : "No members match this filter."}
                </div>
              ) : (
                filteredSlots.map((s) => (
                <div
                  key={s.id}
                  className="p-3.5 sm:p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3 bg-white hover:bg-slate-50/50 transition-colors"
                >
                  <div className="w-full md:flex-1 min-w-0 space-y-1.5">
                    <div className="flex items-center justify-between md:justify-start gap-2 flex-wrap">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="w-8 h-8 rounded-full bg-emerald-100 text-emerald-800 flex items-center justify-center font-bold text-xs flex-shrink-0">
                          {(s.beneficiaryName || s.name || "M").charAt(0).toUpperCase()}
                        </div>
                        <Link
                          href={`/admin/support?with=${encodeURIComponent(s.userId)}&name=${encodeURIComponent(s.name || s.beneficiaryName || "")}`}
                          className="text-sm sm:text-base font-bold text-slate-900 hover:text-primary hover:underline flex items-center gap-1.5 group min-w-0"
                          title={lang === "fr" ? `Écrire à ${s.name}` : `Message ${s.name}`}
                        >
                          <span className="truncate">{s.beneficiaryName || s.name || (lang === "fr" ? "Membre Diva" : "Diva Member")}</span>
                          <span className="material-symbols-outlined text-[16px] text-primary opacity-70 group-hover:opacity-100 flex-shrink-0">
                            chat
                          </span>
                        </Link>
                      </div>

                      <div className="flex items-center gap-1.5 flex-shrink-0 flex-wrap justify-end">
                        {s.officialPosition && (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-primary/10 text-primary">
                            #{s.officialPosition}
                          </span>
                        )}
                        {s.paidThisCycle ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full font-label-sm text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                            <span className="material-symbols-outlined text-[13px]">check</span>
                            <span>{t("paidStatus")}</span>
                          </span>
                        ) : s.hasPendingProof ? (
                          <button
                            type="button"
                            onClick={() => setActiveTab("payments")}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-label-sm text-[11px] font-bold bg-amber-100 text-amber-950 border border-amber-300 hover:bg-amber-200 transition-colors cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-[13px]">add_photo_alternate</span>
                            <span>{lang === "fr" ? "Preuve" : "Proof"}</span>
                          </button>
                        ) : s.isOverdue ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-label-sm text-[11px] font-bold bg-red-100 text-red-900 border border-red-300">
                            <span className="material-symbols-outlined text-[12px]">schedule</span>
                            <span>
                              {lang === "fr" ? "En retard" : "Overdue"}
                              {s.nextUnpaidDueDate ? ` · ${formatShortDate(s.nextUnpaidDueDate)}` : ""}
                              {(s.overdueRoundsCount ?? 0) > 1 ? ` (${s.overdueRoundsCount})` : ""}
                            </span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full font-label-sm text-[11px] font-bold bg-amber-50 text-amber-900 border border-amber-200">
                            {s.nextUnpaidDueDate
                              ? `${lang === "fr" ? "En attente" : "Pending"} · ${formatShortDate(s.nextUnpaidDueDate)}`
                              : t("unpaidStatus")}
                          </span>
                        )}
                        {(s.unpaidFineAmount ?? 0) > 0 && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-50 text-red-800 border border-red-200">
                            {lang === "fr" ? "Amende" : "Fine"}: {formatXAF(s.unpaidFineAmount!)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="text-xs text-slate-600 pl-10 flex items-center gap-2 flex-wrap">
                      <Link
                        href={`/admin/support?with=${encodeURIComponent(s.userId)}&name=${encodeURIComponent(s.name || "")}`}
                        className="hover:text-primary transition-colors text-slate-600"
                        title={lang === "fr" ? `Écrire à ${s.name}` : `Message ${s.name}`}
                      >
                        <span className="font-medium text-slate-700">{s.name}</span>
                        {s.memberCode && <span className="text-slate-500"> · {s.memberCode}</span>}
                      </Link>
                      <div className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-amber-50 border border-amber-200/80" title={`${s.stars ?? 0}/5 étoiles (Admissibilité aux prêts)`}>
                        {[1, 2, 3, 4, 5].map((starIdx) => (
                          <span
                            key={starIdx}
                            className="material-symbols-outlined text-[12px]"
                            style={{
                              color: starIdx <= (s.stars ?? 0) ? "#f59e0b" : "#cbd5e1",
                              fontVariationSettings: starIdx <= (s.stars ?? 0) ? "'FILL' 1" : "'FILL' 0",
                            }}
                          >
                            star
                          </span>
                        ))}
                        <span className="text-[10px] font-bold text-amber-800 ml-0.5">
                          {s.stars ?? 0}/5
                        </span>
                      </div>
                      <MemberArchivesToggle userId={s.userId} lang={lang} />
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-2 md:pt-0 border-t md:border-t-0 border-outline-variant/20 w-full md:w-auto flex-wrap">
                    {!s.paidThisCycle && session.status !== "CLOSED" && (
                      <button
                        type="button"
                        onClick={() => markSlotPaidManually(s)}
                        disabled={markingPaidSlotId === s.id}
                        className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-600 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-label-sm text-xs font-bold transition-all shadow-2xs cursor-pointer disabled:opacity-50"
                        title={
                          lang === "fr"
                            ? `Cocher que ${s.beneficiaryName} a cotisé pour ce cycle (annule toute amende)`
                            : `Mark ${s.beneficiaryName} as paid for this cycle (waives any fine)`
                        }
                      >
                        <span className="material-symbols-outlined text-[16px]">check_circle</span>
                        <span>
                          {markingPaidSlotId === s.id
                            ? (lang === "fr" ? "Validation..." : "Validating...")
                            : (lang === "fr" ? "Cocher cotisé" : "Mark paid")}
                        </span>
                      </button>
                    )}
                    {s.paidThisCycle && session.status !== "CLOSED" && (
                      <button
                        type="button"
                        onClick={() => unmarkSlotPaidManually(s)}
                        disabled={markingPaidSlotId === s.id}
                        className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 text-slate-700 bg-slate-50 hover:bg-slate-100 active:scale-95 text-xs font-semibold transition-all shadow-2xs cursor-pointer disabled:opacity-50"
                        title={
                          lang === "fr"
                            ? `Décocher la cotisation de ${s.beneficiaryName}`
                            : `Unmark contribution for ${s.beneficiaryName}`
                        }
                      >
                        <span className="material-symbols-outlined text-[15px] text-slate-500">undo</span>
                        <span>{lang === "fr" ? "Décocher" : "Unmark"}</span>
                      </button>
                    )}
                    {session.status !== "CLOSED" && (
                      <button
                        type="button"
                        onClick={() => scrollToAddMemberForm({ id: s.userId, name: s.name })}
                        className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-300 text-emerald-800 bg-emerald-50 hover:bg-emerald-100 active:scale-95 font-label-sm text-xs font-bold transition-all shadow-2xs cursor-pointer"
                        title={
                          lang === "fr"
                            ? `Ajouter un autre nom pour ${s.name} (classé à la fin)`
                            : `Add another name for ${s.name} (ranked at the end)`
                        }
                      >
                        <span className="material-symbols-outlined text-[15px]">person_add</span>
                        <span>{lang === "fr" ? "+ Nom" : "+ Name"}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openTransferModal(s)}
                      className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-300 text-indigo-700 bg-indigo-50 hover:bg-indigo-100 active:scale-95 font-label-sm text-xs font-bold transition-all shadow-2xs"
                      title={lang === "fr" ? `Transférer la part ${s.beneficiaryName} à un autre compte (ex: cousine)` : `Transfer slot ${s.beneficiaryName} to another user`}
                    >
                      <span className="material-symbols-outlined text-[16px]">swap_horiz</span>
                      <span>{lang === "fr" ? "Transférer" : "Transfer"}</span>
                    </button>
                    <Link
                      href={`/admin/support?with=${encodeURIComponent(s.userId)}&name=${encodeURIComponent(s.name || "")}`}
                      className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border border-primary/30 text-primary hover:bg-primary/10 font-label-sm text-xs font-semibold transition-colors"
                      title={lang === "fr" ? `Envoyer un message à ${s.name}` : `Send message to ${s.name}`}
                    >
                      <span className="material-symbols-outlined text-[15px]">chat</span>
                      <span>{lang === "fr" ? "Écrire" : "Chat"}</span>
                    </Link>
                    <button
                      type="button"
                      onClick={async () => {
                        const confirmMsg =
                          lang === "fr"
                            ? `Voulez-vous vraiment bannir ${s.name} ? Cette personne sera bannie de la plateforme et ne pourra plus se connecter avec son email ou son numéro de téléphone.`
                            : `Are you sure you want to ban ${s.name}? They will be banned from the platform and unable to log in with their email or phone number.`;
                        if (!window.confirm(confirmMsg)) return;
                        try {
                          const res = await fetch(`/api/admin/users/${s.userId}/ban`, {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ isBanned: true, reason: `Banni depuis la cotisation ${session?.title ?? session?.id}` }),
                          });
                          if (res.ok) {
                            alert(lang === "fr" ? "Membre banni avec succès." : "Member successfully banned.");
                            window.location.reload();
                          }
                        } catch (e) {
                          console.error("Ban error:", e);
                        }
                      }}
                      className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border border-error/30 text-error bg-error/5 hover:bg-error/15 font-label-sm text-xs transition-colors"
                      title={lang === "fr" ? `Bannir ${s.name}` : `Ban ${s.name}`}
                    >
                      <span className="material-symbols-outlined text-[14px]">block</span>
                      <span>{lang === "fr" ? "Bannir" : "Ban"}</span>
                    </button>
                  </div>
                </div>
              )))}
            </div>
          </section>

          {session.status !== "CLOSED" && (() => {
            const maxOfficialPos = session.slots.reduce(
              (max, sl) => Math.max(max, sl.officialPosition ?? 0),
              0,
            );
            const nextEndPosition = Math.max(maxOfficialPos, session.slots.length) + 1;
            const existingUserIds = new Set(session.slots.map((sl) => sl.userId));
            const isStarted = session.status !== "DRAFT";

            return (
              <section
                id="admin-add-member-section"
                className="bg-surface rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-outline-variant/40 p-4 transition-all"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
                  <h3 className="font-title-md text-title-md text-primary flex items-center gap-2">
                    <span className="material-symbols-outlined">person_add</span>
                    {isStarted
                      ? lang === "fr"
                        ? "Ajouter des noms dans la cotisation"
                        : "Add Names to Cotisation"
                      : t("addMemberManually")}
                  </h3>
                  {isStarted && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-900 border border-emerald-300 text-xs font-bold">
                      <span className="material-symbols-outlined text-[15px]">low_priority</span>
                      {lang === "fr"
                        ? `Classé à la fin (dès #${nextEndPosition})`
                        : `Ranked at end (from #${nextEndPosition})`}
                    </span>
                  )}
                </div>

                {isStarted && (
                  <div className="mb-4 p-3 rounded-xl bg-emerald-50/90 border border-emerald-200 text-emerald-950 text-xs sm:text-sm flex items-start gap-2.5">
                    <span className="material-symbols-outlined text-[18px] text-emerald-700 flex-shrink-0 mt-0.5">
                      info
                    </span>
                    <p className="leading-relaxed">
                      {lang === "fr"
                        ? `Cette cotisation a déjà commencé : les noms ajoutés ici prendront automatiquement les dernières places pour bouffer (à partir de la place #${nextEndPosition}), sans modifier l'ordre des membres précédents.`
                        : `This cotisation has already started: names added here will automatically take the last payout positions at the end (starting at place #${nextEndPosition}), without changing existing positions.`}
                    </p>
                  </div>
                )}

                {!selectedUser ? (
                  <div className="relative mb-3">
                    <input
                      value={userQuery}
                      onChange={(e) => setUserQuery(e.target.value)}
                      placeholder={t("searchUserPlaceholder")}
                      className="w-full border border-outline-variant rounded-lg px-3 py-2.5 font-label-md text-label-md bg-white"
                    />
                    {visibleUserResults.length > 0 && (
                      <div className="absolute z-10 mt-1 w-full bg-white border border-outline-variant rounded-lg shadow-md overflow-hidden max-h-64 overflow-y-auto divide-y divide-outline-variant/20">
                        {visibleUserResults.map((u) => {
                          const alreadyInSession = existingUserIds.has(u.id);
                          return (
                            <button
                              key={u.id}
                              type="button"
                              onClick={() => {
                                setSelectedUser({ id: u.id, name: u.name });
                                setUserResults([]);
                                setAddMemberResult(null);
                                setAddMemberIsError(false);
                                if (addNames.length === 1 && !addNames[0].trim()) {
                                  setAddNames([u.name]);
                                }
                              }}
                              className="w-full text-left px-3 py-2.5 hover:bg-surface-container-low flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <p className="font-label-md text-label-md text-on-surface font-semibold truncate">
                                  {u.name}
                                  {u.memberCode ? (
                                    <span className="ml-1.5 text-xs font-normal text-on-surface-variant">
                                      · {u.memberCode}
                                    </span>
                                  ) : null}
                                </p>
                                <p className="font-label-sm text-label-sm text-on-surface-variant truncate">
                                  {u.email}
                                  {u.phone ? ` · ${u.phone}` : ""}
                                </p>
                              </div>
                              {alreadyInSession && (
                                <span className="flex-shrink-0 px-2 py-0.5 rounded-full bg-primary/10 text-primary text-[11px] font-bold">
                                  {lang === "fr" ? "Déjà membre (+ noms)" : "Existing (+ names)"}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col gap-3 mb-3">
                    <div className="flex items-center justify-between bg-surface-container-lowest border border-outline-variant/40 rounded-lg px-3 py-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-label-md text-label-md font-bold text-on-surface truncate">
                          {selectedUser.name}
                        </span>
                        {existingUserIds.has(selectedUser.id) && (
                          <span className="px-2 py-0.5 rounded-full bg-primary/10 text-primary text-[11px] font-bold">
                            {lang === "fr" ? "Ajout de nom(s) supplémentaire(s)" : "Adding extra name(s)"}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedUser(null);
                          setAddSlotCount(1);
                          setAddNames([""]);
                        }}
                        className="text-outline hover:text-error cursor-pointer"
                        aria-label={t("cancel")}
                      >
                        <span className="material-symbols-outlined text-[18px]">close</span>
                      </button>
                    </div>
                    <select
                      value={addSlotCount}
                      onChange={(e) => handleAddSlotCountChange(Number(e.target.value))}
                      className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md bg-white"
                    >
                      {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((opt) => (
                        <option key={opt} value={opt}>
                          {opt} {opt !== 1 ? t("slots") : t("slot")}
                        </option>
                      ))}
                    </select>
                    {addNames.map((name, i) => (
                      <div key={i} className="flex items-center gap-2">
                        {isStarted && (
                          <span className="px-2.5 py-2 rounded-lg bg-primary/10 text-primary font-bold text-xs flex-shrink-0">
                            #{nextEndPosition + i}
                          </span>
                        )}
                        <input
                          value={name}
                          onChange={(e) =>
                            setAddNames((current) => current.map((n, idx) => (idx === i ? e.target.value : n)))
                          }
                          placeholder={`${t("beneficiaryName")} — ${t("slot")} ${i + 1}`}
                          className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md bg-white"
                        />
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={addMemberManually}
                      disabled={addingMember || addNames.some((n) => !n.trim())}
                      className="w-full bg-primary text-on-primary font-label-md text-label-md font-bold py-2.5 rounded-lg hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      {addingMember
                        ? t("recordingEllipsis")
                        : isStarted
                          ? lang === "fr"
                            ? addSlotCount > 1
                              ? `Ajouter ces ${addSlotCount} noms à la fin (#${nextEndPosition} à #${nextEndPosition + addSlotCount - 1})`
                              : `Ajouter ce nom à la fin (Place #${nextEndPosition})`
                            : addSlotCount > 1
                              ? `Add ${addSlotCount} names at the end (#${nextEndPosition}–#${nextEndPosition + addSlotCount - 1})`
                              : `Add name at the end (Place #${nextEndPosition})`
                          : t("addMemberManually")}
                    </button>
                  </div>
                )}
                {addMemberResult && (
                  <div
                    className={`mt-2 p-2.5 rounded-lg text-xs sm:text-sm font-medium ${
                      addMemberIsError
                        ? "bg-error-container/30 border border-error/30 text-error"
                        : "bg-emerald-50 border border-emerald-200 text-emerald-900"
                    }`}
                  >
                    {addMemberResult}
                  </div>
                )}
              </section>
            );
          })()}
        </div>
      )}

      {activeTab === "payments" && (
        <div className="flex flex-col gap-stack-gap-lg">
          {/* Section: Preuves de paiement en attente (uniquement lorsque le réseau dérange) */}
          {(() => {
            if (pendingProofTransactions.length === 0) {
              return (
                <section className="bg-surface rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-outline-variant/40 p-4 flex items-center gap-3">
                  <span className="material-symbols-outlined text-emerald-600 text-2xl flex-shrink-0">
                    verified
                  </span>
                  <div>
                    <h3 className="font-title-sm text-sm font-bold text-on-surface">
                      {t("pendingPaymentProofs")}
                    </h3>
                    <p className="text-xs text-on-surface-variant mt-0.5">
                      {t("noPendingProofs")}{" "}
                      {lang === "fr"
                        ? "Lorsque le réseau Mobile Money / Orange Money fonctionne normalement, les cotisations se cochent automatiquement."
                        : "When Mobile Money / Orange Money works normally, contributions are checked automatically."}
                    </p>
                  </div>
                </section>
              );
            }

            // Group multi-name proofs submitted together by the same member
            const groupsMap = new Map<
              string,
              {
                key: string;
                memberName: string;
                payerPhone: string | null;
                proofUploadedAt: string | null;
                images: string[];
                items: Transaction[];
              }
            >();

            for (const tx of pendingProofTransactions) {
              const images =
                tx.proofImageUrls && tx.proofImageUrls.length > 0
                  ? tx.proofImageUrls
                  : tx.proofImageUrl
                    ? [tx.proofImageUrl]
                    : [];
              const batchKey = `${tx.memberUserId || tx.memberName}::${images[0] || tx.id}`;
              const existingGroup = groupsMap.get(batchKey);
              if (existingGroup) {
                existingGroup.items.push(tx);
                for (const img of images) {
                  if (!existingGroup.images.includes(img)) existingGroup.images.push(img);
                }
              } else {
                groupsMap.set(batchKey, {
                  key: batchKey,
                  memberName: tx.memberName,
                  payerPhone: tx.payerPhone ?? null,
                  proofUploadedAt: tx.proofUploadedAt ?? null,
                  images: [...images],
                  items: [tx],
                });
              }
            }

            const proofGroups = [...groupsMap.values()];

            return (
              <section className="bg-surface rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border-2 border-amber-400 p-4">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="font-title-md text-title-md text-primary flex items-center gap-2">
                    <span className="material-symbols-outlined text-amber-600">add_photo_alternate</span>
                    {t("pendingPaymentProofs")}
                  </h3>
                  <span className="bg-amber-100 text-amber-950 font-bold text-xs px-2.5 py-1 rounded-full border border-amber-300">
                    {pendingProofTransactions.length} {lang === "fr" ? "nom(s) à vérifier" : "name(s) to check"}
                  </span>
                </div>
                <p className="text-xs text-on-surface-variant mb-4">
                  {lang === "fr"
                    ? "Captures envoyées suite à une indisponibilité réseau. Vérifiez les images, cochez le(s) nom(s) payé(s) par le membre puis acceptez ou rejetez :"
                    : "Screenshots sent after a network outage. Review the images, check the member's paid name(s), then accept or reject:"}
                </p>

                <div className="flex flex-col gap-4">
                  {proofGroups.map((group) => {
                    const checkedItems = group.items.filter((item) => !uncheckedProofTxIds[item.id]);
                    const checkedIds = checkedItems.map((item) => item.id);
                    const checkedTotal = checkedItems.reduce((sum, item) => sum + item.amount, 0);
                    const allGroupIds = group.items.map((item) => item.id);
                    const isBusy = validatingProofKey === group.key;

                    return (
                      <div
                        key={group.key}
                        className="p-4 rounded-xl border border-outline-variant bg-surface-container-lowest flex flex-col gap-3 shadow-xs"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-outline-variant/40 pb-2.5">
                          <div>
                            <p className="font-bold text-sm text-on-surface">
                              {group.memberName}
                              {group.payerPhone && (
                                <span className="font-normal text-xs text-on-surface-variant">
                                  {" "}
                                  · Tél : {group.payerPhone}
                                </span>
                              )}
                            </p>
                            {group.proofUploadedAt && (
                              <p className="text-[11px] text-on-surface-variant/80">
                                {lang === "fr" ? "Envoyé le " : "Sent on "}
                                {new Date(group.proofUploadedAt).toLocaleString(
                                  lang === "fr" ? "fr-FR" : "en-GB",
                                  { timeZone: "Africa/Douala" },
                                )}
                              </p>
                            )}
                          </div>
                          <span className="text-xs font-bold text-primary bg-primary/10 px-2.5 py-1 rounded-lg self-start sm:self-center">
                            {checkedItems.length}/{group.items.length}{" "}
                            {lang === "fr" ? "nom(s) coché(s)" : "checked"} · {formatXAF(checkedTotal)}
                          </span>
                        </div>

                        {/* Uploaded screenshots gallery */}
                        {group.images.length > 0 && (
                          <div className="flex flex-wrap gap-2.5">
                            {group.images.map((imgUrl, idx) => (
                              <button
                                key={`${imgUrl}-${idx}`}
                                type="button"
                                onClick={() => setLightboxImageUrl(imgUrl)}
                                className="relative group block rounded-lg overflow-hidden border border-outline-variant hover:border-primary transition-colors cursor-pointer"
                                title={t("viewProofImage")}
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={imgUrl}
                                  alt={`Capture ${idx + 1}`}
                                  className="w-24 h-24 sm:w-28 sm:h-28 object-cover"
                                />
                                <span className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white text-xs font-bold transition-opacity">
                                  <span className="material-symbols-outlined text-[20px]">zoom_in</span>
                                </span>
                                {group.images.length > 1 && (
                                  <span className="absolute bottom-1 right-1 bg-black/70 text-white text-[10px] font-bold px-1.5 py-0.5 rounded">
                                    {idx + 1}/{group.images.length}
                                  </span>
                                )}
                              </button>
                            ))}
                          </div>
                        )}

                        {/* Checkboxes for member's name(s) */}
                        <div className="flex flex-col gap-1.5 bg-white rounded-lg p-2.5 border border-outline-variant/60">
                          <span className="text-[11px] font-bold text-on-surface-variant uppercase tracking-wide">
                            {lang === "fr"
                              ? "Cocher le(s) nom(s) qui ont payé :"
                              : "Check the name(s) that paid:"}
                          </span>
                          {group.items.map((item) => {
                            const isChecked = !uncheckedProofTxIds[item.id];
                            return (
                              <label
                                key={item.id}
                                className={`flex items-center justify-between gap-2 p-2 rounded-lg border cursor-pointer transition-colors ${
                                  isChecked
                                    ? "border-emerald-400 bg-emerald-50/60"
                                    : "border-outline-variant/50 bg-surface-container-low/50 opacity-75"
                                }`}
                              >
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={() => toggleProofTxChecked(item.id)}
                                    className="w-4 h-4 accent-emerald-600 rounded cursor-pointer flex-shrink-0"
                                  />
                                  <span className="font-bold text-sm text-on-surface truncate">
                                    {item.beneficiaryName}
                                  </span>
                                </div>
                                <span className="text-xs font-bold text-emerald-800 flex-shrink-0">
                                  {formatXAF(item.amount)}
                                </span>
                              </label>
                            );
                          })}
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => handleRejectProofGroup(group.key, allGroupIds)}
                            disabled={isBusy}
                            className="px-3.5 py-2 rounded-lg border border-error/40 text-error hover:bg-error/5 text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            {t("rejectProofAction")}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleApproveProofGroup(group.key, checkedIds)}
                            disabled={isBusy || checkedIds.length === 0}
                            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white text-xs font-bold transition-all flex items-center gap-1.5 shadow-xs disabled:opacity-50 cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-[16px]">check_box</span>
                            {isBusy
                              ? lang === "fr"
                                ? "Validation..."
                                : "Validating..."
                              : `${t("acceptAndCheckNamesAction")} (${checkedIds.length})`}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })()}

          {/* Information : Paramètres globaux de paiement et suspension opérateur */}
          <div className="bg-surface rounded-xl border border-outline-variant/30 p-3.5 flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-on-surface-variant">
              <span className="material-symbols-outlined text-[18px] text-primary">tune</span>
              <span>
                {lang === "fr"
                  ? "Les modes de paiement et la suspension temporaire des opérateurs (Orange / MTN) s'appliquent à l'ensemble du système."
                  : "Payment methods and operator suspensions apply system-wide."}
              </span>
            </div>
            <Link
              href="/admin/settings"
              className="text-primary hover:underline font-bold flex items-center gap-1 flex-shrink-0"
            >
              <span>{lang === "fr" ? "Paramètres système" : "System settings"}</span>
              <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
            </Link>
          </div>

          {lightboxImageUrl && (
            <div
              className="fixed inset-0 z-50 bg-black/80 flex flex-col items-center justify-center p-4"
              onClick={() => setLightboxImageUrl(null)}
            >
              <div
                className="relative max-w-2xl w-full max-h-[88vh] flex flex-col items-center gap-3"
                onClick={(e) => e.stopPropagation()}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={lightboxImageUrl}
                  alt="Capture de paiement"
                  className="max-h-[78vh] w-auto max-w-full rounded-xl shadow-2xl border border-white/20 object-contain bg-black"
                />
                <div className="flex items-center gap-3">
                  <a
                    href={lightboxImageUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="px-4 py-2 rounded-lg bg-white text-slate-900 text-xs font-bold hover:bg-slate-100"
                  >
                    {lang === "fr" ? "Ouvrir en plein écran" : "Open full size"}
                  </a>
                  <button
                    type="button"
                    onClick={() => setLightboxImageUrl(null)}
                    className="px-4 py-2 rounded-lg bg-error text-white text-xs font-bold hover:opacity-90 cursor-pointer"
                  >
                    {t("cancelAction")}
                  </button>
                </div>
              </div>
            </div>
          )}

          <section className="bg-surface rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] p-4">
            <h3 className="font-title-md text-title-md text-primary flex items-center gap-2 mb-4">
              <span className="material-symbols-outlined">receipt_long</span>
              {t("transactionHistory")}
            </h3>
            {transactions.length === 0 ? (
              <p className="font-label-sm text-label-sm text-on-surface-variant">{t("noneYet")}</p>
            ) : (
              <div className="overflow-x-auto">
                <div className="flex flex-col gap-0 min-w-[480px]">
                  {transactions.map((tx, i) => (
                    <div key={tx.id} className={`flex items-center justify-between p-3 ${i < transactions.length - 1 ? "border-b border-outline-variant/30" : ""}`}>
                      <div className="min-w-0">
                        <p className="font-label-md text-label-md text-on-surface truncate">
                          {tx.beneficiaryName} ({tx.memberName})
                        </p>
                        <p className="font-label-sm text-label-sm text-on-surface-variant truncate">
                          {tx.paidByName && tx.paidByName !== tx.memberName ? `${t("paidByLabel")} ${tx.paidByName} · ` : ""}
                          {tx.paidAt ? new Date(tx.paidAt).toLocaleString("en-GB", { timeZone: "Africa/Douala" }) : t("pending")}
                        </p>
                        {tx.proofImageUrl && (
                          <a
                            href={tx.proofImageUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline mt-0.5"
                          >
                            <span className="material-symbols-outlined text-[14px]">image</span>
                            {t("viewProofImage")}
                          </a>
                        )}
                      </div>
                      <div className="text-right flex-shrink-0 ml-2">
                        <p className="font-numeric-data text-[14px] text-on-surface">{formatXAF(tx.amount)}</p>
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-md font-label-sm text-label-sm ${
                            tx.status === "PAID" ? "bg-[#d1fae5] text-[#065f46]" : "bg-secondary-fixed text-on-secondary-fixed-variant"
                          }`}
                        >
                          {t(CONTRIBUTION_STATUS_KEY[tx.status] ?? "pending")}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

        </div>
      )}

      {activeTab === "foodTurn" && (
        <section className="bg-surface rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] p-4 flex flex-col gap-6">
          {/* Formulaire de virement direct Fapshi */}
          <div id="direct-payout-form-container" className="bg-surface-container-lowest border border-outline-variant/60 rounded-xl p-5 shadow-sm transition-all duration-300">
            <h4 className="font-title-md text-title-md text-primary flex items-center gap-2">
              <span className="material-symbols-outlined text-primary">send_money</span>
              {t("directPayoutTitle")}
            </h4>
            <p className="font-body-sm text-body-sm text-on-surface-variant mt-1">
              {t("directPayoutSubtitle")}
            </p>

            <form onSubmit={executeDirectPayout} className="mt-4 flex flex-col gap-4">
              <div>
                <label className="block font-label-sm text-label-sm text-on-surface font-semibold mb-1">
                  {t("selectBeneficiarySlot")}
                </label>
                <select
                  value={directPayoutSlotId}
                  onChange={(e) => handleSelectDirectPayoutSlot(e.target.value)}
                  className="w-full bg-surface border border-outline-variant rounded-lg p-2.5 font-body-md text-body-md text-on-surface focus:outline-none focus:border-primary"
                  required
                >
                  <option value="">-- {t("selectBeneficiarySlot")} --</option>
                  {(session?.slots ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      #{s.officialPosition ?? "?"} — {s.beneficiaryName} ({s.name})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block font-label-sm text-label-sm text-on-surface font-semibold mb-1">
                    {t("payoutAccountNameInput")}
                  </label>
                  <input
                    type="text"
                    value={directPayoutName}
                    onChange={(e) => setDirectPayoutName(e.target.value)}
                    placeholder="Ex: Jean Dupont"
                    className="w-full bg-surface border border-outline-variant rounded-lg p-2.5 font-body-md text-body-md text-on-surface focus:outline-none focus:border-primary"
                    required
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="font-label-sm text-label-sm text-on-surface font-semibold">
                      {t("payoutPhoneInput")}
                    </label>
                    {(() => {
                      const digits = directPayoutPhone.replace(/\D/g, "").replace(/^237/, "");
                      const provider = detectMobileMoneyProvider(digits);
                      if (provider === "MTN") {
                        return (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-[#FFCC00] text-black">
                            MTN Mobile Money
                          </span>
                        );
                      }
                      if (provider === "ORANGE") {
                        return (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-[#FF6600] text-white">
                            Orange Money
                          </span>
                        );
                      }
                      return null;
                    })()}
                  </div>
                  <input
                    type="tel"
                    value={directPayoutPhone}
                    onChange={(e) => setDirectPayoutPhone(e.target.value)}
                    placeholder="Ex: 677123456 ou 699123456"
                    className="w-full bg-surface border border-outline-variant rounded-lg p-2.5 font-body-md text-body-md text-on-surface focus:outline-none focus:border-primary"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block font-label-sm text-label-sm text-on-surface font-semibold mb-1">
                  {t("payoutAmountInput")}
                </label>
                <input
                  type="number"
                  value={directPayoutAmount}
                  onChange={(e) => setDirectPayoutAmount(e.target.value)}
                  className="w-full bg-surface border border-outline-variant rounded-lg p-2.5 font-body-md text-body-md text-on-surface focus:outline-none focus:border-primary"
                  required
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="block font-label-sm text-label-sm text-on-surface font-semibold">
                  {lang === "fr" ? "Canal d'envoi des fonds :" : "Disbursement channel:"}
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setDirectPayoutChannel("DIRECT")}
                    className={`p-2.5 rounded-lg border text-left flex items-center justify-between transition-all ${
                      directPayoutChannel === "DIRECT"
                        ? "border-emerald-600 bg-emerald-50 text-emerald-950 font-semibold ring-1 ring-emerald-500"
                        : "border-slate-200 bg-surface text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="material-symbols-outlined text-[18px] text-emerald-700">phone_android</span>
                      <span className="text-xs">{lang === "fr" ? "Virement via mon numéro" : "Direct via my phone"}</span>
                    </div>
                    {directPayoutChannel === "DIRECT" && (
                      <span className="material-symbols-outlined text-emerald-700 text-[16px]">check</span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDirectPayoutChannel("FAPSHI")}
                    className={`p-2.5 rounded-lg border text-left flex items-center justify-between transition-all ${
                      directPayoutChannel === "FAPSHI"
                        ? "border-emerald-600 bg-emerald-50 text-emerald-950 font-semibold ring-1 ring-emerald-500"
                        : "border-slate-200 bg-surface text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="material-symbols-outlined text-[18px] text-emerald-700">bolt</span>
                      <span className="text-xs">{lang === "fr" ? "Compte Fapshi (Auto)" : "Fapshi Account (Auto)"}</span>
                    </div>
                    {directPayoutChannel === "FAPSHI" && (
                      <span className="material-symbols-outlined text-emerald-700 text-[16px]">check</span>
                    )}
                  </button>
                </div>
              </div>

              {directPayoutError && (
                <div className="p-3 bg-error-container text-on-error-container rounded-lg text-sm font-medium flex items-center gap-2">
                  <span className="material-symbols-outlined text-error text-[18px]">error</span>
                  <span>{directPayoutError}</span>
                </div>
              )}

              {directPayoutResult && (
                <div className="p-3 bg-[#d1fae5] border border-[#10b981]/30 text-[#065f46] rounded-lg text-sm font-medium flex items-center gap-2">
                  <span className="material-symbols-outlined text-[#059669] text-[18px]">check_circle</span>
                  <span>{directPayoutResult}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={directPayoutLoading || !directPayoutSlotId || !directPayoutPhone || !directPayoutName}
                className={`w-full sm:w-auto self-start font-label-md text-label-md px-6 py-2.5 rounded-lg hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-2 transition-opacity ${
                  directPayoutChannel === "DIRECT"
                    ? "bg-emerald-700 text-white hover:bg-emerald-800"
                    : "bg-primary text-on-primary hover:opacity-90"
                }`}
              >
                {directPayoutLoading ? (
                  <>
                    <LoadingSpinner className="w-4 h-4 text-white" />
                    <span>{t("sendingPayout")}</span>
                  </>
                ) : directPayoutChannel === "DIRECT" ? (
                  <>
                    <span className="material-symbols-outlined text-[18px]">check_circle</span>
                    <span>{lang === "fr" ? "Valider le virement direct" : "Validate direct payout"}</span>
                  </>
                ) : (
                  <>
                    <span className="material-symbols-outlined text-[18px]">payments</span>
                    <span>{t("sendFapshiPayout")}</span>
                  </>
                )}
              </button>
            </form>
          </div>

          <div>
            <h3 className="font-title-md text-title-md text-primary flex items-center gap-2 mb-4">
              <span className="material-symbols-outlined">restaurant</span>
              {t("foodTurnTab")}
            </h3>
          {payoutClaims.length === 0 ? (
            <p className="font-label-sm text-label-sm text-on-surface-variant">{t("noFoodTurnRequests")}</p>
          ) : (
            <div className="flex flex-col gap-3">
              {payoutClaims.map((c) => {
                const needsAction = c.status !== "CONFIRMED";
                return (
                  <div
                    key={c.id}
                    className={
                      needsAction
                        ? "rounded-lg p-4 flex flex-col gap-2 border-2 border-error/40 bg-error-container/20"
                        : "rounded-lg p-3 flex flex-col gap-2 bg-surface-container-lowest"
                    }
                  >
                    {needsAction && (
                      <div className="flex items-center gap-2 text-error font-label-sm text-label-sm font-bold">
                        <span className="material-symbols-outlined text-[18px]">warning</span>
                        {t("foodTurnActionRequired")}
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="min-w-0">
                        <p className="font-label-md text-label-md text-on-surface truncate font-bold">
                          {c.beneficiaryName} ({c.memberName})
                        </p>
                        {c.dueDate && (
                          <p className="text-[11px] font-semibold text-primary/80 mt-0.5">
                            {lang === "fr"
                              ? `Tour du ${formatShortDate(c.dueDate)}`
                              : `Round of ${formatShortDate(c.dueDate)}`}
                          </p>
                        )}
                      </div>
                      <div className="text-right flex-shrink-0 ml-2">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-md font-label-sm text-label-sm ${
                            c.status === "CONFIRMED" ? "bg-[#d1fae5] text-[#065f46]" : "bg-secondary-container/40 text-on-secondary-container"
                          }`}
                        >
                          {t(PAYOUT_CLAIM_STATUS_KEY[c.status])}
                        </span>
                        {c.status === "CONFIRMED" && (
                          <p className="font-label-sm text-label-sm text-on-surface-variant mt-0.5">
                            {t("outstandingZero")}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Suivi horodaté complet du versement (1er versement & totalité reçue) */}
                    {(c.status === "CONFIRMED" || c.status === "RELEASED" || (c.walletCredits && c.walletCredits.length > 0)) && (() => {
                      const expectedPot = c.expectedTotalPot ?? c.pot ?? c.netPayout ?? 0;
                      const currentPot = c.pot ?? c.netPayout ?? 0;
                      const remainingToReceive = c.status === "CONFIRMED" ? 0 : Math.max(0, expectedPot - currentPot);
                      const lastCredit = c.walletCredits && c.walletCredits.length > 0 ? c.walletCredits[c.walletCredits.length - 1] : null;
                      const completedAtIso = c.status === "CONFIRMED" ? (c.memberConfirmedAt || lastCredit?.createdAt || c.releasedAt) : null;

                      return (
                        <div
                          className={`rounded-lg border p-3 text-xs flex flex-col gap-1.5 ${
                            c.status === "CONFIRMED"
                              ? "bg-emerald-50/90 border-emerald-300 text-emerald-950"
                              : "bg-amber-50/90 border-amber-300 text-amber-950"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="font-bold flex items-center gap-1.5">
                              <span className="material-symbols-outlined text-[16px]">
                                {c.status === "CONFIRMED" ? "verified" : "schedule"}
                              </span>
                              {c.status === "CONFIRMED"
                                ? lang === "fr"
                                  ? `Totalité reçue${completedAtIso ? ` le ${formatDateTimeCmr(completedAtIso)}` : ""}`
                                  : `Full pot received${completedAtIso ? ` on ${formatDateTimeCmr(completedAtIso)}` : ""}`
                                : lang === "fr"
                                  ? `Versement partiel reçu${c.releasedAt ? ` le ${formatDateTimeCmr(c.releasedAt)}` : ""} · En attente du reste`
                                  : `Partial payout received${c.releasedAt ? ` on ${formatDateTimeCmr(c.releasedAt)}` : ""} · Balance pending`}
                            </span>
                            {c.netPayout !== null && (
                              <span className="font-extrabold tabular-nums">
                                {formatXAF(c.netPayout)}
                                {c.status === "RELEASED" && remainingToReceive > 0
                                  ? ` / ${formatXAF(expectedPot)}`
                                  : ""}
                              </span>
                            )}
                          </div>

                          {c.status === "RELEASED" && remainingToReceive > 0 && (
                            <p className="text-[11px] font-semibold text-amber-900">
                              {lang === "fr"
                                ? `Déjà crédité : ${formatXAF(c.netPayout ?? currentPot)} · Reste attendu des retardataires : ${formatXAF(remainingToReceive)}`
                                : `Already credited: ${formatXAF(c.netPayout ?? currentPot)} · Remaining from latecomers: ${formatXAF(remainingToReceive)}`}
                            </p>
                          )}

                          {c.deducted !== undefined && c.deducted > 0 && (
                            <p className="text-[11px] opacity-85">
                              {lang === "fr"
                                ? `Retenue (prêt / cotisation) : ${formatXAF(c.deducted)}`
                                : `Deducted (loan / contribution): ${formatXAF(c.deducted)}`}
                            </p>
                          )}

                          {c.walletCredits && c.walletCredits.length > 0 && (
                            <div className="mt-1 pt-1.5 border-t border-black/10 flex flex-col gap-1">
                              {c.walletCredits.map((wc) => (
                                <div key={wc.id} className="flex items-center justify-between gap-2 text-[11px]">
                                  <span className="truncate">
                                    •{" "}
                                    {wc.stage === "SUPPLEMENT"
                                      ? lang === "fr"
                                        ? "Complément final reçu"
                                        : "Final supplement received"
                                      : wc.stage === "PARTIAL_18H31"
                                        ? lang === "fr"
                                          ? "1er versement (18h31)"
                                          : "1st partial payout (18:31)"
                                        : lang === "fr"
                                          ? "Crédit total sur Portefeuille"
                                          : "Full Wallet credit"}{" "}
                                    <span className="opacity-80">
                                      ({formatDateTimeCmr(wc.createdAt)})
                                    </span>
                                  </span>
                                  <span className="font-bold tabular-nums flex-shrink-0">
                                    +{formatXAF(wc.amount)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* Coordonnees Fapshi avec boutons copier */}
                    <div className="rounded-lg border border-slate-200 bg-white p-3 flex flex-col gap-2.5 shadow-2xs">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <div className="flex items-center gap-2 flex-wrap text-sm">
                          <span className="text-slate-500 font-medium">{t("payoutAccountNameLabel")}:</span>
                          <span className="font-bold text-slate-900">{c.payoutAccountName}</span>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => handleCopy(c.payoutAccountName, `claim-name-${c.id}`, e)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-semibold transition-colors ${
                            copiedKey === `claim-name-${c.id}`
                              ? "bg-emerald-600 text-white"
                              : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                          }`}
                        >
                          <span className="material-symbols-outlined text-[14px]">
                            {copiedKey === `claim-name-${c.id}` ? "check" : "content_copy"}
                          </span>
                          {copiedKey === `claim-name-${c.id}` ? t("copied") : t("copyAccountName")}
                        </button>
                      </div>

                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <div className="flex items-center gap-2 flex-wrap text-sm">
                          <span className="text-slate-500 font-medium">{t("payoutPhoneLabel")}:</span>
                          <span className="font-bold font-numeric-data text-slate-900">{c.payoutPhone}</span>
                          {(() => {
                            const digits = (c.payoutPhone || "").replace(/\D/g, "").replace(/^237/, "");
                            const p = detectMobileMoneyProvider(digits);
                            if (p === "MTN") {
                              return (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-bold bg-[#FFCC00] text-black">
                                  MTN MoMo
                                </span>
                              );
                            }
                            if (p === "ORANGE") {
                              return (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-bold bg-[#FF6600] text-white">
                                  Orange Money
                                </span>
                              );
                            }
                            return null;
                          })()}
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            const digits = (c.payoutPhone || "").replace(/\D/g, "").replace(/^237/, "");
                            handleCopy(digits, `claim-phone-${c.id}`, e);
                          }}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-semibold transition-colors ${
                            copiedKey === `claim-phone-${c.id}`
                              ? "bg-emerald-600 text-white"
                              : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                          }`}
                        >
                          <span className="material-symbols-outlined text-[14px]">
                            {copiedKey === `claim-phone-${c.id}` ? "check" : "content_copy"}
                          </span>
                          {copiedKey === `claim-phone-${c.id}` ? t("copied") : t("copyAccountNumber")}
                        </button>
                      </div>

                      {c.fapshiTransId && (
                        <div className="flex items-center justify-between flex-wrap gap-2 text-xs bg-slate-50 p-2.5 rounded-lg border border-slate-200">
                          <div className="flex items-center gap-1.5 font-mono text-slate-700">
                            <span className="material-symbols-outlined text-[15px] text-primary">tag</span>
                            <span><strong>Réf :</strong> {c.fapshiTransId}</span>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => handleCopy(c.fapshiTransId!, `claim-ref-${c.id}`, e)}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold transition-colors ${
                              copiedKey === `claim-ref-${c.id}`
                                ? "bg-emerald-600 text-white"
                                : "bg-white text-slate-700 border border-slate-300 hover:bg-slate-100"
                            }`}
                          >
                            <span className="material-symbols-outlined text-[13px]">
                              {copiedKey === `claim-ref-${c.id}` ? "check" : "content_copy"}
                            </span>
                            {copiedKey === `claim-ref-${c.id}` ? t("copied") : t("copy")}
                          </button>
                        </div>
                      )}

                      {c.status !== "CONFIRMED" && (
                        <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={() => handleMarkPotBouffed(c.membershipSlotId ?? c.id, c.beneficiaryName)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 text-white hover:bg-emerald-800 text-xs font-bold transition-colors cursor-pointer active:scale-95 shadow-xs"
                          >
                            <span className="material-symbols-outlined text-[16px]">restaurant</span>
                            <span>{lang === "fr" ? "A bouffé son argent" : "Mark pot received"}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleFillIntoDirectPayout(c)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100 text-xs font-semibold transition-colors"
                          >
                            <span className="material-symbols-outlined text-[16px] text-emerald-600">input</span>
                            {t("fillInPayoutForm")}
                          </button>
                        </div>
                      )}
                    </div>

                    {c.status === "DETAILS_SUBMITTED" && reviewingClaimId !== c.id && (
                      <button
                        onClick={() => reviewClaim(c.id)}
                        disabled={loadingPreview}
                        className="bg-primary text-on-primary font-label-sm text-label-sm px-3 py-2 rounded-lg hover:opacity-90 disabled:opacity-50"
                      >
                        {t("reviewAndExecute")}
                      </button>
                    )}
                    {c.status === "RELEASED" && (
                      <button
                        onClick={() => confirmOverride(c.id)}
                        disabled={confirmingOverrideId === c.id}
                        className="border border-outline-variant text-on-surface-variant font-label-sm text-label-sm px-3 py-2 rounded-lg hover:bg-surface disabled:opacity-50"
                      >
                        {t("markAsConfirmed")}
                      </button>
                    )}
                    {reviewingClaimId === c.id && payoutPreview && (
                      <div className="bg-white rounded-lg p-4 flex flex-col gap-3 border border-outline-variant shadow-sm">
                        <h4 className="font-label-md text-label-md font-bold text-on-surface">{t("payoutPreviewTitle")}</h4>
                        <div className="flex justify-between">
                          <span className="font-label-sm text-label-sm text-on-surface-variant">{t("beneficiaryOnFileLabel")}</span>
                          <span className="font-label-md text-label-md font-semibold text-on-surface">
                            {payoutPreview.beneficiaryName} ({payoutPreview.memberName})
                          </span>
                        </div>
                        {/* Affichage clair des deux comptes (MTN & ORANGE) */}
                        <div className="flex flex-col gap-2">
                          <span className="text-xs font-bold text-slate-800">
                            {lang === "fr" ? "Coordonnées de virement fournies par le membre :" : "Payout details submitted by member:"}
                          </span>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            {/* CARTE MTN */}
                            {(() => {
                              const mtnNum = (payoutPreview.payoutMtnPhone || (detectMobileMoneyProvider(payoutPreview.payoutPhone) === "MTN" ? payoutPreview.payoutPhone : "")).replace(/\D/g, "").slice(-9);
                              const mtnAcc = payoutPreview.payoutMtnName || payoutPreview.payoutAccountName;
                              return (
                                <div
                                  onClick={() => setSelectedPayoutOperator("MTN")}
                                  className={`rounded-xl border p-3 flex flex-col justify-between gap-2 cursor-pointer transition-all ${
                                    selectedPayoutOperator === "MTN"
                                      ? "border-amber-500 bg-amber-50/90 ring-2 ring-amber-400/40 shadow-xs"
                                      : "border-slate-200 bg-slate-50/70 hover:bg-slate-100"
                                  }`}
                                >
                                  <div className="flex items-center justify-between">
                                    <span className="inline-flex items-center gap-1 rounded bg-[#FFCC00] px-2 py-0.5 text-[11px] font-bold text-black shadow-2xs">
                                      MTN MoMo
                                    </span>
                                    <span className="text-xs font-bold text-slate-700 flex items-center gap-1">
                                      <input
                                        type="radio"
                                        name="payout-op-select"
                                        checked={selectedPayoutOperator === "MTN"}
                                        onChange={() => setSelectedPayoutOperator("MTN")}
                                        className="accent-amber-500"
                                      />
                                      {selectedPayoutOperator === "MTN" ? (lang === "fr" ? "Sélectionné" : "Selected") : (lang === "fr" ? "Choisir" : "Select")}
                                    </span>
                                  </div>
                                  <div>
                                    <span className="text-[11px] text-slate-500 block">Numéro MTN :</span>
                                    <div className="flex items-center justify-between">
                                      <span className="text-sm font-bold font-numeric-data text-slate-900">
                                        {mtnNum ? `+237 ${mtnNum}` : "Non spécifié"}
                                      </span>
                                      {mtnNum && (
                                        <button
                                          type="button"
                                          onClick={(e) => handleCopy(mtnNum, `prev-mtn-phone-${c.id}`, e)}
                                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100"
                                        >
                                          <span className="material-symbols-outlined text-[13px]">
                                            {copiedKey === `prev-mtn-phone-${c.id}` ? "check" : "content_copy"}
                                          </span>
                                          {copiedKey === `prev-mtn-phone-${c.id}` ? t("copied") : t("copy")}
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                  <div>
                                    <span className="text-[11px] text-slate-500 block">Nom sur le compte MTN :</span>
                                    <div className="flex items-center justify-between">
                                      <span className="text-xs font-semibold text-slate-900 truncate">{mtnAcc}</span>
                                      {mtnAcc && (
                                        <button
                                          type="button"
                                          onClick={(e) => handleCopy(mtnAcc, `prev-mtn-name-${c.id}`, e)}
                                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100"
                                        >
                                          <span className="material-symbols-outlined text-[13px]">
                                            {copiedKey === `prev-mtn-name-${c.id}` ? "check" : "content_copy"}
                                          </span>
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              );
                            })()}

                            {/* CARTE ORANGE */}
                            {(() => {
                              const orangeNum = (payoutPreview.payoutOrangePhone || (detectMobileMoneyProvider(payoutPreview.payoutPhone) === "ORANGE" ? payoutPreview.payoutPhone : "")).replace(/\D/g, "").slice(-9);
                              const orangeAcc = payoutPreview.payoutOrangeName || payoutPreview.payoutAccountName;
                              return (
                                <div
                                  onClick={() => setSelectedPayoutOperator("ORANGE")}
                                  className={`rounded-xl border p-3 flex flex-col justify-between gap-2 cursor-pointer transition-all ${
                                    selectedPayoutOperator === "ORANGE"
                                      ? "border-orange-500 bg-orange-50/90 ring-2 ring-orange-400/40 shadow-xs"
                                      : "border-slate-200 bg-slate-50/70 hover:bg-slate-100"
                                  }`}
                                >
                                  <div className="flex items-center justify-between">
                                    <span className="inline-flex items-center gap-1 rounded bg-[#FF6600] px-2 py-0.5 text-[11px] font-bold text-white shadow-2xs">
                                      Orange Money
                                    </span>
                                    <span className="text-xs font-bold text-slate-700 flex items-center gap-1">
                                      <input
                                        type="radio"
                                        name="payout-op-select"
                                        checked={selectedPayoutOperator === "ORANGE"}
                                        onChange={() => setSelectedPayoutOperator("ORANGE")}
                                        className="accent-orange-500"
                                      />
                                      {selectedPayoutOperator === "ORANGE" ? (lang === "fr" ? "Sélectionné" : "Selected") : (lang === "fr" ? "Choisir" : "Select")}
                                    </span>
                                  </div>
                                  <div>
                                    <span className="text-[11px] text-slate-500 block">Numéro Orange :</span>
                                    <div className="flex items-center justify-between">
                                      <span className="text-sm font-bold font-numeric-data text-slate-900">
                                        {orangeNum ? `+237 ${orangeNum}` : "Non spécifié"}
                                      </span>
                                      {orangeNum && (
                                        <button
                                          type="button"
                                          onClick={(e) => handleCopy(orangeNum, `prev-orange-phone-${c.id}`, e)}
                                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100"
                                        >
                                          <span className="material-symbols-outlined text-[13px]">
                                            {copiedKey === `prev-orange-phone-${c.id}` ? "check" : "content_copy"}
                                          </span>
                                          {copiedKey === `prev-orange-phone-${c.id}` ? t("copied") : t("copy")}
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                  <div>
                                    <span className="text-[11px] text-slate-500 block">Nom sur le compte Orange :</span>
                                    <div className="flex items-center justify-between">
                                      <span className="text-xs font-semibold text-slate-900 truncate">{orangeAcc}</span>
                                      {orangeAcc && (
                                        <button
                                          type="button"
                                          onClick={(e) => handleCopy(orangeAcc, `prev-orange-name-${c.id}`, e)}
                                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100"
                                        >
                                          <span className="material-symbols-outlined text-[13px]">
                                            {copiedKey === `prev-orange-name-${c.id}` ? "check" : "content_copy"}
                                          </span>
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              );
                            })()}
                          </div>
                        </div>

                        <div className="flex justify-between items-center pt-1 border-t border-slate-200">
                          <span className="font-label-sm text-label-sm text-on-surface-variant">{t("amountToSendLabel")}</span>
                          <span className="font-numeric-data text-lg font-bold text-primary">{formatXAF(payoutPreview.netPayout)}</span>
                        </div>

                        {/* Choix du mode de versement : Fapshi vs Direct personnel */}
                        <div className="flex flex-col gap-2 pt-2 border-t border-slate-200">
                          <span className="text-xs font-bold text-slate-800">
                            {lang === "fr" ? "Mode de versement des fonds :" : "Disbursement method:"}
                          </span>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => setPayoutChannel("DIRECT")}
                              className={`p-3 rounded-xl border text-left flex flex-col gap-1 transition-all ${
                                payoutChannel === "DIRECT"
                                  ? "border-emerald-600 bg-emerald-50/90 ring-2 ring-emerald-500/30"
                                  : "border-slate-200 bg-slate-50/60 hover:bg-slate-100"
                              }`}
                            >
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-1.5">
                                  <span className="material-symbols-outlined text-[20px] text-emerald-700">phone_android</span>
                                  <span className="text-xs font-bold text-slate-900">
                                    {lang === "fr" ? "Virement via mon numéro" : "Direct via my number"}
                                  </span>
                                </div>
                                {payoutChannel === "DIRECT" && (
                                  <span className="material-symbols-outlined text-emerald-700 text-[18px]">check_circle</span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-600 leading-snug">
                                {lang === "fr"
                                  ? "Vous envoyez vous-même les fonds depuis votre téléphone (MTN/Orange). Valide la réception."
                                  : "You disburse from your own mobile. Confirms funds received."}
                              </p>
                            </button>

                            <button
                              type="button"
                              onClick={() => setPayoutChannel("FAPSHI")}
                              className={`p-3 rounded-xl border text-left flex flex-col gap-1 transition-all ${
                                payoutChannel === "FAPSHI"
                                  ? "border-emerald-600 bg-emerald-50/90 ring-2 ring-emerald-500/30"
                                  : "border-slate-200 bg-slate-50/60 hover:bg-slate-100"
                              }`}
                            >
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-1.5">
                                  <span className="material-symbols-outlined text-[20px] text-emerald-700">bolt</span>
                                  <span className="text-xs font-bold text-slate-900">
                                    {lang === "fr" ? "Compte Fapshi (Automatique)" : "Fapshi Account (Auto)"}
                                  </span>
                                </div>
                                {payoutChannel === "FAPSHI" && (
                                  <span className="material-symbols-outlined text-emerald-700 text-[18px]">check_circle</span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-600 leading-snug">
                                {lang === "fr"
                                  ? "Débit automatique de votre solde Fapshi vers le numéro sélectionné."
                                  : "Automatic transfer from your Fapshi balance to the selected number."}
                              </p>
                            </button>
                          </div>
                        </div>

                        {(() => {
                          const isOrange = selectedPayoutOperator === "ORANGE";
                          const activePhone = isOrange
                            ? (payoutPreview.payoutOrangePhone || payoutPreview.payoutPhone)
                            : (payoutPreview.payoutMtnPhone || payoutPreview.payoutPhone);
                          const activeName = isOrange
                            ? (payoutPreview.payoutOrangeName || payoutPreview.payoutAccountName)
                            : (payoutPreview.payoutMtnName || payoutPreview.payoutAccountName);

                          return payoutChannel === "DIRECT" ? (
                            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 flex items-start gap-2">
                              <span className="material-symbols-outlined text-[18px] text-emerald-700 flex-shrink-0 mt-0.5">verified</span>
                              <div className="leading-relaxed">
                                {lang === "fr" ? (
                                  <>
                                    <strong>Virement hors Fapshi ({isOrange ? "Orange Money" : "MTN MoMo"}) :</strong> Effectuez le transfert de{" "}
                                    <span className="font-bold underline">{formatXAF(payoutPreview.netPayout)}</span> depuis votre téléphone
                                    vers le <strong>{activePhone}</strong> ({activeName}). En validant ci-dessous,
                                    vous confirmez que la personne a bien reçu ses fonds. Aucun compte Fapshi ne sera débité.
                                  </>
                                ) : (
                                  <>
                                    <strong>Direct transfer outside Fapshi ({isOrange ? "Orange Money" : "MTN MoMo"}):</strong> Send{" "}
                                    <span className="font-bold underline">{formatXAF(payoutPreview.netPayout)}</span> from your phone to{" "}
                                    <strong>{activePhone}</strong> ({activeName}). Validate below that funds were received.
                                  </>
                                )}
                              </div>
                            </div>
                          ) : (
                            <div className="p-3 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-950 flex items-start gap-2">
                              <span className="material-symbols-outlined text-[18px] text-blue-700 flex-shrink-0 mt-0.5">account_balance_wallet</span>
                              <div className="leading-relaxed">
                                {lang === "fr" ? (
                                  <>
                                    <strong>Débit Fapshi vers {isOrange ? "Orange Money" : "MTN MoMo"} :</strong> Le compte Fapshi Diva sera débité de{" "}
                                    <span className="font-bold">{formatXAF(payoutPreview.netPayout)}</span> et transféré automatiquement vers le numéro{" "}
                                    <strong>{activePhone}</strong> ({activeName}).
                                  </>
                                ) : (
                                  <>
                                    <strong>Fapshi debit to {isOrange ? "Orange Money" : "MTN MoMo"}:</strong> The admin Fapshi balance will be debited{" "}
                                    <span className="font-bold">{formatXAF(payoutPreview.netPayout)}</span> and sent automatically to{" "}
                                    <strong>{activePhone}</strong> ({activeName}).
                                  </>
                                )}
                              </div>
                            </div>
                          );
                        })()}

                        <div className="flex flex-col gap-2 mt-1">
                          <button
                            onClick={() => confirmReleasePayout()}
                            disabled={releasing}
                            className={`w-full font-label-md text-label-md py-3 rounded-xl hover:opacity-95 disabled:opacity-50 flex items-center justify-center gap-2 shadow-sm font-semibold transition-colors ${
                              payoutChannel === "DIRECT"
                                ? "bg-emerald-700 hover:bg-emerald-800 text-white"
                                : "bg-primary hover:bg-primary/90 text-on-primary"
                            }`}
                          >
                            {releasing ? (
                              <span>{t("recordingEllipsis")}</span>
                            ) : payoutChannel === "DIRECT" ? (
                              <>
                                <span className="material-symbols-outlined text-[20px]">check_circle</span>
                                <span>{lang === "fr" ? `Valider versement (${selectedPayoutOperator}) reçu` : `Confirm ${selectedPayoutOperator} payout received`}</span>
                              </>
                            ) : (
                              <>
                                <span className="material-symbols-outlined text-[20px]">bolt</span>
                                <span>{lang === "fr" ? `Transférer via Fapshi (${selectedPayoutOperator})` : `Disburse via Fapshi (${selectedPayoutOperator})`}</span>
                              </>
                            )}
                          </button>
                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => handleFillIntoDirectPayout(c, "MTN")}
                              className="border border-amber-300 bg-amber-50/80 text-amber-950 font-label-sm text-xs py-2 rounded-lg hover:bg-amber-100 flex items-center justify-center gap-1 font-bold"
                            >
                              <span className="material-symbols-outlined text-[15px]">edit_note</span>
                              <span>Remplir avec MTN</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleFillIntoDirectPayout(c, "ORANGE")}
                              className="border border-orange-300 bg-orange-50/80 text-orange-950 font-label-sm text-xs py-2 rounded-lg hover:bg-orange-100 flex items-center justify-center gap-1 font-bold"
                            >
                              <span className="material-symbols-outlined text-[15px]">edit_note</span>
                              <span>Remplir avec Orange</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {payoutError && (
            <div className="mt-3 p-3 bg-error-container text-on-error-container rounded-lg text-sm font-medium flex items-center gap-2">
              <span className="material-symbols-outlined text-error text-[18px]">error</span>
              <span>{payoutError}</span>
            </div>
          )}
          {payoutResult && (
            <div className="mt-3 p-3 bg-[#d1fae5] border border-[#10b981]/30 text-[#065f46] rounded-lg text-sm font-medium flex items-center gap-2">
              <span className="material-symbols-outlined text-[#059669] text-[18px]">check_circle</span>
              <span>{payoutResult}</span>
            </div>
          )}
          </div>
        </section>
      )}

      {activeTab === "fines" && (
        <section className="bg-surface rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] p-4">
          <h3 className="font-title-md text-title-md text-primary flex items-center gap-2 mb-4">
            <span className="material-symbols-outlined">warning</span>
            {t("finesTab")}
          </h3>
          {fines.length === 0 ? (
            <p className="font-label-sm text-label-sm text-on-surface-variant">{t("noneYet")}</p>
          ) : (
            <div className="flex flex-col gap-0 border border-outline-variant/30 rounded-lg overflow-hidden">
              {fines.map((f, i) => (
                <div key={f.id} className={`flex items-center justify-between p-3 bg-surface-container-lowest ${i < fines.length - 1 ? "border-b border-outline-variant/30" : ""}`}>
                  <div className="min-w-0">
                    <p className="font-label-md text-label-md text-on-surface truncate">
                      {f.beneficiaryName} ({f.memberName})
                    </p>
                    <p className="font-label-sm text-label-sm text-on-surface-variant">
                      {new Date(f.dueDate).toLocaleDateString("en-GB", { timeZone: "Africa/Douala" })}
                    </p>
                    {f.status === "PAID" && f.indemnityPaid && (
                      <div className="mt-1 inline-flex flex-wrap items-center gap-1.5 rounded-lg bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800 border border-emerald-200">
                        <span className="material-symbols-outlined text-[13px]">verified</span>
                        <span>
                          {lang === "fr"
                            ? `Indemnité ${f.indemnityPct ?? 50}% versée${f.indemnityAmount ? ` (${formatXAF(f.indemnityAmount)})` : ""}${f.indemnityRecipientName ? ` à ${f.indemnityRecipientName}` : ""}${f.indemnityDistributedAt ? ` le ${new Date(f.indemnityDistributedAt).toLocaleDateString("fr-FR", { timeZone: "Africa/Douala" })}` : ""}`
                            : `${f.indemnityPct ?? 50}% indemnity paid${f.indemnityAmount ? ` (${formatXAF(f.indemnityAmount)})` : ""}${f.indemnityRecipientName ? ` to ${f.indemnityRecipientName}` : ""}${f.indemnityDistributedAt ? ` on ${new Date(f.indemnityDistributedAt).toLocaleDateString("en-GB", { timeZone: "Africa/Douala" })}` : ""}`}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="text-right flex-shrink-0 ml-2 flex items-center gap-2">
                    <div>
                      <p className="font-numeric-data text-[14px] text-error">{formatXAF(f.amount)}</p>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md font-label-sm text-label-sm ${
                          f.status === "UNPAID" ? "bg-error-container text-on-error-container" : "bg-[#d1fae5] text-[#065f46]"
                        }`}
                      >
                        {t(FINE_STATUS_KEY[f.status] ?? "unpaidStatus")}
                      </span>
                    </div>
                    {f.status === "UNPAID" && (
                      <button
                        type="button"
                        onClick={() => cancelFine(f.id, `${f.beneficiaryName} (${f.memberName})`)}
                        disabled={cancellingFineId === f.id}
                        className="px-2.5 py-1 rounded-lg border border-error/30 text-error bg-error/5 hover:bg-error/10 text-xs font-semibold transition-all disabled:opacity-50 flex items-center gap-1 cursor-pointer active:scale-95"
                        title={lang === "fr" ? "Annuler / Supprimer cette amende" : "Cancel / Delete this fine"}
                      >
                        <span className="material-symbols-outlined text-[14px]">cancel</span>
                        <span>{cancellingFineId === f.id ? "..." : (lang === "fr" ? "Annuler" : "Waive")}</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {activeTab === "notifications" && (
        <NotificationsTab tontineSessionId={tontineSessionId} lang={lang} />
      )}

      {activeTab === "activity" && <ActivityTab tontineSessionId={tontineSessionId} lang={lang} />}

      {showEditModal && editFields && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-lg p-4 w-full max-w-md max-h-[90vh] overflow-y-auto flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h3 className="font-title-md text-title-md text-primary">{t("editCotisation")}</h3>
              <button onClick={() => setShowEditModal(false)} aria-label={t("cancel")}>
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div>
              <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">{t("title")}</label>
              <input
                value={editFields.title}
                onChange={(e) => setEditFields({ ...editFields, title: e.target.value })}
                className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
              />
            </div>
            <div>
              <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">{t("descriptionLabel")}</label>
              <textarea
                rows={2}
                value={editFields.description}
                onChange={(e) => setEditFields({ ...editFields, description: e.target.value })}
                className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">{t("amountPerSlot")}</label>
                <input
                  type="number"
                  min="1"
                  value={editFields.amount}
                  onChange={(e) => setEditFields({ ...editFields, amount: e.target.value })}
                  className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
                />
              </div>
              <div>
                <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">{t("feePerSlot")}</label>
                <input
                  type="number"
                  min="0"
                  value={editFields.fee}
                  onChange={(e) => setEditFields({ ...editFields, fee: e.target.value })}
                  className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">{t("fineAmountLabel")}</label>
                <input
                  type="number"
                  min="0"
                  value={editFields.fineAmountPerPeriod}
                  onChange={(e) => setEditFields({ ...editFields, fineAmountPerPeriod: e.target.value })}
                  className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
                />
              </div>
              <div>
                <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">{t("fineIntervalLabel")}</label>
                <input
                  type="number"
                  min="1"
                  value={editFields.fineIntervalHours}
                  onChange={(e) => setEditFields({ ...editFields, fineIntervalHours: e.target.value })}
                  className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
                />
              </div>
            </div>
            <div>
              <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">{t("maxSlotCapacity")}</label>
              <input
                type="number"
                min="0.5"
                step="0.5"
                value={editFields.maxSlots}
                onChange={(e) => setEditFields({ ...editFields, maxSlots: e.target.value })}
                placeholder={t("leaveBlankForNoLimit")}
                className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
              />
            </div>
            <div>
              <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">{t("startDate")}</label>
              <input
                type="date"
                value={editFields.startDate}
                onChange={(e) => setEditFields({ ...editFields, startDate: e.target.value })}
                className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
              />
            </div>
            <div>
              <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">{t("drawDateLabel")}</label>
              <input
                type="date"
                value={editFields.drawDate}
                onChange={(e) => setEditFields({ ...editFields, drawDate: e.target.value })}
                className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
              />
            </div>
            <div>
              <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">{t("dailyDeadlineLabel")}</label>
              <input
                value={editFields.limitTime}
                onChange={(e) => setEditFields({ ...editFields, limitTime: e.target.value })}
                className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
              />
            </div>
            <div className="p-3.5 rounded-xl bg-surface-container-low border border-surface-variant flex flex-col gap-2.5">
              <div>
                <label className="font-label-sm text-label-sm text-on-surface font-semibold block mb-1">
                  {t("cotisationStatusLabel")}
                </label>
                <select
                  value={editFields.status}
                  onChange={(e) => {
                    const next = e.target.value;
                    setEditFields({
                      ...editFields,
                      status: next,
                      validatedMembersCount: next === "ACTIVE" ? editFields.validatedMembersCount : "0",
                    });
                  }}
                  className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md bg-white font-medium"
                >
                  <option value="DRAFT">{t("statusDraftOption")}</option>
                  <option value="ACTIVE">{t("statusActiveOption")}</option>
                  <option value="DRAWING">{t("sessionStatusDrawing")}</option>
                  <option value="CLOSED">{t("sessionStatusClosed")}</option>
                </select>
                <p className="font-label-sm text-xs text-on-surface-variant mt-1">
                  {editFields.status === "ACTIVE" ? t("statusActiveHelper") : t("statusDraftHelper")}
                </p>
              </div>
              {editFields.status === "ACTIVE" && (
                <div className="pt-2 border-t border-surface-variant animate-in fade-in duration-200">
                  <label className="font-label-sm text-label-sm text-on-surface font-semibold block mb-1">
                    {t("validatedMembersCountLabel")}
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={editFields.validatedMembersCount}
                    onChange={(e) => setEditFields({ ...editFields, validatedMembersCount: e.target.value })}
                    className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md bg-white font-medium"
                  />
                  <p className="font-label-sm text-xs text-on-surface-variant mt-1">
                    {t("validatedMembersCountHelper")}
                  </p>
                </div>
              )}
            </div>
            {editError && <p className="font-label-sm text-label-sm text-error">{editError}</p>}
            <button
              onClick={saveEdit}
              disabled={savingEdit}
              className="w-full bg-primary text-on-primary font-label-md text-label-md py-3 rounded-lg hover:opacity-90 active:scale-95 transition-all disabled:opacity-60"
            >
              {savingEdit ? t("savingEllipsis") : t("saveChanges")}
            </button>
          </div>
        </div>
      )}
      {showRelaunchModal && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-lg w-full p-6 flex flex-col gap-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="font-title-md text-title-md text-primary flex items-center gap-2">
                <span className="material-symbols-outlined text-emerald-600">restart_alt</span>
                {t("relaunchModalTitle")}
              </h3>
              <button onClick={() => setShowRelaunchModal(false)} aria-label={t("cancel")}>
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs md:text-sm leading-relaxed flex items-start gap-2">
              <span className="material-symbols-outlined text-[20px] text-emerald-600 flex-shrink-0 mt-0.5">info</span>
              <div>{t("relaunchModalDescription")}</div>
            </div>

            <div>
              <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">
                {t("newStartDate")} *
              </label>
              <input
                type="date"
                value={relaunchFields.startDate}
                onChange={(e) => setRelaunchFields({ ...relaunchFields, startDate: e.target.value })}
                className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
              />
            </div>

            <div>
              <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">
                {t("newDrawDate")}
              </label>
              <input
                type="date"
                value={relaunchFields.drawDate}
                onChange={(e) => setRelaunchFields({ ...relaunchFields, drawDate: e.target.value })}
                className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">
                  {t("amountPerSlot")}
                </label>
                <input
                  type="number"
                  min="1"
                  value={relaunchFields.amount}
                  onChange={(e) => setRelaunchFields({ ...relaunchFields, amount: e.target.value })}
                  className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
                />
              </div>
              <div>
                <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">
                  {t("feePerSlot")}
                </label>
                <input
                  type="number"
                  min="0"
                  value={relaunchFields.fee}
                  onChange={(e) => setRelaunchFields({ ...relaunchFields, fee: e.target.value })}
                  className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
                />
              </div>
            </div>

            <div>
              <label className="font-label-sm text-label-sm text-on-surface-variant block mb-1">
                {t("maxSlotCapacity")}
              </label>
              <input
                type="number"
                min="1"
                value={relaunchFields.maxSlots}
                onChange={(e) => setRelaunchFields({ ...relaunchFields, maxSlots: e.target.value })}
                placeholder={t("leaveBlankForNoLimit")}
                className="w-full border border-outline-variant rounded-lg px-3 py-2 font-label-md text-label-md"
              />
            </div>

            {relaunchError && <p className="font-label-sm text-label-sm text-error">{relaunchError}</p>}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowRelaunchModal(false)}
                className="flex-1 border border-outline-variant text-on-surface font-label-md text-label-md py-2.5 rounded-lg hover:bg-surface active:scale-95 transition-all"
              >
                {t("cancel")}
              </button>
              <button
                type="button"
                onClick={executeRelaunch}
                disabled={relaunching}
                className="flex-1 bg-emerald-600 text-white font-label-md text-label-md py-2.5 rounded-lg hover:bg-emerald-700 active:scale-95 transition-all disabled:opacity-60 shadow-sm flex items-center justify-center gap-1.5"
              >
                <span className="material-symbols-outlined text-[18px]">restart_alt</span>
                {relaunching ? t("relaunching") : t("confirmRelaunch")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Transfer Slot Modal */}
      {transferModalSlot && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-surface rounded-2xl p-6 shadow-2xl max-w-lg w-full max-h-[92vh] overflow-y-auto border border-outline-variant/40 flex flex-col gap-4 animate-in fade-in zoom-in-95 duration-200">
            {/* Modal Header */}
            <div className="flex items-start justify-between border-b border-outline-variant/20 pb-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-100 text-indigo-700 flex items-center justify-center flex-shrink-0">
                  <span className="material-symbols-outlined text-[24px]">swap_horiz</span>
                </div>
                <div>
                  <h3 className="font-title-md text-title-md text-on-surface font-bold">
                    {lang === "fr" ? "Transférer une ou plusieurs parts" : "Transfer Cotisation Slots"}
                  </h3>
                  <p className="font-label-sm text-xs text-on-surface-variant">
                    {lang === "fr" ? `Propriétaire actuel : ${transferModalSlot.name}` : `Current owner: ${transferModalSlot.name}`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTransferModalSlot(null)}
                className="p-1 rounded-full text-on-surface-variant hover:bg-surface-container-high transition-colors"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>

            {/* Source Account Selector */}
            <div>
              <label className="font-label-md text-sm font-semibold text-on-surface block mb-1.5">
                {lang === "fr" ? "1. Compte d'origine (détient actuellement les parts) :" : "1. Source account (current holder):"}
              </label>
              <select
                value={transferModalSlot.userId}
                onChange={(e) => {
                  const targetSlot = session?.slots.find((s) => s.userId === e.target.value);
                  if (targetSlot) {
                    setTransferModalSlot(targetSlot);
                    setTransferSelectedSlotIds([targetSlot.id]);
                    setTransferCustomNames({ [targetSlot.id]: targetSlot.beneficiaryName });
                  }
                }}
                className="w-full px-3 py-2.5 rounded-xl border border-outline-variant/40 bg-surface text-on-surface font-body-sm text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                {Array.from(new Map((session?.slots ?? []).map((s) => [s.userId, s])).values()).map((s) => {
                  const count = session?.slots.filter((item) => item.userId === s.userId).length || 0;
                  return (
                    <option key={s.userId} value={s.userId}>
                      {s.name} ({count} {lang === "fr" ? (count > 1 ? "parts" : "part") : (count > 1 ? "slots" : "slot")})
                    </option>
                  );
                })}
              </select>
            </div>

            {/* Select Slots to Transfer */}
            <div>
              <label className="font-label-md text-sm font-semibold text-on-surface block mb-2">
                {lang === "fr" ? "2. Sélectionner les parts à transférer :" : "2. Select slots to transfer:"}
              </label>
              <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                {session?.slots
                  .filter((s) => s.userId === transferModalSlot.userId)
                  .map((slot) => {
                    const isSelected = transferSelectedSlotIds.includes(slot.id);
                    return (
                      <div
                        key={slot.id}
                        className={`p-3 rounded-xl border transition-all ${
                          isSelected
                            ? "border-indigo-400 bg-indigo-50/40 shadow-xs"
                            : "border-outline-variant/30 bg-surface-container-lowest hover:bg-surface-container-low"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <label className="flex items-center gap-2 cursor-pointer select-none min-w-0">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setTransferSelectedSlotIds((prev) => [...prev, slot.id]);
                                  setTransferCustomNames((prev) => ({
                                    ...prev,
                                    [slot.id]: prev[slot.id] || slot.beneficiaryName,
                                  }));
                                } else {
                                  setTransferSelectedSlotIds((prev) => prev.filter((id) => id !== slot.id));
                                }
                              }}
                              className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                            />
                            <span className="font-label-md text-sm font-bold text-on-surface truncate">
                              {slot.beneficiaryName}
                            </span>
                          </label>
                          <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 flex-shrink-0">
                            {slot.officialPosition !== null
                              ? `Position #${slot.officialPosition}`
                              : slot.ballDrawn !== null
                              ? `Boule #${slot.ballDrawn}`
                              : (lang === "fr" ? "En attente tirage" : "Awaiting draw")}
                          </span>
                        </div>

                        {isSelected && (
                          <div className="mt-2 pl-6">
                            <label className="text-xs text-on-surface-variant block mb-1">
                              {lang === "fr" ? "Renommer la part (optionnel) :" : "Rename slot (optional):"}
                            </label>
                            <input
                              type="text"
                              value={transferCustomNames[slot.id] ?? slot.beneficiaryName}
                              onChange={(e) => {
                                const val = e.target.value;
                                setTransferCustomNames((prev) => ({ ...prev, [slot.id]: val }));
                              }}
                              placeholder={slot.beneficiaryName}
                              className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-outline-variant bg-surface text-on-surface focus:outline-none focus:ring-1 focus:ring-indigo-500"
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>

            {/* Recipient User Email */}
            <div>
              <label className="font-label-md text-sm font-semibold text-on-surface block mb-1">
                {lang === "fr" ? "3. Email du compte destinataire (ex: cousine) :" : "3. Target account email (e.g. cousin):"}
              </label>
              <p className="text-xs text-on-surface-variant mb-2">
                {lang === "fr"
                  ? "La destinataire doit déjà avoir créé son compte sur l'application avec cette adresse email."
                  : "The recipient must already have created their account on the app with this email address."}
              </p>

              <div className="relative">
                <input
                  type="email"
                  value={transferTargetEmail}
                  onChange={(e) => {
                    setTransferTargetEmail(e.target.value);
                    setTransferSelectedUser(null);
                  }}
                  placeholder="ex: cousine@gmail.com"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-outline-variant bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                {transferSearchingUser && (
                  <div className="absolute right-3 top-3">
                    <span className="material-symbols-outlined text-[18px] animate-spin text-primary">progress_activity</span>
                  </div>
                )}
              </div>

              {/* Autocomplete suggestions */}
              {transferUserResults.length > 0 && !transferSelectedUser && (
                <div className="mt-1 border border-outline-variant/40 rounded-xl bg-surface shadow-lg overflow-hidden divide-y divide-outline-variant/20 max-h-40 overflow-y-auto">
                  {transferUserResults.map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => {
                        setTransferTargetEmail(u.email);
                        setTransferSelectedUser(u);
                        setTransferUserResults([]);
                      }}
                      className="w-full text-left p-2.5 hover:bg-indigo-50 flex items-center justify-between transition-colors"
                    >
                      <div>
                        <p className="font-label-md text-xs font-bold text-on-surface">{u.name}</p>
                        <p className="text-xs text-on-surface-variant">{u.email}</p>
                      </div>
                      <span className="material-symbols-outlined text-[16px] text-indigo-600">check_circle</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Selected User Confirmation Pill */}
              {transferSelectedUser && (
                <div className="mt-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-emerald-600 text-[18px]">verified_user</span>
                    <div>
                      <p className="text-xs font-bold text-emerald-900">{transferSelectedUser.name}</p>
                      <p className="text-[11px] text-emerald-700">{transferSelectedUser.email}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setTransferSelectedUser(null);
                      setTransferTargetEmail("");
                    }}
                    className="text-xs text-emerald-800 hover:underline"
                  >
                    {lang === "fr" ? "Modifier" : "Change"}
                  </button>
                </div>
              )}
            </div>

            {/* Explanatory Safety Box */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs text-slate-700 space-y-1">
              <p className="font-semibold text-slate-900 flex items-center gap-1">
                <span className="material-symbols-outlined text-[15px] text-emerald-600">verified</span>
                {lang === "fr" ? "Garanties d'intégrité de la tontine :" : "Integrity guarantees:"}
              </p>
              <p>• {lang === "fr" ? "Les numéros tirés et les boules restent 100% identiques." : "Drawn numbers and balls remain unchanged."}</p>
              <p>• {lang === "fr" ? "Les paiements passés sont intégralement conservés." : "Past payments are fully preserved."}</p>
              <p>• {lang === "fr" ? `Ces parts disparaîtront du compte de ${transferModalSlot.name} et apparaîtront dans le compte de la destinataire.` : `Slots will disappear from ${transferModalSlot.name} and appear in recipient's dashboard.`}</p>
            </div>

            {transferError && (
              <div className="p-3 rounded-xl bg-error/10 border border-error/30 text-error text-xs flex items-center gap-2">
                <span className="material-symbols-outlined text-[16px]">error</span>
                <span>{transferError}</span>
              </div>
            )}

            {transferSuccess && (
              <div className="p-3 rounded-xl bg-emerald-100 border border-emerald-300 text-emerald-900 text-xs flex items-center gap-2">
                <span className="material-symbols-outlined text-[16px]">check_circle</span>
                <span>{transferSuccess}</span>
              </div>
            )}

            {/* Modal Actions */}
            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => setTransferModalSlot(null)}
                disabled={transferSubmitting}
                className="flex-1 py-2.5 rounded-xl border border-outline-variant text-on-surface font-label-md text-sm hover:bg-surface transition-all"
              >
                {t("cancel")}
              </button>
              <button
                type="button"
                onClick={handleConfirmTransfer}
                disabled={transferSubmitting || transferSelectedSlotIds.length === 0 || !transferTargetEmail.trim()}
                className="flex-1 py-2.5 rounded-xl bg-indigo-600 text-white font-label-md text-sm hover:bg-indigo-700 active:scale-95 transition-all disabled:opacity-50 shadow-sm flex items-center justify-center gap-2"
              >
                {transferSubmitting ? (
                  <>
                    <span className="material-symbols-outlined text-[18px] animate-spin">progress_activity</span>
                    <span>{lang === "fr" ? "Transfert en cours..." : "Transferring..."}</span>
                  </>
                ) : (
                  <>
                    <span className="material-symbols-outlined text-[18px]">swap_horiz</span>
                    <span>{lang === "fr" ? "Confirmer le transfert" : "Confirm Transfer"}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
