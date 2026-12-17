"use client";

import { useState } from "react";
import Link from "next/link";
import { formatXAF } from "@/lib/format-currency";
import { LoadingSpinner } from "@/components/loading-spinner";
import type { Lang } from "@/lib/i18n/translations";
import type { PrivateTontineCreationConfig } from "@/lib/private-tontine-config-shared";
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
  creatorStats?: {
    platformFeePct: number;
    platformFeeAmount: number;
    payoutFeePct: number;
    creatorFeePct: number;
    fineBenPct: number;
    creatorFinePct: number;
    collectedCreatorFees: number;
    collectedCreatorFines: number;
    totalPaidFines: number;
    totalUnpaidFines: number;
  };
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
  const [guarantorTermsChecked, setGuarantorTermsChecked] = useState<Record<string, boolean>>({});
  const [showCreate, setShowCreate] = useState(false);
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
    if (decision === "ACCEPT" && !guarantorTermsChecked[sessionId]) {
      setFeedback(
        lang === "fr"
          ? "Veuillez d'abord lire et cocher la case d'acceptation de vos engagements de garant."
          : "Please read and check the guarantor liability box first.",
      );
      return;
    }
    setRespondingGuarantorId(sessionId);
    try {
      const res = await fetch(`/api/private-tontines/${sessionId}/guarantor-response`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          acceptedTerms: decision === "ACCEPT",
        }),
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
    navigator.clipboard?.writeText(url).catch(() => { });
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
    <main className="px-4 py-4 max-w-lg mx-auto w-full flex flex-col gap-4 pb-28">
      {/* Intro & CTA Card (adapted from stitch_interface_cr_ation_de_cotisation) */}
      <section className="bg-surface-container-lowest rounded-xl p-4 border border-outline-variant/40 space-y-3">
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-100 text-amber-900">
          <span className="material-symbols-outlined text-[15px]">lock</span>
          <span className="text-[11px] font-semibold">
            {lang === "fr" ? "Cercles fermés sur invitation" : "Invite-only Private Circles"}
          </span>
        </div>

        <div className="space-y-1">
          <h1 className="text-[22px] leading-[28px] font-bold tracking-tight text-on-surface">
            {lang === "fr" ? "Créer ma cotisation" : "Create My Cotisation"}
          </h1>
          <p className="text-[14px] leading-[20px] text-on-surface-variant">
            {lang === "fr"
              ? "Créez votre propre cotisation privée (famille, collègues, amis). Après validation par DIVA Asso, partagez votre lien sécurisé uniquement aux personnes invitées."
              : "Create your own private cotisation for family, colleagues, or friends. Once approved by DIVA Asso, share your private invite link."}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreate(true)}
          className="w-full min-h-[44px] bg-[#064e3b] hover:bg-[#003527] text-white rounded-lg text-[14px] font-semibold flex items-center justify-center gap-2 transition-all active:scale-[0.98] cursor-pointer"
        >
          <span className="material-symbols-outlined text-[20px]">add_circle</span>
          <span>+ {lang === "fr" ? "Créer ma cotisation" : "Create My Cotisation"}</span>
        </button>

        {/* Encadré d'information sobre */}
        <div className="bg-surface-container-low rounded-lg p-3 border border-outline-variant/40 flex items-start gap-2.5">
          <span className="material-symbols-outlined text-amber-700 text-[20px] shrink-0 mt-0.5">shield</span>
          <p className="text-[12px] leading-[17px] text-on-surface-variant">
            <strong className="font-semibold text-on-surface">
              {lang === "fr" ? "Validation & Confidentialité :" : "Approval & Privacy:"}
            </strong>{" "}
            {lang === "fr"
              ? "Chaque cotisation privée est vérifiée par l'administration DIVA Asso avant activation du lien d'invitation. Elle reste totalement invisible du public."
              : "Every private cotisation is reviewed by DIVA Asso before its invite link is activated. It stays completely hidden from public listings."}
          </p>
        </div>
      </section>

      {feedback && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 font-semibold flex items-center gap-2">
          <span className="material-symbols-outlined text-emerald-700 text-[18px]">check_circle</span>
          <span>{feedback}</span>
        </div>
      )}

      {/* Pending Guarantor Requests Banner with FULL solidarity liability disclosure */}
      {guarantorRequests.length > 0 && (
        <div className="flex flex-col gap-3">
          {guarantorRequests.map((req) => (
            <div
              key={req.sessionId}
              className="p-4 rounded-xl bg-amber-50 border-2 border-amber-300 shadow-sm flex flex-col gap-3"
            >
              <div className="flex items-start gap-2.5">
                <span className="material-symbols-outlined text-amber-700 text-[22px] shrink-0 mt-0.5">
                  verified_user
                </span>
                <div>
                  <span className="px-2 py-0.5 rounded-full bg-amber-200 text-amber-950 text-[10px] font-extrabold uppercase">
                    Demande de cautionnement officielle
                  </span>
                  <p className="text-xs text-amber-950 font-bold mt-1">
                    {req.creatorName} {req.creatorPhone ? `(${req.creatorPhone})` : ""} vous désigne comme garant pour créer la cotisation privée « {req.sessionTitle} » ({formatXAF(req.amount)}).
                  </p>
                </div>
              </div>

              <div className="p-3 rounded-lg bg-white/90 border border-amber-200 text-[11px] text-slate-700 space-y-1.5 leading-relaxed">
                <p className="font-bold text-slate-900 uppercase text-[10px] flex items-center gap-1">
                  <span className="material-symbols-outlined text-amber-700 text-[15px]">gavel</span>
                  En acceptant d&apos;être garant, vous portez son fardeau financier dans tous les cas :
                </p>
                <ul className="list-disc pl-4 space-y-1">
                  <li>
                    <strong>Disparition ou fuite :</strong> si {req.creatorName} disparaît, change de numéro ou devient injoignable après avoir perçu/collecté des fonds (« bouffé »).
                  </li>
                  <li>
                    <strong>Défaut de paiement ou abandon :</strong> s&apos;il cesse de cotiser, accumule des amendes ou abandonne son groupe en plein cycle.
                  </li>
                  <li>
                    <strong>Litige ou incapacité de remboursement :</strong> vous répondez solidairement de ses engagements envers les membres et DIVA Asso.
                  </li>
                  <li>
                    <strong>Prélèvement direct autorisé :</strong> DIVA Asso pourra retenir les sommes dues directement sur votre Portefeuille et sur vos propres cagnottes (« bouffes »).
                  </li>
                </ul>
              </div>

              <label className="flex items-start gap-2 cursor-pointer select-none p-2.5 rounded-lg bg-emerald-50 border border-emerald-200">
                <input
                  type="checkbox"
                  checked={Boolean(guarantorTermsChecked[req.sessionId])}
                  onChange={(e) =>
                    setGuarantorTermsChecked((prev) => ({
                      ...prev,
                      [req.sessionId]: e.target.checked,
                    }))
                  }
                  className="mt-0.5 w-4 h-4 accent-[#064e3b] shrink-0 cursor-pointer"
                />
                <span className="text-[11px] font-semibold text-emerald-950">
                  J&apos;ai lu et j&apos;accepte de porter la responsabilité solidaire et financière de {req.creatorName} dans tous ces cas.
                </span>
              </label>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={respondingGuarantorId === req.sessionId}
                  onClick={() => handleGuarantorDecision(req.sessionId, "REJECT")}
                  className="h-10 rounded-lg border border-red-300 bg-white text-red-700 text-xs font-bold hover:bg-red-50 cursor-pointer disabled:opacity-50"
                >
                  Refuser
                </button>
                <button
                  type="button"
                  disabled={respondingGuarantorId === req.sessionId || !guarantorTermsChecked[req.sessionId]}
                  onClick={() => handleGuarantorDecision(req.sessionId, "ACCEPT")}
                  className="h-10 rounded-lg bg-[#064e3b] hover:bg-[#003527] text-white text-xs font-bold cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
                >
                  {respondingGuarantorId === req.sessionId ? (
                    <LoadingSpinner />
                  ) : (
                    <span className="material-symbols-outlined text-[16px]">check</span>
                  )}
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

      {/* Segmented Tabs (adapted from stitch_interface_cr_ation_de_cotisation) */}
      <section
        aria-label="Filtres des cotisations"
        className="grid grid-cols-2 gap-2 p-1 bg-surface-container-low rounded-xl border border-outline-variant/30"
      >
        <button
          type="button"
          onClick={() => setActiveTab("MY_TONTINES")}
          className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-[12px] transition-all cursor-pointer ${activeTab === "MY_TONTINES"
              ? "bg-[#064e3b] text-white font-semibold shadow-2xs"
              : "text-on-surface-variant hover:text-on-surface font-medium"
            }`}
        >
          <span>{lang === "fr" ? `Mes cotisations (${tontines.length})` : `My Cotisations (${tontines.length})`}</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("GUARANTEED_MEMBERS")}
          className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg text-[12px] transition-all cursor-pointer ${activeTab === "GUARANTEED_MEMBERS"
              ? "bg-[#064e3b] text-white font-semibold shadow-2xs"
              : "text-on-surface-variant hover:text-on-surface font-medium"
            }`}
        >
          <span>{lang === "fr" ? "Personnes cautionnées" : "Guaranteed Members"}</span>
          {guaranteedEngagements.length > 0 && (
            <span
              className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${activeTab === "GUARANTEED_MEMBERS"
                  ? "bg-white/20 text-white"
                  : "bg-emerald-100 text-emerald-900"
                }`}
            >
              {guaranteedEngagements.length}
            </span>
          )}
        </button>
      </section>

      {activeTab === "MY_TONTINES" && (
        <>
          {tontines.length === 0 ? (
            <div className="bg-surface-container-lowest rounded-xl p-8 text-center border border-outline-variant/40 flex flex-col items-center gap-2.5">
              <div className="w-12 h-12 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center">
                <span className="material-symbols-outlined text-2xl">lock</span>
              </div>
              <h3 className="font-bold text-sm text-on-surface">Aucune cotisation pour le moment</h3>
              <p className="text-xs text-on-surface-variant max-w-xs">
                Créez votre première cotisation avec le bouton &quot;+ Créer ma cotisation&quot;, faites-la valider par DIVA Asso et invitez vos proches.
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

                const minParticipants = t.privateMinParticipants || 2;
                const approvedSlotsCount = orderedSlots.length;
                const requiredTarget = t.maxSlots
                  ? Math.max(minParticipants, t.maxSlots)
                  : minParticipants;
                const hasReachedMinParticipants = approvedSlotsCount >= requiredTarget && approvedMembers.length >= minParticipants;
                const missingCount = Math.max(0, requiredTarget - approvedSlotsCount);
                const progressPct = Math.min(100, Math.round((approvedSlotsCount / requiredTarget) * 100));

                return (
                  <section
                    key={t.id}
                    className="bg-surface-container-lowest rounded-xl p-4 border border-outline-variant/40 space-y-4"
                  >
                    {/* Badges en haut */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[11px] font-semibold uppercase">
                        PRIVÉE
                      </span>
                      {t.isCreator && (
                        <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[11px] font-semibold uppercase">
                          PROPRIÉTAIRE
                        </span>
                      )}
                      <span className="px-2.5 py-0.5 rounded-full bg-surface-container text-on-surface-variant text-[11px] font-semibold uppercase">
                        {t.status}
                      </span>
                      {isRejectedAdmin && (
                        <span className="px-2.5 py-0.5 rounded-full bg-red-100 text-red-800 text-[11px] font-semibold">
                          Refusée
                        </span>
                      )}
                      {t.isPaused && (
                        <span className="px-2.5 py-0.5 rounded-full bg-orange-100 text-orange-800 text-[11px] font-semibold">
                          En pause
                        </span>
                      )}
                      {t.isLocked && (
                        <span className="px-2.5 py-0.5 rounded-full bg-slate-200 text-slate-700 text-[11px] font-semibold">
                          Verrouillée
                        </span>
                      )}
                    </div>

                    {/* Titre & Infos clés */}
                    <div className="space-y-1">
                      <h3 className="text-[18px] leading-[24px] font-bold text-on-surface">
                        {t.title}
                      </h3>
                      <p className="text-[14px] text-on-surface-variant">
                        Mise : <strong className="text-on-surface font-semibold">{formatXAF(t.amount)}</strong> •{" "}
                        Amende : <strong className="text-on-surface font-semibold">{formatXAF(t.fineAmountPerPeriod)}</strong>
                        {t.pendingCount > 0 && (
                          <span className="ml-2 text-amber-700 font-semibold text-xs">
                            • {t.pendingCount} demande(s)
                          </span>
                        )}
                      </p>
                    </div>

                    {/* Barre de progression des membres */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-semibold text-on-surface">
                          {approvedSlotsCount} / {requiredTarget} places requises pour le tirage
                        </span>
                        <span
                          className={`text-[12px] ${hasReachedMinParticipants ? "text-emerald-800 font-semibold" : "text-on-surface-variant"
                            }`}
                        >
                          {hasReachedMinParticipants ? "✓ Nombre atteint" : `(${missingCount} manquante(s))`}
                        </span>
                      </div>
                      <div className="w-full h-2 bg-surface-container rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#064e3b] rounded-full transition-all duration-300"
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                    </div>

                    {/* Mini Tableau de bord Créateur (% Frais & % Amendes) */}
                    {t.isCreator && (() => {
                      const payoutFeePct = t.creatorStats?.payoutFeePct ?? t.privateAdditionalFeePayoutPct ?? 100;
                      const creatorFeePct = t.creatorStats?.creatorFeePct ?? Math.max(0, 100 - payoutFeePct);
                      const fineBenPct = t.creatorStats?.fineBenPct ?? t.privatePenaltyBeneficiaryPct ?? 100;
                      const creatorFinePct = t.creatorStats?.creatorFinePct ?? Math.max(0, 100 - fineBenPct);
                      const platformFeePct = t.creatorStats?.platformFeePct ?? 5.1;

                      return (
                        <div className="p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-200/80 space-y-2.5">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-xs font-extrabold text-emerald-950 flex items-center gap-1.5">
                              <span className="material-symbols-outlined text-[16px] text-emerald-700">analytics</span>
                              Mini tableau de bord · Vos % Frais &amp; Amendes
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-white border border-emerald-200 text-[10px] font-bold text-emerald-900">
                              Plateforme DIVA : {platformFeePct}%
                            </span>
                          </div>

                          <div className="grid grid-cols-2 gap-2.5">
                            <div className="p-2.5 rounded-xl bg-white border border-emerald-100">
                              <span className="text-[10px] font-bold uppercase text-slate-500 block">
                                Frais additionnels ({formatXAF(t.fee)}/part)
                              </span>
                              <p className="text-xs font-extrabold text-emerald-900 mt-0.5">
                                Vous (Créateur) : {creatorFeePct}%
                              </p>
                              <p className="text-[11px] text-slate-600">
                                Bénéficiaire (bouffe) : {payoutFeePct}%
                              </p>
                              {t.creatorStats && (
                                <p className="text-[11px] font-bold text-emerald-700 mt-1">
                                  Encaissé : {formatXAF(t.creatorStats.collectedCreatorFees)}
                                </p>
                              )}
                            </div>

                            <div className="p-2.5 rounded-xl bg-white border border-amber-100">
                              <span className="text-[10px] font-bold uppercase text-slate-500 block">
                                Amendes retard ({formatXAF(t.fineAmountPerPeriod)})
                              </span>
                              <p className="text-xs font-extrabold text-amber-900 mt-0.5">
                                Vous (Créateur) : {creatorFinePct}%
                              </p>
                              <p className="text-[11px] text-slate-600">
                                Bénéficiaire retardé : {fineBenPct}%
                              </p>
                              {t.creatorStats && (
                                <p className="text-[11px] font-bold text-amber-700 mt-1">
                                  Encaissé : {formatXAF(t.creatorStats.collectedCreatorFines)}
                                </p>
                              )}
                            </div>
                          </div>

                          {t.creatorStats && t.creatorStats.totalUnpaidFines > 0 && (
                            <p className="text-[11px] font-semibold text-amber-800">
                              Amendes impayées en attente : {formatXAF(t.creatorStats.totalUnpaidFines)}
                            </p>
                          )}
                        </div>
                      );
                    })()}

                    {/* Boutons d'action côte à côte */}
                    <div className="grid grid-cols-2 gap-3">
                      {t.isCreator ? (
                        <button
                          type="button"
                          onClick={() => setManagingId(isOpen ? null : t.id)}
                          className="min-h-[42px] bg-[#064e3b] hover:bg-[#003527] text-white rounded-lg text-[14px] font-semibold flex items-center justify-center gap-2 transition-all active:scale-[0.98] cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[18px]">tune</span>
                          <span>{isOpen ? "Fermer" : "Gérer"}</span>
                          {t.pendingCount > 0 && (
                            <span className="px-1.5 py-0.2 rounded-full bg-amber-300 text-amber-950 text-[10px] font-black">
                              {t.pendingCount}
                            </span>
                          )}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => handleLeaveTontine(t.id)}
                          className="min-h-[42px] bg-surface-container-low hover:bg-red-50 text-on-surface hover:text-red-700 border border-outline-variant rounded-lg text-[14px] font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[18px]">logout</span>
                          <span>Quitter</span>
                        </button>
                      )}

                      <Link
                        href={`/sessions/${t.id}`}
                        className="min-h-[42px] bg-surface-container-lowest text-emerald-900 border border-outline-variant rounded-lg text-[14px] font-semibold flex items-center justify-center gap-2 hover:bg-surface-container-low transition-all active:scale-[0.98]"
                      >
                        <span className="material-symbols-outlined text-[18px]">visibility</span>
                        <span>Ouvrir</span>
                      </Link>
                    </div>

                    {/* Statut de validation (encadré ambre clair) */}
                    {isPendingAdmin && (
                      <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 flex items-start gap-2.5">
                        <span className="material-symbols-outlined text-amber-700 text-[18px] shrink-0 mt-0.5">
                          hourglass_empty
                        </span>
                        <p className="text-[12px] text-amber-900 leading-relaxed">
                          <strong className="font-semibold">En attente validation DIVA Asso :</strong> votre lien d&apos;invitation sécurisé sera actif dès approbation.
                        </p>
                      </div>
                    )}

                    {isRejectedAdmin && (
                      <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
                        <span className="material-symbols-outlined text-red-600 text-[18px] shrink-0">error</span>
                        <span>
                          <strong>Demande refusée :</strong>{" "}
                          {t.privateRejectionReason || "Veuillez contacter le support DIVA Asso."}
                        </span>
                      </div>
                    )}

                    {/* Bloc Garant désigné (compact stitch layout) */}
                    {t.isCreator && (t.privateConfig?.guarantorName || t.privateConfig?.guarantorPhone) && (
                      <div className="bg-surface-container-low rounded-xl p-3 border border-outline-variant/40 space-y-2.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2">
                            <span className="material-symbols-outlined text-emerald-800 text-[18px]">
                              verified_user
                            </span>
                            <h4 className="text-[13px] font-semibold text-on-surface">
                              Garant désigné de ma cotisation
                            </h4>
                          </div>
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${t.privateConfig.guarantorStatus === "ACCEPTED"
                                ? "bg-emerald-100 text-emerald-900"
                                : t.privateConfig.guarantorStatus === "REJECTED"
                                  ? "bg-red-100 text-red-900"
                                  : "bg-amber-100 text-amber-900"
                              }`}
                          >
                            {t.privateConfig.guarantorStatus === "ACCEPTED"
                              ? "✓ Accord accepté"
                              : t.privateConfig.guarantorStatus === "REJECTED"
                                ? "✕ Refusé"
                                : "Accord en attente"}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-3 pt-2 border-t border-outline-variant/30">
                          <div>
                            <p className="text-[11px] text-on-surface-variant">Membre garant</p>
                            <p className="text-[13px] font-semibold text-on-surface mt-0.5 truncate">
                              {t.privateConfig.guarantorName}
                            </p>
                          </div>
                          <div>
                            <p className="text-[11px] text-on-surface-variant">Cotisation publique</p>
                            <p className="text-[13px] font-semibold text-on-surface mt-0.5 truncate">
                              {(t.privateConfig.guarantorPublicSession as string) || "Cotisation publique"}
                            </p>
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
                            disabled={busyAction !== null || !hasReachedMinParticipants}
                            title={
                              !hasReachedMinParticipants
                                ? `Impossible de lancer le tirage : ${approvedSlotsCount} / ${requiredTarget} places requises.`
                                : undefined
                            }
                            onClick={() => {
                              if (!window.confirm("Effectuer un tirage au sort aléatoire de l'ordre de bouffe ?")) return;
                              runManageAction(
                                t.id,
                                { action: "shuffle_order" },
                                `${t.id}-shuffle`,
                                "Tirage au sort effectué et membres notifiés (envoi échelonné toutes les 5 min) !",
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

                          {/* Safe Delete Session (DRAFT, unapproved, or CLOSED with no paid obligations) */}
                          {(t.status === "CLOSED" || t.status === "DRAFT" || !isApprovedAdmin) && (
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => {
                                if (!window.confirm("Supprimer définitivement cette cotisation privée ?")) return;
                                runManageAction(
                                  t.id,
                                  { action: "delete_private_session" },
                                  `${t.id}-delete`,
                                  "Cotisation privée supprimée avec succès.",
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
                            {(["DRAFT", "DRAWING", "ACTIVE", "CLOSED"] as const).map((st) => {
                              const needsTarget = st === "DRAWING" || st === "ACTIVE";
                              const disabledForCount = needsTarget && !hasReachedMinParticipants;
                              return (
                                <button
                                  key={st}
                                  type="button"
                                  disabled={busyAction !== null || t.status === st || disabledForCount}
                                  title={
                                    disabledForCount
                                      ? `Nombre déclaré requis non atteint (${approvedSlotsCount}/${requiredTarget})`
                                      : undefined
                                  }
                                  onClick={() =>
                                    runManageAction(
                                      t.id,
                                      { action: "set_status", status: st },
                                      `${t.id}-${st}`,
                                      "Statut du cycle mis à jour.",
                                    )
                                  }
                                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors disabled:opacity-40 ${t.status === st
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
                              );
                            })}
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
                            <span>Envoyer une annonce personnalisée aux membres (5 min entre chaque envoi)</span>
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
                  </section>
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
                          { action: "transfer_ownership", newOwnerUserId: transferTargetUserId },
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
