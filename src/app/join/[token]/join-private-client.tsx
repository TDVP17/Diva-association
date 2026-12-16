"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatXAF } from "@/lib/format-currency";
import { LoadingSpinner } from "@/components/loading-spinner";
import type { Lang } from "@/lib/i18n/translations";

interface JoinPrivateClientProps {
  token: string;
  lang: Lang;
  tontine: {
    id: string;
    title: string;
    description: string | null;
    typeLabel: string;
    amount: number;
    fee: number;
    startDate: string;
    limitTime: string;
    maxSlots: number | null;
    creatorName: string;
    approvedMembersCount: number;
    isClosed: boolean;
    isPaused: boolean;
    isLocked: boolean;
    myMembershipStatus: string | null;
  };
  isSignedIn: boolean;
  finesBlocked?: boolean;
  finesBlockedError?: string | null;
}

export function JoinPrivateClient({
  token,
  lang,
  tontine,
  isSignedIn,
  finesBlocked = false,
  finesBlockedError = null,
}: JoinPrivateClientProps) {
  const router = useRouter();
  const [status, setStatus] = useState<string | null>(tontine.myMembershipStatus);
  const [disclaimerAccepted, setDisclaimerAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  async function handleJoin() {
    if (!isSignedIn) {
      router.push(`/login?callbackUrl=${encodeURIComponent(`/join/${token}`)}`);
      return;
    }
    if (!disclaimerAccepted) {
      setError(
        lang === "fr"
          ? "Vous devez lire et cocher l'acceptation de la clause de non-responsabilité DIVA Asso avant de pouvoir demander l'intégration."
          : "You must read and check acceptance of the DIVA Asso disclaimer before requesting to join.",
      );
      return;
    }

    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/private-tontines/join/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ disclaimerAccepted: true }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || (lang === "fr" ? "Impossible d'envoyer votre demande." : "Could not submit your request."));
        return;
      }
      if (data.alreadyMember) {
        router.push(`/sessions/${tontine.id}`);
        return;
      }
      setStatus("PENDING");
      setSuccessMsg(
        data.message ||
          (lang === "fr"
            ? "Demande d'adhésion envoyée avec succès !"
            : "Membership request sent successfully!"),
      );
    } catch {
      setError(lang === "fr" ? "Erreur réseau. Veuillez réessayer." : "Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#06291e] via-[#0b3d2e] to-[#0f513c] flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-white rounded-3xl shadow-2xl overflow-hidden border border-emerald-900/10">
        {/* Header */}
        <div className="bg-[#0b3d2e] text-white p-6 text-center relative">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-400/20 border border-amber-300/30 text-amber-200 text-xs font-bold mb-3">
            <span className="material-symbols-outlined text-[15px]">lock</span>
            <span>
              {lang === "fr" ? "Invitation Cotisation Privée" : "Private Cotisation Invitation"}
            </span>
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight">{tontine.title}</h1>
          <p className="text-xs text-emerald-200 mt-1">
            {lang === "fr" ? "Organisée par" : "Organized by"}{" "}
            <strong className="text-white">{tontine.creatorName}</strong>{" "}
            {lang === "fr" ? "sur DIVA Asso" : "on DIVA Asso"}
          </p>
        </div>

        {/* Body */}
        <div className="p-6 flex flex-col gap-5">
          {tontine.description && (
            <p className="text-sm text-slate-600 bg-slate-50 p-3.5 rounded-2xl border border-slate-100 leading-relaxed">
              {tontine.description}
            </p>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-100">
              <span className="text-[11px] font-bold text-emerald-700 uppercase">
                {lang === "fr" ? "Mise unitaire" : "Unit contribution"}
              </span>
              <p className="text-lg font-extrabold text-emerald-950 mt-0.5">{formatXAF(tontine.amount)}</p>
            </div>
            <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/70">
              <span className="text-[11px] font-bold text-slate-500 uppercase">
                {lang === "fr" ? "Fréquence" : "Frequency"}
              </span>
              <p className="text-sm font-bold text-slate-900 mt-1">{tontine.typeLabel}</p>
            </div>
            <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/70">
              <span className="text-[11px] font-bold text-slate-500 uppercase">
                {lang === "fr" ? "Début" : "Start date"}
              </span>
              <p className="text-sm font-bold text-slate-900 mt-1">
                {new Date(tontine.startDate).toLocaleDateString(lang === "fr" ? "fr-FR" : "en-US", {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                })}
              </p>
            </div>
            <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/70">
              <span className="text-[11px] font-bold text-slate-500 uppercase">
                {lang === "fr" ? "Membres" : "Members"}
              </span>
              <p className="text-sm font-bold text-slate-900 mt-1">
                {tontine.approvedMembersCount}
                {tontine.maxSlots
                  ? ` / ${tontine.maxSlots}`
                  : lang === "fr"
                    ? " inscrits"
                    : " joined"}
              </p>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200/70 text-[11px] text-amber-900 flex items-start gap-2">
            <span className="material-symbols-outlined text-amber-700 text-[18px] flex-shrink-0">info</span>
            <span>
              {lang === "fr" ? (
                <>
                  Cette tontine est un <strong>cercle privé confidentiel</strong> (invisible publiquement). Seul le gestionnaire peut valider votre entrée.
                </>
              ) : (
                <>
                  This tontine is a <strong>confidential private circle</strong> (not listed publicly). Only the manager can approve your entry.
                </>
              )}
            </span>
          </div>

          {/* Disclaimer légal obligatoire (Section 10) */}
          <div className="rounded-2xl border-2 border-amber-300 bg-amber-50/60 p-3.5 flex flex-col gap-2.5">
            <div className="flex items-center gap-1.5 text-amber-950 font-bold text-xs uppercase">
              <span className="material-symbols-outlined text-[17px] text-amber-700">gavel</span>
              <span>
                {lang === "fr"
                  ? "Clause de non-responsabilité DIVA Asso"
                  : "DIVA Asso Disclaimer"}
              </span>
            </div>
            <p className="text-[11px] text-slate-700 leading-relaxed bg-white border border-amber-200 rounded-xl p-2.5">
              {lang === "fr"
                ? "« DIVA Asso est une plateforme qui fournit des outils de gestion de cotisations. Les accords financiers, engagements et arrangements au sein de cette cotisation privée sont établis exclusivement entre le créateur et ses participants. DIVA Asso n'est pas responsable des litiges, désaccords ou arrangements privés entre participants. »"
                : '"DIVA Asso is a platform providing tontine management tools. Financial agreements, commitments, and arrangements within this private cotisation are established exclusively between the creator and participants. DIVA Asso is not liable for disputes, disagreements, or private arrangements among participants."'}
            </p>
            {isSignedIn && status !== "APPROVED" && status !== "PENDING" && (
              <label className="flex items-start gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={disclaimerAccepted}
                  onChange={(e) => setDisclaimerAccepted(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-emerald-700 rounded cursor-pointer flex-shrink-0"
                />
                <span className="text-xs font-bold text-slate-900">
                  {lang === "fr"
                    ? "J'ai lu et j'accepte expressément cette clause de non-responsabilité avant de rejoindre."
                    : "I have read and expressly accept this disclaimer before requesting to join."}
                </span>
              </label>
            )}
          </div>

          {!isSignedIn && (
            <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 flex items-start gap-2.5">
              <span className="material-symbols-outlined text-emerald-700 text-[18px] flex-shrink-0">person_check</span>
              <span>
                {lang === "fr" ? (
                  <>
                    <strong>Compte DIVA Asso obligatoire :</strong> vous devez créer un compte (ou vous connecter) sur l&apos;application DIVA Asso avant de pouvoir accepter d&apos;intégrer cette cotisation privée.
                  </>
                ) : (
                  <>
                    <strong>DIVA Asso account required:</strong> you must create an account (or sign in) on the DIVA Asso app before requesting to join this private cotisation.
                  </>
                )}
              </span>
            </div>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
              {error}
            </div>
          )}

          {successMsg && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-medium flex items-center gap-2">
              <span className="material-symbols-outlined text-emerald-700 text-[18px]">check_circle</span>
              <span>{successMsg}</span>
            </div>
          )}

          {status === "APPROVED" ? (
            <Link
              href={`/sessions/${tontine.id}`}
              className="w-full py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-sm text-center transition-all shadow-md"
            >
              {lang === "fr" ? "Ouvrir cette cotisation" : "Open this cotisation"}
            </Link>
          ) : status === "PENDING" ? (
            <div className="flex flex-col gap-2">
              <div className="w-full py-3 px-4 rounded-xl bg-amber-100 text-amber-900 font-bold text-sm text-center">
                {lang === "fr"
                  ? "⏳ Demande en attente de validation"
                  : "⏳ Request pending approval"}
              </div>
              <Link
                href="/sessions"
                className="text-center text-xs text-slate-500 hover:underline font-medium"
              >
                {lang === "fr" ? "Retourner à mes cotisations" : "Back to my cotisations"}
              </Link>
            </div>
          ) : tontine.isClosed || tontine.isLocked || tontine.isPaused ? (
            <div className="w-full py-3 px-4 rounded-xl bg-slate-100 text-slate-600 font-bold text-sm text-center">
              {lang === "fr"
                ? "Les inscriptions sont actuellement fermées"
                : "Registrations are currently closed"}
            </div>
          ) : finesBlocked ? (
            <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 text-amber-900 flex flex-col gap-3 text-center">
              <span className="material-symbols-outlined text-amber-700 text-3xl mx-auto">warning</span>
              <p className="text-xs font-semibold leading-relaxed">
                {finesBlockedError ||
                  (lang === "fr"
                    ? "Vous avez des amendes impayées à régulariser avant de pouvoir intégrer cette cotisation."
                    : "You have unpaid fines to settle before you can join this cotisation.")}
              </p>
              <Link
                href="/fines"
                className="w-full py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs text-center transition-colors"
              >
                {lang === "fr" ? "Régulariser mes amendes" : "Settle my fines"}
              </Link>
            </div>
          ) : !isSignedIn ? (
            <div className="flex flex-col gap-2.5">
              <Link
                href={`/login?mode=signup&callbackUrl=${encodeURIComponent(`/join/${token}`)}`}
                className="w-full py-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 active:scale-[0.98] text-white font-bold text-sm text-center transition-all shadow-md flex items-center justify-center gap-2"
              >
                <span className="material-symbols-outlined text-[20px]">person_add</span>
                <span>
                  {lang === "fr" ? "Créer un compte pour intégrer" : "Create an account to join"}
                </span>
              </Link>
              <Link
                href={`/login?callbackUrl=${encodeURIComponent(`/join/${token}`)}`}
                className="w-full py-3 rounded-xl bg-white border-2 border-emerald-600 text-emerald-800 hover:bg-emerald-50 font-bold text-sm text-center transition-all"
              >
                {lang === "fr"
                  ? "J'ai déjà un compte · Se connecter"
                  : "I already have an account · Sign in"}
              </Link>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleJoin}
              disabled={submitting}
              className="w-full py-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 active:scale-[0.98] text-white font-bold text-sm transition-all shadow-md cursor-pointer disabled:opacity-60 flex items-center justify-center gap-2"
            >
              {submitting ? (
                <>
                  <LoadingSpinner />
                  <span>{lang === "fr" ? "Envoi de la demande..." : "Sending request..."}</span>
                </>
              ) : (
                <>
                  <span className="material-symbols-outlined text-[20px]">group_add</span>
                  <span>
                    {lang === "fr"
                      ? "Accepter et demander à intégrer cette cotisation"
                      : "Accept and request to join"}
                  </span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

