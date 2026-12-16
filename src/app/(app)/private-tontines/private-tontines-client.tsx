"use client";

import { useState } from "react";
import Link from "next/link";
import { formatXAF } from "@/lib/format-currency";
import { LoadingSpinner } from "@/components/loading-spinner";
import type { Lang } from "@/lib/i18n/translations";
import type { PrivateTontineCreationConfig } from "@/lib/private-tontine-config";
import {
  CreateTontineWizard,
  formatDateFr,
  sanitizeNumericInput,
  type EligibleGuarantor,
} from "./create-tontine-wizard";

export type { EligibleGuarantor };

interface PrivateSlot {
  id: string;
  beneficiaryName: string;
  officialPosition: number | null;
  ballDrawn: number | null;
}

interface PrivateMembership {
  id: string;
  userId: string;
  userName: string;
  userPhone: string | null;
  status: string;
  slotCount: number | null;
  joinedAt: string;
  slots: PrivateSlot[];
}

export interface EmergencyFundData {
  id: string;
  name: string;
  minimumAmount: number;
  description: string | null;
  rules: string | null;
  isActive: boolean;
  contributions: {
    id: string;
    amount: number;
    userId: string;
    user: { name: string };
    createdAt: string;
  }[];
}

export interface PrivateTontineItem {
  id: string;
  title: string;
  description: string | null;
  type: string;
  amount: number;
  fee: number;
  status: string;
  isPaused: boolean;
  isLocked: boolean;
  privateApprovalStatus: string;
  privateRejectionReason: string | null;
  creatorParticipates: boolean;
  privateMinParticipants: number | null;
  privateAdditionalFeePayoutPct: number;
  privatePenaltyBeneficiaryPct: number;
  parentSessionId: string | null;
  privateConfig?: {
    country?: string;
    currency?: string;
    selectedActions?: string[];
    creatorFullName?: string;
    creatorPhotoUrl?: string;
    creatorIdDocUrl?: string;
    guarantorId?: string;
    guarantorName?: string;
    guarantorPhone?: string;
    guarantorStatus?: string;
    [key: string]: unknown;
  } | null;
  startDate: string;
  limitTime: string;
  maxSlots: number | null;
  fineAmountPerPeriod: number;
  fineIntervalHours: number;
  inviteToken: string | null;
  inviteUrl: string | null;
  isCreator: boolean;
  creatorName: string;
  pendingCount: number;
  approvedCount: number;
  emergencyFund: EmergencyFundData | null;
  memberships: PrivateMembership[];
}

export interface GuaranteedEngagement {
  sessionId: string;
  sessionTitle: string;
  amount: number;
  frequency: string;
  creatorId: string | null;
  creatorName: string;
  creatorPhone: string;
  creatorPhotoUrl?: string | null;
  creatorIdDocUrl?: string | null;
  privateApprovalStatus: string;
  sessionStatus: string;
  guarantorRespondedAt?: string | null;
  approvedMembersCount: number;
}

export interface PendingGuarantorRequest {
  sessionId: string;
  sessionTitle: string;
  amount: number;
  creatorName: string;
  creatorPhone: string;
  creatorPhotoUrl?: string | null;
}

