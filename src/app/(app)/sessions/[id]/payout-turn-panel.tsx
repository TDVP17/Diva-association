"use client";

import Link from "next/link";
import { formatXAF } from "@/lib/format-currency";
import type { Lang } from "@/lib/i18n/translations";

type PayoutStatus = "DETAILS_SUBMITTED" | "RELEASED" | "CONFIRMED" | null;

export function PayoutTurnPanel({
  beneficiaryName,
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

  if (!isAlreadyCredited) {
    return null;
  }

  return (
    <section
      className={`mb-stack-gap-lg overflow-hidden rounded-2xl border-2 p-4 sm:p-5 shadow-sm ${isPartial
          ? "border-amber-400/70 bg-gradient-to-br from-amber-50/90 via-emerald-50/40 to-white"
          : "border-emerald-500/50 bg-gradient-to-br from-emerald-50 via-teal-50/40 to-white"
        }`}
    >
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0 flex-1">
          <div
            className={`flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-2xl text-white shadow-xs ${isPartial ? "bg-amber-600" : "bg-emerald-700"
              }`}
          >
            <span className="material-symbols-outlined text-[24px]">account_balance_wallet</span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${isPartial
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
            </div>

            <h3 className="font-title-md text-title-md font-bold text-emerald-950 mt-1">
              {beneficiaryName
                ? lang === "fr"
                  ? `Félicitations ${beneficiaryName} ! 🏆`
                  : `Congratulations ${beneficiaryName}! 🏆`
                : lang === "fr"
                  ? "C'est votre tour de bouffer la cagnotte ! 🏆"
                  : "It's your turn to receive the pot! 🏆"}
            </h3>

            {isPartial ? (
              <div className="mt-2 flex flex-col gap-2">
                <div className="grid grid-cols-3 gap-2 rounded-xl bg-white/90 border border-amber-200/80 p-2.5 text-xs">
                  <div>
                    <span className="text-[10px] text-slate-500 block">
                      {lang === "fr" ? "Déjà crédité" : "Already credited"}
                    </span>
                    <strong className="text-emerald-800 font-extrabold">
                      {formatXAF(creditedAmount ?? 0)}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">
                      {lang === "fr" ? "Reste à recevoir" : "Remaining"}
                    </span>
                    <strong className="text-amber-700 font-extrabold">
                      {formatXAF(remainingExpected)}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">
                      {lang === "fr" ? "Total prévu" : "Expected total"}
                    </span>
                    <strong className="text-slate-900 font-extrabold">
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
              <p className="font-body-sm text-xs sm:text-sm text-emerald-900/90 mt-1 leading-relaxed">
                {lang === "fr"
                  ? `${creditedAmount !== undefined ? `Votre cagnotte complète de ${formatXAF(creditedAmount)} a été rechargée sur votre Portefeuille.` : isPrivate ? "Votre cagnotte a été rechargée automatiquement sur votre Portefeuille." : "Votre cagnotte a été rechargée automatiquement sur votre Portefeuille (+25% des frais inclus)."} Vous pouvez effectuer votre retrait à tout moment, ou laisser vos fonds pour cotiser automatiquement.`
                  : `${creditedAmount !== undefined ? `Your full pot of ${formatXAF(creditedAmount)} has been credited to your Wallet.` : isPrivate ? "Your pot has been automatically credited to your Wallet." : "Your pot has been automatically credited to your Wallet (+25% fees included)."} You can withdraw your funds anytime or leave them to contribute automatically.`}
              </p>
            )}
          </div>
        </div>

        <Link
          href="/wallet"
          className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 active:scale-95 text-white font-bold text-xs sm:text-sm shadow-sm transition-all flex-shrink-0"
        >
          <span className="material-symbols-outlined text-[18px]">payments</span>
          <span>{lang === "fr" ? "Voir mon portefeuille & Retirer" : "View my wallet & Withdraw"}</span>
        </Link>
      </div>
    </section>
  );
}
