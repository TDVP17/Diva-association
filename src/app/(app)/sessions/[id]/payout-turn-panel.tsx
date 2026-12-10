"use client";

import Link from "next/link";
import type { Lang } from "@/lib/i18n/translations";

type PayoutStatus = "DETAILS_SUBMITTED" | "RELEASED" | "CONFIRMED" | null;

export function PayoutTurnPanel({
  beneficiaryName,
  status,
  lang,
}: {
  membershipSlotId: string;
  beneficiaryName?: string;
  payoutId: string | null;
  status: PayoutStatus;
  lang: Lang;
}) {
  const isAlreadyCredited = status === "CONFIRMED" || status === "RELEASED";

  if (!isAlreadyCredited) {
    return null;
  }

  return (
    <section className="mb-stack-gap-lg overflow-hidden rounded-2xl border-2 border-emerald-500/50 bg-gradient-to-br from-emerald-50 via-teal-50/40 to-white p-5 shadow-sm">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-2xl bg-emerald-700 text-white shadow-xs">
            <span className="material-symbols-outlined text-[28px]">account_balance_wallet</span>
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                <span className="material-symbols-outlined text-[13px]">check_circle</span>
                <span>{lang === "fr" ? "Bouffe créditée sur Portefeuille" : "Pot credited to Wallet"}</span>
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
            <p className="font-body-sm text-xs sm:text-sm text-emerald-900/90 mt-1 leading-relaxed">
              {lang === "fr"
                ? "Votre cagnotte a été rechargée automatiquement sur votre Portefeuille (+25% des frais inclus). Vous pouvez effectuer votre retrait à tout moment, ou laisser vos fonds pour cotiser automatiquement."
                : "Your pot has been automatically credited to your Wallet (+25% fees included). You can withdraw your funds anytime or leave them to contribute automatically."}
            </p>
          </div>
        </div>

        <Link
          href="/wallet"
          className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 active:scale-95 text-white font-bold text-xs sm:text-sm shadow-sm transition-all"
        >
          <span className="material-symbols-outlined text-[18px]">payments</span>
          <span>{lang === "fr" ? "Voir mon portefeuille & Retirer" : "View my wallet & Withdraw"}</span>
        </Link>
      </div>
    </section>
  );
}