export function PrivateTontinesClient({
  lang,
  initialTontines,
  privateRulesContent,
  creationConfig,
  currentUserId,
  currentUserName = "",
  initialGuarantorRequests = [],
  initialGuaranteedEngagements = [],
}: {
  lang: Lang;
  initialTontines: PrivateTontineItem[];
  privateRulesContent: string;
  creationConfig: PrivateTontineCreationConfig;
  currentUserId: string;
  currentUserName?: string;
  initialGuarantorRequests?: PendingGuarantorRequest[];
  initialGuaranteedEngagements?: GuaranteedEngagement[];
}) {
  const [tontines, setTontines] = useState<PrivateTontineItem[]>(initialTontines);
  const [guarantorRequests, setGuarantorRequests] = useState<PendingGuarantorRequest[]>(initialGuarantorRequests);
  const [guaranteedEngagements, setGuaranteedEngagements] = useState<GuaranteedEngagement[]>(initialGuaranteedEngagements);
  const [activeTab, setActiveTab] = useState<"MY_TONTINES" | "GUARANTEED_MEMBERS">("MY_TONTINES");
  const [respondingGuarantorId, setRespondingGuarantorId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(
    initialTontines.length === 0 &&
      initialGuarantorRequests.length === 0 &&
      initialGuaranteedEngagements.length === 0,
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [managingId, setManagingId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Transfer ownership modal state
  const [transferTontineId, setTransferTontineId] = useState<string | null>(null);
  const [transferTargetUserId, setTransferTargetUserId] = useState<string>("");

  // Emergency fund contribution modal state
  const [contributeFundId, setContributeFundId] = useState<string | null>(null);
  const [contributeAmountInput, setContributeAmountInput] = useState<string>("1000");

  // Inline edit state per managed tontine
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editLimitTime, setEditLimitTime] = useState("18:30");
  const [editFineInput, setEditFineInput] = useState("500");
  const [editMaxSlots, setEditMaxSlots] = useState("");

  // Broadcast announcement state per managed tontine
  const [broadcastMessage, setBroadcastMessage] = useState("");

  async function refreshList() {
    const res = await fetch("/api/private-tontines");
    if (res.ok) {
      const data = await res.json();
      setTontines(data.tontines || []);
    }
  }

  function startEdit(t: PrivateTontineItem) {
    setEditingId(t.id);
    setEditTitle(t.title);
    setEditDescription(t.description || "");
    setEditLimitTime(t.limitTime);
    setEditFineInput(String(t.fineAmountPerPeriod ?? 500));
    setEditMaxSlots(t.maxSlots ? String(t.maxSlots) : "");
  }

  async function handleGuarantorDecision(sessionId: string, decision: "ACCEPT" | "REJECT") {
    setRespondingGuarantorId(sessionId);
    try {
      const res = await fetch(`/api/private-tontines/${sessionId}/guarantor-response`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || "Erreur lors de la réponse.");
        return;
      }
      const matchedReq = guarantorRequests.find((r) => r.sessionId === sessionId);
      if (decision === "ACCEPT" && matchedReq) {
        setGuaranteedEngagements((prev) => [
          {
            sessionId: matchedReq.sessionId,
            sessionTitle: matchedReq.sessionTitle,
            amount: matchedReq.amount,
            frequency: "TONTINE",
            creatorId: "",
            creatorName: matchedReq.creatorName,
            creatorPhone: matchedReq.creatorPhone,
            creatorPhotoUrl: matchedReq.creatorPhotoUrl || null,
            privateApprovalStatus: "PENDING_ADMIN",
            sessionStatus: "DRAFT",
            guarantorRespondedAt: new Date().toISOString(),
            approvedMembersCount: 1,
          },
          ...prev,
        ]);
      }
      setGuarantorRequests((prev) => prev.filter((r) => r.sessionId !== sessionId));
      setFeedback(data.message || (decision === "ACCEPT" ? "Cautionnement accepté avec succès !" : "Cautionnement refusé."));
      await refreshList();
    } catch {
      alert("Erreur réseau.");
    } finally {
      setRespondingGuarantorId(null);
    }
  }

  function copyLink(id: string, url: string) {
    navigator.clipboard?.writeText(url).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2500);
  }

  function shareOnWhatsApp(t: PrivateTontineItem) {
    if (!t.inviteUrl) return;
    const text = `🌿 Je t'invite à rejoindre notre cotisation privée "${t.title}" (${formatXAF(t.amount)}) sur DIVA Asso !\n\nCrée ton compte DIVA Asso puis clique sur ce lien sécurisé pour demander ton accès :\n${t.inviteUrl}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
  }

  function shareBySms(t: PrivateTontineItem) {
    if (!t.inviteUrl) return;
    const text = `Invitation cotisation privée "${t.title}" (${formatXAF(t.amount)}) sur DIVA Asso : ${t.inviteUrl}`;
    window.location.href = `sms:?body=${encodeURIComponent(text)}`;
  }

  async function runManageAction(
    tontineId: string,
    body: Record<string, unknown>,
    key: string,
    successMessage?: string,
  ) {
    setBusyAction(key);
    setFeedback(null);
    try {
      const res = await fetch(`/api/private-tontines/${tontineId}/manage`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error || "Erreur lors de l'action");
      } else {
        if (successMessage) setFeedback(successMessage);
        if (body.action === "update_details") setEditingId(null);
        if (body.action === "broadcast_members") setBroadcastMessage("");
        if (body.action === "transfer_ownership") setTransferTontineId(null);
        await refreshList();
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function handleLeaveTontine(tontineId: string) {
    if (!window.confirm("Êtes-vous sûr de vouloir quitter cette cotisation privée ?")) return;
    setBusyAction(`leave-${tontineId}`);
    try {
      const res = await fetch(`/api/private-tontines/${tontineId}/leave`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error || "Impossible de quitter la cotisation.");
      } else {
        setFeedback(data.message || "Vous avez quitté la cotisation.");
        await refreshList();
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function handleContributeEmergencyFund(fundId: string) {
    const amount = parseInt(contributeAmountInput, 10);
    if (!amount || amount < 100) {
      alert("Montant invalide.");
      return;
    }
    setBusyAction(`fund-contrib-${fundId}`);
    try {
      const res = await fetch(`/api/private-tontines/${fundId}/emergency-fund/contribute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount, paymentMethod: "WALLET" }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error || "Impossible de contribuer.");
      } else {
        setFeedback(data.message || "Contribution enregistrée !");
        setContributeFundId(null);
        await refreshList();
      }
    } finally {
      setBusyAction(null);
    }
  }

  function moveSlotOrder(t: PrivateTontineItem, slotId: string, direction: -1 | 1) {
    const allSlots = t.memberships
      .filter((m) => m.status === "APPROVED")
      .flatMap((m) => m.slots)
      .sort((a, b) => (a.officialPosition ?? 9999) - (b.officialPosition ?? 9999));

    const idx = allSlots.findIndex((s) => s.id === slotId);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= allSlots.length) return;

    const reordered = [...allSlots];
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(targetIdx, 0, moved);

    const slotOrders = reordered.map((s, i) => ({
      slotId: s.id,
      officialPosition: i + 1,
    }));

    runManageAction(
      t.id,
      { action: "set_order", slotOrders },
      `reorder-${slotId}`,
      "Ordre de passage mis à jour !",
    );
  }

  return (
    <main className="px-container-padding py-stack-gap-lg max-w-4xl mx-auto w-full flex flex-col gap-6 pb-24">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[11px] font-bold mb-1">
            <span className="material-symbols-outlined text-[14px]">lock</span>
            <span>{lang === "fr" ? "Cercles fermés sur invitation" : "Invite-only Private Circles"}</span>
          </div>
          <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">
            {lang === "fr" ? "Créer ma cotisation" : "Create My Cotisation"}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {lang === "fr"
              ? "Créez votre propre cotisation privée (famille, collègues, amis). Après validation par DIVA Asso, partagez votre lien sécurisé uniquement aux personnes invitées."
              : "Create your own private cotisation for family, colleagues, or friends. Once approved by DIVA Asso, share your private invite link."}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreate((prev) => !prev)}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-primary text-on-primary font-bold text-sm hover:opacity-90 active:scale-95 transition-all shadow-sm cursor-pointer flex-shrink-0"
        >
          <span className="material-symbols-outlined text-[20px]">add_circle</span>
          <span>{lang === "fr" ? "Créer ma cotisation" : "Create My Cotisation"}</span>
        </button>
      </div>

      {/* Isolation notice */}
      <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80 text-xs text-slate-600 flex items-start gap-2.5">
        <span className="material-symbols-outlined text-amber-700 text-[20px] flex-shrink-0">shield</span>
        <span>
          <strong>{lang === "fr" ? "Validation & Confidentialité :" : "Approval & Privacy:"}</strong>{" "}
          {lang === "fr"
            ? "Chaque cotisation privée est vérifiée par l'administration DIVA Asso avant activation du lien d'invitation. Elle reste totalement invisible du public, et chaque invité doit créer un compte DIVA Asso pour l'intégrer."
            : "Every private cotisation is reviewed by DIVA Asso before its invite link is activated. Invited members must have a DIVA Asso account to join."}
        </span>
      </div>

      {feedback && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 font-semibold flex items-center gap-2">
          <span className="material-symbols-outlined text-emerald-700 text-[18px]">check_circle</span>
          <span>{feedback}</span>
        </div>
      )}

      {/* Pending Guarantor Requests Banner */}
      {guarantorRequests.length > 0 && (
        <div className="flex flex-col gap-3">
          {guarantorRequests.map((req) => (
            <div
              key={req.sessionId}
              className="p-4 rounded-2xl bg-amber-50 border-2 border-amber-300 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2.5">
                <span className="material-symbols-outlined text-amber-700 text-[24px] flex-shrink-0">
                  verified_user
                </span>
                <div>
                  <span className="px-2 py-0.5 rounded-full bg-amber-200 text-amber-950 text-[10px] font-extrabold uppercase">
                    Demande de cautionnement
                  </span>
                  <p className="text-xs text-amber-950 font-bold mt-1">
                    {req.creatorName} {req.creatorPhone ? `(${req.creatorPhone})` : ""} vous a désigné comme garant pour créer la cotisation privée « {req.sessionTitle} » ({formatXAF(req.amount)}).
                  </p>
                  <p className="text-[11px] text-slate-600 mt-0.5">
                    Acceptez-vous de vous porter garant de cette cotisation privée ?
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0 self-end sm:self-center">
                <button
                  type="button"
                  disabled={respondingGuarantorId === req.sessionId}
                  onClick={() => handleGuarantorDecision(req.sessionId, "REJECT")}
                  className="px-3 py-1.5 rounded-xl border border-red-300 text-red-700 text-xs font-bold hover:bg-red-50 cursor-pointer disabled:opacity-50"
                >
                  Refuser
                </button>
                <button
                  type="button"
                  disabled={respondingGuarantorId === req.sessionId}
                  onClick={() => handleGuarantorDecision(req.sessionId, "ACCEPT")}
                  className="px-3.5 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                >
                  {respondingGuarantorId === req.sessionId ? <LoadingSpinner /> : <span className="material-symbols-outlined text-[16px]">check</span>}
                  <span>Accepter d&apos;être garant</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 4-step Creation Wizard */}
      {showCreate && (
        <CreateTontineWizard
          lang={lang}
          creationConfig={creationConfig}
          privateRulesContent={privateRulesContent}
          currentUserName={currentUserName}
          onClose={() => setShowCreate(false)}
          onCreated={async (msg) => {
            setShowCreate(false);
            setFeedback(msg);
            await refreshList();
          }}
        />
      )}

      {/* ── Onglets de Navigation : Mes cotisations / Personnes cautionnées (Vice-Versa) ── */}
      <div className="flex items-center gap-2 border-b border-slate-200/80 pb-2">
        <button
          type="button"
          onClick={() => setActiveTab("MY_TONTINES")}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-2 ${
            activeTab === "MY_TONTINES"
              ? "bg-slate-900 text-white shadow-xs"
              : "bg-slate-100 text-slate-700 hover:bg-slate-200"
          }`}
        >
          <span className="material-symbols-outlined text-[16px]">groups</span>
          <span>{lang === "fr" ? "Mes cotisations" : "My Cotisations"}</span>
          <span
            className={`px-1.5 py-0.2 rounded-full text-[10px] font-extrabold ${
              activeTab === "MY_TONTINES"
                ? "bg-white/20 text-white"
                : "bg-slate-300 text-slate-800"
            }`}
          >
            {tontines.length}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("GUARANTEED_MEMBERS")}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-2 ${
            activeTab === "GUARANTEED_MEMBERS"
              ? "bg-slate-900 text-white shadow-xs"
              : "bg-slate-100 text-slate-700 hover:bg-slate-200"
          }`}
        >
          <span className="material-symbols-outlined text-[16px]">shield_person</span>
          <span>{lang === "fr" ? "Personnes cautionnées" : "Guaranteed Members"}</span>
          {guaranteedEngagements.length > 0 && (
            <span
              className={`px-1.5 py-0.2 rounded-full text-[10px] font-extrabold ${
                activeTab === "GUARANTEED_MEMBERS"
                  ? "bg-emerald-400 text-slate-950"
                  : "bg-emerald-100 text-emerald-900"
              }`}
            >
              {guaranteedEngagements.length}
            </span>
          )}
        </button>
      </div>

      {activeTab === "MY_TONTINES" && (
        <>
          {/* List of user's private tontines */}
          {tontines.length === 0 ? (
            <div className="bg-white rounded-3xl p-10 text-center border border-slate-200/80 flex flex-col items-center gap-3">
              <div className="w-14 h-14 rounded-2xl bg-amber-50 text-amber-700 flex items-center justify-center">
                <span className="material-symbols-outlined text-3xl">lock</span>
              </div>
              <h3 className="font-bold text-base text-slate-900">Aucune cotisation pour le moment</h3>
              <p className="text-xs text-slate-500 max-w-sm">
                Créez votre première cotisation avec le bouton &quot;Créer ma cotisation&quot;, faites-la valider par DIVA Asso et invitez vos proches avec votre lien unique sécurisé.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
          {tontines.map((t) => {
            const isOpen = managingId === t.id;
            const pendingMembers = t.memberships.filter((m) => m.status === "PENDING");
            const approvedMembers = t.memberships.filter((m) => m.status === "APPROVED");
            const orderedSlots = approvedMembers
              .flatMap((m) => m.slots.map((s) => ({ ...s, membership: m })))
              .sort((a, b) => (a.officialPosition ?? 9999) - (b.officialPosition ?? 9999));

            const isPendingAdmin = t.privateApprovalStatus === "PENDING_ADMIN";
            const isRejectedAdmin = t.privateApprovalStatus === "REJECTED";
            const isApprovedAdmin = t.privateApprovalStatus === "APPROVED";

            const minParticipants = t.privateMinParticipants || 10;
            const hasReachedMinParticipants = approvedMembers.length >= minParticipants;

            return (
              <div
                key={t.id}
                className="bg-white rounded-3xl p-5 shadow-sm border border-slate-200/80 flex flex-col gap-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-bold uppercase">
                        Privée
                      </span>
                      {t.isCreator && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[10px] font-bold uppercase">
                          Propriétaire
                        </span>
                      )}
                      {isPendingAdmin && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-900 text-[10px] font-bold">
                          ⏳ En attente validation DIVA Asso
                        </span>
                      )}
                      {t.isCreator && t.privateConfig?.guarantorStatus === "PENDING" && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-950 text-[10px] font-bold">
                          ⏳ Accord garant en attente ({t.privateConfig?.guarantorName || "Garant"})
                        </span>
                      )}
                      {t.isCreator && t.privateConfig?.guarantorStatus === "ACCEPTED" && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[10px] font-bold">
                          ✓ Garant validé ({t.privateConfig?.guarantorName || "Garant"})
                        </span>
                      )}
                      {t.isCreator && t.privateConfig?.guarantorStatus === "REJECTED" && (
                        <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-900 text-[10px] font-bold">
                          ✕ Garant a refusé ({t.privateConfig?.guarantorName || "Garant"})
                        </span>
                      )}
                      {isRejectedAdmin && (
                        <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-800 text-[10px] font-bold">
                          Refusée par DIVA Asso
                        </span>
                      )}
                      {t.isPaused && (
                        <span className="px-2 py-0.5 rounded-full bg-orange-100 text-orange-800 text-[10px] font-bold">
                          En pause
                        </span>
                      )}
                      {t.isLocked && (
                        <span className="px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 text-[10px] font-bold">
                          Inscriptions verrouillées
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-bold">
                        {t.status}
                      </span>
                    </div>
                    <h3 className="text-lg font-extrabold text-slate-900 mt-1">{t.title}</h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Mise : <strong className="text-slate-900">{formatXAF(t.amount)}</strong> ·{" "}
                      Amende : <strong className="text-slate-900">{formatXAF(t.fineAmountPerPeriod)}</strong> ·{" "}
                      {t.approvedCount} membre(s) validé(s)
                      {t.maxSlots ? ` / ${t.maxSlots}` : ""}
                      {t.pendingCount > 0 && (
                        <span className="ml-1.5 text-amber-700 font-bold">
                          · {t.pendingCount} demande(s) en attente
                        </span>
                      )}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    {t.isCreator && (
                      <button
                        type="button"
                        onClick={() => setManagingId(isOpen ? null : t.id)}
                        className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#025b34] to-[#003528] text-white border border-[#efc25b]/60 hover:brightness-110 shadow-md font-bold text-xs sm:text-sm transition-all cursor-pointer flex items-center gap-1.5 active:scale-95"
                      >
                        <span className="material-symbols-outlined text-[18px] text-[#efc25b]">tune</span>
                        <span>{isOpen ? "Fermer la gestion" : "Gérer"}</span>
                        {t.pendingCount > 0 && (
                          <span className="ml-1 px-1.5 py-0.5 rounded-full bg-[#efc25b] text-[#003528] text-[10px] font-black">
                            {t.pendingCount}
                          </span>
                        )}
                      </button>
                    )}

                    <Link
                      href={`/sessions/${t.id}`}
                      className="px-3.5 py-2 rounded-xl bg-emerald-50 text-emerald-900 border border-emerald-200 font-bold text-xs hover:bg-emerald-100 transition-colors flex items-center gap-1"
                    >
                      <span className="material-symbols-outlined text-[16px]">visibility</span>
                      <span>Ouvrir</span>
                    </Link>

                    {/* Non-creator member leave button */}
                    {!t.isCreator && (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => handleLeaveTontine(t.id)}
                        className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-red-50 text-slate-700 hover:text-red-700 text-xs font-bold cursor-pointer"
                      >
                        Quitter
                      </button>
                    )}
                  </div>
                </div>

                {/* Minimum participants tracking badge */}
                <div className="flex items-center gap-2 text-xs">
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-bold ${
                      hasReachedMinParticipants
                        ? "bg-emerald-100 text-emerald-900"
                        : "bg-amber-100 text-amber-950"
                    }`}
                  >
                    <span className="material-symbols-outlined text-[15px]">
                      {hasReachedMinParticipants ? "check_circle" : "group"}
                    </span>
                    <span>
                      {approvedMembers.length} / {minParticipants} requis pour démarrer
                    </span>
                  </span>
                  {!hasReachedMinParticipants && (
                    <span className="text-[11px] text-slate-500">
                      ({minParticipants - approvedMembers.length} manquant(s))
                    </span>
                  )}
                </div>

                {/* Admin approval status banners */}
                {isPendingAdmin && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2">
                    <span className="material-symbols-outlined text-amber-700 text-[18px] flex-shrink-0">hourglass_top</span>
                    <span>
                      <strong>En attente validation admin :</strong> votre lien d&apos;invitation sécurisé sera actif dès approbation.
                    </span>
                  </div>
                )}

                {isRejectedAdmin && (
                  <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2.5">
                    <span className="material-symbols-outlined text-red-600 text-[18px] flex-shrink-0">error</span>
                    <span>
                      <strong>Demande refusée par DIVA Asso :</strong>{" "}
                      {t.privateRejectionReason || "Veuillez contacter le support DIVA Asso pour plus d'informations."}
                    </span>
                  </div>
                )}

                {/* Vice-versa: Creator sees designated guarantor coordinates & status */}
                {t.isCreator && (t.privateConfig?.guarantorName || t.privateConfig?.guarantorPhone) && (
                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-bold text-slate-900 flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-[18px] text-emerald-700">shield_person</span>
                        Garant désigné de ma cotisation :
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                          t.privateConfig.guarantorStatus === "ACCEPTED"
                            ? "bg-emerald-100 text-emerald-950 border border-emerald-300"
                            : t.privateConfig.guarantorStatus === "REJECTED"
                            ? "bg-red-100 text-red-950 border border-red-300"
                            : "bg-amber-100 text-amber-950 border border-amber-300"
                        }`}
                      >
                        {t.privateConfig.guarantorStatus === "ACCEPTED"
                          ? "✓ Prise en charge acceptée par le garant"
                          : t.privateConfig.guarantorStatus === "REJECTED"
                          ? "✕ Accord refusé par le garant"
                          : "⏳ Accord du garant en attente"}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-slate-700 pt-1 border-t border-slate-200/60">
                      <div>
                        <span className="text-slate-400 text-[10px] uppercase font-bold block">Membre garant</span>
                        <strong className="text-slate-900">{t.privateConfig.guarantorName}</strong>
                        {t.privateConfig.guarantorPhone && (
                          <span className="text-slate-500 block text-[11px]">📞 {t.privateConfig.guarantorPhone}</span>
                        )}
                      </div>
                      <div>
                        <span className="text-slate-400 text-[10px] uppercase font-bold block">Cotisation publique garant</span>
                        <span className="text-slate-800 font-semibold">
                          {(t.privateConfig.guarantorPublicSession as string) || "Cotisation publique DIVA Asso"}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {/* Invite Link Box (ONLY when approved by DIVA Asso admin) */}
                {isApprovedAdmin && t.inviteUrl && (
                  <div className="p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="text-[10px] font-bold uppercase text-emerald-800 tracking-wide">
                        Lien unique d&apos;invitation sécurisé (compte DIVA Asso requis)
                      </span>
                      <p className="text-xs font-mono text-emerald-950 truncate mt-0.5">{t.inviteUrl}</p>
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => shareOnWhatsApp(t)}
                        className="px-3 py-1.5 rounded-lg bg-[#25D366] text-white font-bold text-xs hover:opacity-90 cursor-pointer flex items-center gap-1"
                      >
                        <span className="material-symbols-outlined text-[16px]">share</span>
                        WhatsApp
                      </button>
                      <button
                        type="button"
                        onClick={() => shareBySms(t)}
                        className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-700 font-bold text-xs hover:bg-slate-50 cursor-pointer"
                      >
                        SMS
                      </button>
                      <button
                        type="button"
                        onClick={() => copyLink(t.id, t.inviteUrl!)}
                        className="px-2.5 py-1.5 rounded-lg bg-white border border-emerald-300 text-emerald-900 font-bold text-xs hover:bg-emerald-50 cursor-pointer"
                      >
                        {copiedId === t.id ? "✓ Copié" : "Copier"}
                      </button>
                    </div>
                  </div>
                )}

                {/* Emergency Fund Dashboard & Contribution Card (Section 10) */}
                {t.emergencyFund && (
                  <div className="p-3.5 rounded-2xl bg-gradient-to-r from-amber-50 to-emerald-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-amber-700 text-[18px]">emergency</span>
                        <strong className="text-xs font-extrabold text-slate-900">{t.emergencyFund.name}</strong>
                      </div>
                      <p className="text-[11px] text-slate-600 mt-0.5">
                        Minimum par versement : <strong>{formatXAF(t.emergencyFund.minimumAmount)}</strong> · Total collecté :{" "}
                        <strong className="text-emerald-800">
                          {formatXAF(t.emergencyFund.contributions.reduce((acc, c) => acc + c.amount, 0))}
                        </strong>{" "}
                        ({t.emergencyFund.contributions.length} versement(s))
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setContributeFundId(t.id);
                        setContributeAmountInput(String(t.emergencyFund?.minimumAmount || 1000));
                      }}
                      className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs cursor-pointer flex-shrink-0"
                    >
                      Contribuer à la caisse
                    </button>
                  </div>
                )}

                {/* Rich Creator Management Panel */}
                {t.isCreator && isOpen && (
                  <div className="pt-3 border-t border-slate-100 flex flex-col gap-4">
                    {/* Quick owner toolbar */}
                    <div className="flex flex-wrap items-center gap-2 bg-slate-50 p-3 rounded-2xl">
                      <button
                        type="button"
                        onClick={() => (editingId === t.id ? setEditingId(null) : startEdit(t))}
                        className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-200 text-slate-800 hover:bg-slate-100 cursor-pointer flex items-center gap-1"
                      >
                        <span className="material-symbols-outlined text-[15px]">edit</span>
                        <span>Modifier paramètres</span>
                      </button>

                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          runManageAction(
                            t.id,
                            { action: "toggle_pause" },
                            `${t.id}-pause`,
                            t.isPaused ? "Cotisation relancée." : "Cotisation mise en pause.",
                          )
                        }
                        className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-200 text-slate-800 hover:bg-slate-100 cursor-pointer flex items-center gap-1"
                      >
                        <span className="material-symbols-outlined text-[15px]">
                          {t.isPaused ? "play_arrow" : "pause"}
                        </span>
                        <span>{t.isPaused ? "Reprendre" : "Mettre en pause"}</span>
                      </button>

                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          runManageAction(
                            t.id,
                            { action: "toggle_lock" },
                            `${t.id}-lock`,
                            t.isLocked ? "Inscriptions déverrouillées." : "Inscriptions verrouillées.",
                          )
                        }
                        className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-200 text-slate-800 hover:bg-slate-100 cursor-pointer flex items-center gap-1"
                      >
                        <span className="material-symbols-outlined text-[15px]">
                          {t.isLocked ? "lock_open" : "lock"}
                        </span>
                        <span>{t.isLocked ? "Ouvrir inscriptions" : "Fermer inscriptions"}</span>
                      </button>

                      <button
                        type="button"
                        disabled={busyAction !== null || orderedSlots.length < 2}
                        onClick={() => {
                          if (!window.confirm("Effectuer un tirage au sort aléatoire de l'ordre de bouffe ?")) return;
                          runManageAction(
                            t.id,
                            { action: "shuffle_order" },
                            `${t.id}-shuffle`,
                            "Tirage au sort effectué et membres notifiés !",
                          );
                        }}
                        className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-700 text-white hover:bg-emerald-800 cursor-pointer disabled:opacity-40 flex items-center gap-1"
                      >
                        <span className="material-symbols-outlined text-[15px]">casino</span>
                        <span>Tirage au sort</span>
                      </button>

                      {/* Transfer Ownership Button (Section 11) */}
                      <button
                        type="button"
                        onClick={() => setTransferTontineId(t.id)}
                        className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-amber-300 text-amber-900 hover:bg-amber-50 cursor-pointer flex items-center gap-1"
                      >
                        <span className="material-symbols-outlined text-[15px]">swap_horiz</span>
                        <span>Transférer la gestion</span>
                      </button>

                      {/* Restart Closed Cycle Button (Section 12.2) */}
                      {t.status === "CLOSED" && (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => {
                            if (!window.confirm("Relancer un nouveau cycle pour cette cotisation fermée ?")) return;
                            runManageAction(
                              t.id,
                              { action: "restart_cycle" },
                              `${t.id}-restart`,
                              "Nouveau cycle créé avec succès !",
                            );
                          }}
                          className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-800 text-white hover:bg-emerald-900 cursor-pointer flex items-center gap-1"
                        >
                          <span className="material-symbols-outlined text-[15px]">restart_alt</span>
                          <span>Relancer nouveau cycle</span>
                        </button>
                      )}

                      {/* Safe Delete Session (Section 12.1) */}
                      {t.status === "CLOSED" && (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => {
                            if (!window.confirm("Supprimer définitivement cette cotisation fermée ?")) return;
                            runManageAction(
                              t.id,
                              { action: "delete_session" },
                              `${t.id}-delete`,
                              "Cotisation supprimée.",
                            );
                          }}
                          className="px-3 py-1.5 rounded-lg text-xs font-bold bg-red-600 text-white hover:bg-red-700 cursor-pointer flex items-center gap-1"
                        >
                          <span className="material-symbols-outlined text-[15px]">delete</span>
                          <span>Supprimer</span>
                        </button>
                      )}

                      {isApprovedAdmin && (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() =>
                            runManageAction(
                              t.id,
                              { action: "regenerate_token" },
                              `${t.id}-regen`,
                              "Nouveau lien d'invitation généré !",
                            )
                          }
                          className="px-3 py-1.5 rounded-lg text-xs font-bold bg-amber-50 border border-amber-300 text-amber-900 hover:bg-amber-100 cursor-pointer flex items-center gap-1"
                        >
                          <span className="material-symbols-outlined text-[15px]">refresh</span>
                          <span>Régénérer lien</span>
                        </button>
                      )}
                    </div>

                    {/* Cycle Status controls */}
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 p-3 rounded-2xl">
                      <span className="text-xs font-bold text-slate-700">Statut du cycle :</span>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {(["DRAFT", "DRAWING", "ACTIVE", "CLOSED"] as const).map((st) => (
                          <button
                            key={st}
                            type="button"
                            disabled={busyAction !== null || t.status === st}
                            onClick={() =>
                              runManageAction(
                                t.id,
                                { action: "set_status", status: st },
                                `${t.id}-${st}`,
                                "Statut du cycle mis à jour.",
                              )
                            }
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                              t.status === st
                                ? "bg-emerald-700 text-white"
                                : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-100"
                            }`}
                          >
                            {st === "DRAFT"
                              ? "Préparation"
                              : st === "DRAWING"
                                ? "Tirage"
                                : st === "ACTIVE"
                                  ? "Actif"
                                  : "Clôturé"}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Inline Settings Editor */}
                    {editingId === t.id && (
                      <div className="p-4 rounded-2xl border-2 border-emerald-200 bg-emerald-50/30 flex flex-col gap-3">
                        <h4 className="text-xs font-bold text-emerald-950 uppercase">Modifier les paramètres</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="flex flex-col gap-1 sm:col-span-2">
                            <label className="text-[11px] font-bold text-slate-700">Titre</label>
                            <input
                              type="text"
                              value={editTitle}
                              onChange={(e) => setEditTitle(e.target.value)}
                              className="border-2 border-emerald-600 rounded-xl px-3 py-2 text-xs bg-white"
                            />
                          </div>
                          <div className="flex flex-col gap-1 sm:col-span-2">
                            <label className="text-[11px] font-bold text-slate-700">Description / Règlement interne</label>
                            <textarea
                              rows={2}
                              value={editDescription}
                              onChange={(e) => setEditDescription(e.target.value)}
                              className="border-2 border-emerald-600 rounded-xl px-3 py-2 text-xs bg-white"
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold text-slate-700">Heure limite</label>
                            <input
                              type="time"
                              value={editLimitTime}
                              onChange={(e) => setEditLimitTime(e.target.value)}
                              className="border-2 border-emerald-600 rounded-xl px-3 py-2 text-xs bg-white"
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold text-slate-700">Amende retard (FCFA)</label>
                            <input
                              type="text"
                              inputMode="numeric"
                              value={editFineInput}
                              onChange={(e) => setEditFineInput(sanitizeNumericInput(e.target.value))}
                              className="border-2 border-emerald-600 rounded-xl px-3 py-2 text-xs bg-white"
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold text-slate-700">Places max</label>
                            <input
                              type="text"
                              inputMode="numeric"
                              value={editMaxSlots}
                              onChange={(e) => setEditMaxSlots(sanitizeNumericInput(e.target.value))}
                              placeholder="Illimité"
                              className="border-2 border-emerald-600 rounded-xl px-3 py-2 text-xs bg-white"
                            />
                          </div>
                        </div>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-700 cursor-pointer"
                          >
                            Annuler
                          </button>
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() =>
                              runManageAction(
                                t.id,
                                {
                                  action: "update_details",
                                  title: editTitle,
                                  description: editDescription || null,
                                  limitTime: editLimitTime,
                                  fineAmountPerPeriod: Number(editFineInput || "0"),
                                  maxSlots: editMaxSlots.trim() ? Number(editMaxSlots) : null,
                                },
                                `${t.id}-save-edit`,
                                "Paramètres mis à jour !",
                              )
                            }
                            className="px-4 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 cursor-pointer"
                          >
                            Enregistrer
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Broadcast message to all members */}
                    <div className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50/70 flex flex-col gap-2">
                      <h4 className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-[16px] text-emerald-700">campaign</span>
                        <span>Envoyer une annonce à tous les membres</span>
                      </h4>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={broadcastMessage}
                          onChange={(e) => setBroadcastMessage(e.target.value)}
                          placeholder="Ex: Rappel de cotisation avant dimanche 18h30..."
                          className="flex-1 border-2 border-emerald-600 rounded-xl px-3 py-2 text-xs bg-white"
                        />
                        <button
                          type="button"
                          disabled={busyAction !== null || broadcastMessage.trim().length < 3}
                          onClick={() =>
                            runManageAction(
                              t.id,
                              { action: "broadcast_members", message: broadcastMessage.trim() },
                              `${t.id}-broadcast`,
                              "Annonce envoyée à tous les membres !",
                            )
                          }
                          className="px-4 py-2 rounded-xl bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 cursor-pointer disabled:opacity-40"
                        >
                          Envoyer
                        </button>
                      </div>
                    </div>

                    {/* Pending Join Requests */}
                    {pendingMembers.length > 0 && (
                      <div className="flex flex-col gap-2">
                        <h4 className="text-xs font-bold text-amber-800 uppercase">
                          Demandes d&apos;entrée en attente ({pendingMembers.length})
                        </h4>
                        {pendingMembers.map((m) => (
                          <div
                            key={m.id}
                            className="p-3 rounded-xl border border-amber-200 bg-amber-50/50 flex items-center justify-between gap-2"
                          >
                            <div>
                              <p className="text-xs font-bold text-slate-900">{m.userName}</p>
                              {m.userPhone && (
                                <p className="text-[11px] text-slate-500">{m.userPhone}</p>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busyAction !== null}
                                onClick={() =>
                                  runManageAction(
                                    t.id,
                                    { action: "decide_membership", membershipId: m.id, decision: "APPROVED" },
                                    `app-${m.id}`,
                                    `${m.userName} a été accepté(e) !`,
                                  )
                                }
                                className="px-3 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 cursor-pointer"
                              >
                                Accepter
                              </button>
                              <button
                                type="button"
                                disabled={busyAction !== null}
                                onClick={() =>
                                  runManageAction(
                                    t.id,
                                    { action: "decide_membership", membershipId: m.id, decision: "REJECTED" },
                                    `rej-${m.id}`,
                                    "Demande refusée.",
                                  )
                                }
                                className="px-3 py-1.5 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs font-bold hover:bg-red-100 cursor-pointer"
                              >
                                Refuser
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Approved members & payout positions with manual reorder + remove */}
                    <div className="flex flex-col gap-2">
                      <h4 className="text-xs font-bold text-slate-700 uppercase">
                        Membres &amp; Ordre de bouffe ({orderedSlots.length} place(s))
                      </h4>
                      <div className="flex flex-col divide-y divide-slate-100 border border-slate-100 rounded-xl overflow-hidden">
                        {orderedSlots.map((s, idx) => (
                          <div
                            key={s.id}
                            className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-white text-xs"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="w-6 h-6 rounded-full bg-emerald-100 text-emerald-900 font-bold flex items-center justify-center text-[11px] flex-shrink-0">
                                {s.officialPosition ?? idx + 1}
                              </span>
                              <div className="min-w-0">
                                <span className="font-semibold text-slate-900 block truncate">
                                  {s.beneficiaryName}
                                </span>
                                <span className="text-[11px] text-slate-400">
                                  {s.membership.userPhone || s.membership.userName}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center gap-1 flex-shrink-0">
                              <button
                                type="button"
                                disabled={busyAction !== null || idx === 0}
                                onClick={() => moveSlotOrder(t, s.id, -1)}
                                className="w-7 h-7 rounded-lg border border-slate-200 flex items-center justify-center text-slate-600 hover:bg-slate-50 disabled:opacity-30 cursor-pointer"
                                title="Monter dans l'ordre"
                              >
                                <span className="material-symbols-outlined text-[16px]">arrow_upward</span>
                              </button>
                              <button
                                type="button"
                                disabled={busyAction !== null || idx === orderedSlots.length - 1}
                                onClick={() => moveSlotOrder(t, s.id, 1)}
                                className="w-7 h-7 rounded-lg border border-slate-200 flex items-center justify-center text-slate-600 hover:bg-slate-50 disabled:opacity-30 cursor-pointer"
                                title="Descendre dans l'ordre"
                              >
                                <span className="material-symbols-outlined text-[16px]">arrow_downward</span>
                              </button>
                              {s.membership.userId !== currentUserId && (
                                <button
                                  type="button"
                                  disabled={busyAction !== null}
                                  onClick={() => {
                                    if (!window.confirm(`Retirer ${s.membership.userName} de cette cotisation ?`)) return;
                                    runManageAction(
                                      t.id,
                                      { action: "remove_member", membershipId: s.membership.id },
                                      `rem-${s.membership.id}`,
                                      `${s.membership.userName} a été retiré(e).`,
                                    );
                                  }}
                                  className="w-7 h-7 rounded-lg border border-red-200 bg-red-50 flex items-center justify-center text-red-700 hover:bg-red-100 cursor-pointer"
                                  title="Retirer ce membre"
                                >
                                  <span className="material-symbols-outlined text-[15px]">person_remove</span>
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  )}

      {/* ── Onglet Personnes Cautionnées (Engagements de Garant) ── */}
      {activeTab === "GUARANTEED_MEMBERS" && (
        <div className="flex flex-col gap-4">
          <div className="p-4 rounded-2xl bg-emerald-50/70 border border-emerald-200/80 text-xs text-emerald-950 flex items-start gap-2.5">
            <span className="material-symbols-outlined text-emerald-700 text-[22px] flex-shrink-0">
              verified
            </span>
            <div>
              <strong className="block font-bold">
                {lang === "fr"
                  ? "Vos engagements de caution solidaire"
                  : "Your Solidarity Guarantee Engagements"}
              </strong>
              <p className="text-[11px] text-emerald-800 mt-0.5 leading-relaxed">
                {lang === "fr"
                  ? "En tant que membre d'une cotisation publique DIVA Asso, vous vous êtes porté garant pour les personnes ci-dessous lors de la création de leur cotisation privée. Vous pouvez suivre ici l'état d'avancement de leur dossier et les membres validés."
                  : "As an active member of a public DIVA Asso tontine, you agreed to guarantee the members below for their private tontine."}
              </p>
            </div>
          </div>

          {guaranteedEngagements.length === 0 ? (
            <div className="bg-white rounded-3xl p-10 text-center border border-slate-200/80 flex flex-col items-center gap-3">
              <div className="w-14 h-14 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center">
                <span className="material-symbols-outlined text-3xl">shield_person</span>
              </div>
              <h3 className="font-bold text-base text-slate-900">
                Aucune personne cautionnée pour le moment
              </h3>
              <p className="text-xs text-slate-500 max-w-sm">
                Lorsqu&apos;un membre créateur vous désigne comme garant et que vous acceptez sa demande, il apparaîtra ici avec l&apos;ensemble des informations de sa cotisation.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {guaranteedEngagements.map((eng) => (
                <div
                  key={eng.sessionId}
                  className="bg-white rounded-3xl p-5 shadow-sm border border-slate-200/80 flex flex-col gap-3.5"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      {eng.creatorPhotoUrl ? (
                        <div className="w-12 h-12 rounded-2xl overflow-hidden border border-slate-200 flex-shrink-0 bg-slate-100">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={eng.creatorPhotoUrl}
                            alt={eng.creatorName}
                            className="w-full h-full object-cover"
                          />
                        </div>
                      ) : (
                        <div className="w-12 h-12 rounded-2xl bg-emerald-100 text-emerald-900 flex items-center justify-center font-extrabold text-base flex-shrink-0">
                          {eng.creatorName.slice(0, 2).toUpperCase()}
                        </div>
                      )}
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[10px] font-bold">
                            ✓ Caution acceptée
                          </span>
                          {eng.privateApprovalStatus === "APPROVED" && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-950 text-[10px] font-bold">
                              ✓ Validée par DIVA Asso
                            </span>
                          )}
                          {eng.privateApprovalStatus === "PENDING_ADMIN" && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-950 text-[10px] font-bold">
                              ⏳ Examen admin DIVA Asso
                            </span>
                          )}
                          {eng.privateApprovalStatus === "REJECTED" && (
                            <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-900 text-[10px] font-bold">
                              ✕ Rejetée par l&apos;admin
                            </span>
                          )}
                        </div>
                        <h4 className="text-base font-extrabold text-slate-900 mt-1">
                          {eng.creatorName}
                        </h4>
                        {eng.creatorPhone && (
                          <p className="text-xs text-slate-500 font-semibold mt-0.5">
                            📞 {eng.creatorPhone}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="text-right sm:self-start">
                      <span className="text-[10px] uppercase font-bold text-slate-400 block">
                        Cotisation privée
                      </span>
                      <strong className="text-sm text-slate-900 block">
                        « {eng.sessionTitle} »
                      </strong>
                      <span className="text-xs text-emerald-800 font-extrabold">
                        {formatXAF(eng.amount)}
                      </span>
                    </div>
                  </div>

                  <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200/80 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-[16px] text-emerald-700">
                        verified_user
                      </span>
                      <span>
                        Engagement validé le :{" "}
                        <strong className="text-slate-900">
                          {eng.guarantorRespondedAt
                            ? formatDateFr(eng.guarantorRespondedAt)
                            : "Récemment"}
                        </strong>
                      </span>
                    </div>
                    <div className="text-slate-500">
                      Membres participants : <strong className="text-slate-900">{eng.approvedMembersCount}</strong>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Transfer Ownership Modal */}
      {transferTontineId && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setTransferTontineId(null)}
        >
          <div
            className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 flex flex-col gap-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-extrabold text-slate-900">Transférer la gestion</h3>
              <button
                type="button"
                onClick={() => setTransferTontineId(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Sélectionnez un membre approuvé de cette cotisation pour lui transférer la propriété et la gestion.
            </p>
            {(() => {
              const currentT = tontines.find((x) => x.id === transferTontineId);
              const eligibleMembers = currentT?.memberships.filter(
                (m) => m.status === "APPROVED" && m.userId !== currentUserId,
              ) || [];

              if (eligibleMembers.length === 0) {
                return (
                  <p className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-950 font-semibold">
                    Aucun autre membre approuvé disponible pour recevoir la gestion.
                  </p>
                );
              }

              return (
                <div className="flex flex-col gap-3">
                  <select
                    value={transferTargetUserId}
                    onChange={(e) => setTransferTargetUserId(e.target.value)}
                    className="border-2 border-emerald-600 rounded-xl p-2.5 text-xs bg-white"
                  >
                    <option value="">Sélectionnez le nouveau gestionnaire...</option>
                    {eligibleMembers.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.userName} {m.userPhone ? `(${m.userPhone})` : ""}
                      </option>
                    ))}
                  </select>
                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setTransferTontineId(null)}
                      className="px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer"
                    >
                      Annuler
                    </button>
                    <button
                      type="button"
                      disabled={!transferTargetUserId || busyAction !== null}
                      onClick={() => {
                        runManageAction(
                          transferTontineId,
                          { action: "transfer_ownership", targetUserId: transferTargetUserId },
                          `transfer-${transferTontineId}`,
                          "Gestion transférée avec succès !",
                        );
                      }}
                      className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      Confirmer le transfert
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Emergency Fund Contribution Modal */}
      {contributeFundId && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setContributeFundId(null)}
        >
          <div
            className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 flex flex-col gap-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-extrabold text-slate-900">
                Contribuer à la caisse de secours
              </h3>
              <button
                type="button"
                onClick={() => setContributeFundId(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Votre contribution sera débitée directement de votre portefeuille DIVA Asso et reversée sur le compte de la caisse de secours.
            </p>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Montant (FCFA)</label>
              <input
                type="text"
                inputMode="numeric"
                value={contributeAmountInput}
                onChange={(e) => setContributeAmountInput(sanitizeNumericInput(e.target.value))}
                placeholder="Ex: 1 000 FCFA"
                className="w-full border-2 border-emerald-600 rounded-xl p-2.5 text-sm font-bold bg-white"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setContributeFundId(null)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => handleContributeEmergencyFund(contributeFundId)}
                className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                Valider la contribution
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
