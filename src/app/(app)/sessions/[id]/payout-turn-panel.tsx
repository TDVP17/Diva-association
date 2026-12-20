"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { formatXAF } from "@/lib/format-currency";
import type { Lang } from "@/lib/i18n/translations";

type PayoutStatus = "DETAILS_SUBMITTED" | "RELEASED" | "CONFIRMED" | null;

const DISMISS_EVENT = "diva-payout-panel-dismiss";

function subscribeDismiss(cb: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(DISMISS_EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(DISMISS_EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}

export function PayoutTurnPanel({
  membershipSlotId,
  beneficiaryName,
  payoutId,
  status,
  creditedAmount,
  expectedTotalPot,
  remainingExpected = 0,
  lateSlotsCount = 0,
  isPrivate = false,
  lang,
}: {
  membershipSlotId: string;
  beneficiaryName?: string;
  payoutId: string | null;
  status: PayoutStatus;
  creditedAmount?: number;
  expectedTotalPot?: number;
  remainingExpected?: number;
  lateSlotsCount?: number;
  isPrivate?: boolean;
  lang: Lang;
}) {
  const isPartial = status === "RELEASED" && remainingExpected > 0;
  const isAlreadyCredited = status === "CONFIRMED" || status === "RELEASED";
  const storageKey = `diva_dismiss_payout_panel:${payoutId || membershipSlotId}:${status || "NONE"}:${Math.round(creditedAmount ?? 0)}`;
  const [hiddenLocal, setHiddenLocal] = useState(false);

  const dismissed = useSyncExternalStore(
    subscribeDismiss,
    () => {
      if (typeof window === "undefined") return false;
      try {
        return window.localStorage.getItem(storageKey) === "1";
      } catch {
        return false;
      }
    },
    () => false,
  );

  if (!isAlreadyCredited || dismissed || hiddenLocal) {
    return null;
  }

  function handleDismiss() {
    setHiddenLocal(true);
    try {
      window.localStorage.setItem(storageKey, "1");
      window.dispatchEvent(new Event(DISMISS_EVENT));
    } catch {}
  }

  return (
    <section
      className={`relative mb-4 overflow-hidden rounded-2xl border-2 p-4 sm:p-5 shadow-sm ${
        isPartial
          ? "border-amber-400/70 bg-gradient-to-br from-amber-50/95 via-emerald-50/40 to-white"
          : "border-emerald-500/50 bg-gradient-to-br from-emerald-50 via-teal-50/40 to-white"
      }`}
    >
      {/* Bouton fermer (croix) en haut à droite */}
      <button
        type="button"
        onClick={handleDismiss}
        aria-label={lang === "fr" ? "Fermer cette notification" : "Dismiss this notification"}
        title={lang === "fr" ? "Effacer de mon écran" : "Dismiss from my screen"}
        className="absolute top-3 right-3 z-10 w-8 h-8 rounded-full flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-black/5 active:scale-95 transition-all cursor-pointer"
      >
        <span className="material-symbols-outlined text-[18px]">close</span>
      </button>

      <div className="flex flex-col gap-3">
        {/* En-tête : Icône + Badge + Titre (pleine largeur disponible sans écraser les chiffres) */}
        <div className="flex items-start gap-3 pr-8 min-w-0">
          <div
            className={`flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl text-white shadow-xs ${
              isPartial ? "bg-amber-600" : "bg-emerald-700"
            }`}
          >
            <span className="material-symbols-outlined text-[22px]">account_balance_wallet</span>
          </div>
          <div className="min-w-0 flex-1">
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                isPartial
                  ? "bg-amber-100 text-amber-900 border-amber-300"
                  : "bg-emerald-100 text-emerald-800 border-emerald-300"
              }`}
            >
              <span className="material-symbols-outlined text-[13px]">
                {isPartial ? "hourglass_top" : "check_circle"}
              </span>
              <span>
                {isPartial
                  ? lang === "fr"
                    ? "Bouffe partielle créditée · Complément en attente"
                    : "Partial pot credited · Balance pending"
                  : lang === "fr"
                    ? "Bouffe créditée sur Portefeuille"
                    : "Pot credited to Wallet"}
              </span>
            </span>

            <h3 className="font-title-md text-base sm:text-lg font-bold text-emerald-950 mt-1.5 leading-snug">
              {beneficiaryName
                ? lang === "fr"
                  ? `Félicitations ${beneficiaryName} ! 🏆`
                  : `Congratulations ${beneficiaryName}! 🏆`
                : lang === "fr"
                  ? "C'est votre tour de bouffer la cagnotte ! 🏆"
                  : "It's your turn to receive the pot! 🏆"}
            </h3>
          </div>
        </div>

        {/* Chiffres & Texte sur toute la largeur de la carte */}
        {isPartial ? (
          <div className="flex flex-col gap-2.5">
            <div className="grid grid-cols-1 min-[360px]:grid-cols-3 gap-2 rounded-xl bg-white/95 border border-amber-200/80 p-2.5">
              <div className="min-w-0">
                <span className="text-[10px] font-medium text-slate-500 block leading-tight">
                  {lang === "fr" ? "Déjà crédité" : "Already credited"}
                </span>
                <strong className="text-[12px] sm:text-sm text-emerald-800 font-extrabold block mt-0.5 tabular-nums break-words">
                  {formatXAF(creditedAmount ?? 0)}
                </strong>
              </div>
              <div className="min-w-0 min-[360px]:border-l min-[360px]:border-amber-100 min-[360px]:pl-2">
                <span className="text-[10px] font-medium text-slate-500 block leading-tight">
                  {lang === "fr" ? "Reste à recevoir" : "Remaining"}
                </span>
                <strong className="text-[12px] sm:text-sm text-amber-700 font-extrabold block mt-0.5 tabular-nums break-words">
                  {formatXAF(remainingExpected)}
                </strong>
              </div>
              <div className="min-w-0 min-[360px]:border-l min-[360px]:border-amber-100 min-[360px]:pl-2">
                <span className="text-[10px] font-medium text-slate-500 block leading-tight">
                  {lang === "fr" ? "Total prévu" : "Expected total"}
                </span>
                <strong className="text-[12px] sm:text-sm text-slate-900 font-extrabold block mt-0.5 tabular-nums break-words">
                  {formatXAF(expectedTotalPot ?? (creditedAmount ?? 0) + remainingExpected)}
                </strong>
              </div>
            </div>
            <p className="font-body-sm text-xs text-slate-700 leading-relaxed">
              {lang === "fr"
                ? `${lateSlotsCount} nom(s) n'ont pas encore cotisé pour ce tour. Vous avez reçu exactement ce qui a été cotisé jusqu'à 18h31 ; dès que tous les retardataires auront finalisé, le reste de ${formatXAF(remainingExpected)} sera automatiquement crédité sur votre Portefeuille.`
                : `${lateSlotsCount} slot(s) have not contributed yet for this round. You received the exact amount collected so far; once all latecomers finalize, the remaining ${formatXAF(remainingExpected)} will be credited to your Wallet automatically.`}
            </p>
          </div>
        ) : (
          <p className="font-body-sm text-xs sm:text-sm text-emerald-900/90 leading-relaxed">
            {lang === "fr"
              ? `${creditedAmount !== undefined ? `Votre cagnotte complète de ${formatXAF(creditedAmount)} a été rechargée sur votre Portefeuille.` : isPrivate ? "Votre cagnotte a été rechargée automatiquement sur votre Portefeuille." : "Votre cagnotte a été rechargée automatiquement sur votre Portefeuille (+25% des frais inclus)."} Vous pouvez effectuer votre retrait à tout moment, ou laisser vos fonds pour cotiser automatiquement.`
              : `${creditedAmount !== undefined ? `Your full pot of ${formatXAF(creditedAmount)} has been credited to your Wallet.` : isPrivate ? "Your pot has been automatically credited to your Wallet." : "Your pot has been automatically credited to your Wallet (+25% fees included)."} You can withdraw your funds anytime or leave them to contribute automatically.`}
          </p>
        )}

        <Link
          href="/wallet"
          className="w-full sm:w-auto sm:self-end inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 active:scale-95 text-white font-bold text-xs sm:text-sm shadow-sm transition-all"
        >
          <span className="material-symbols-outlined text-[18px]">payments</span>
          <span>{lang === "fr" ? "Voir mon portefeuille & Retirer" : "View my wallet & Withdraw"}</span>
        </Link>
      </div>
    </section>
  );
}
