"use client";

import { useState } from "react";
import type { Lang } from "@/lib/i18n/translations";

interface FeesInfoAccordionProps {
  lang: Lang;
  contributionAmount?: number;
  serviceFee?: number;
  isPrivate?: boolean;
}

export function FeesInfoAccordion({
  lang,
  isPrivate = false,
}: FeesInfoAccordionProps) {
  const [isOpen, setIsOpen] = useState(false);
  const isFr = lang === "fr";

  return (
    <div className="mb-stack-gap-lg bg-surface rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant overflow-hidden">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="w-full p-4 flex items-center justify-between hover:bg-surface-container-low transition-colors cursor-pointer text-left"
        aria-expanded={isOpen}
      >
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-700 flex items-center justify-center flex-shrink-0">
            <span className="material-symbols-outlined text-[22px]">account_balance_wallet</span>
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-title-sm text-title-sm text-on-surface font-bold">
                {isFr ? "Comment fonctionnent les frais ?" : "How Do Fees Work?"}
              </h2>
              <span className={`font-label-sm text-xs px-2.5 py-0.5 rounded-full border font-semibold ${
                isPrivate
                  ? "bg-amber-50 text-amber-800 border-amber-200/80"
                  : "bg-emerald-50 text-emerald-800 border-emerald-200/80"
              }`}>
                {isPrivate
                  ? (isFr ? "Cotisation privée" : "Private Cotisation")
                  : (isFr ? "Cotisation publique" : "Public Cotisation")}
              </span>
            </div>
            <p className="font-label-sm text-xs text-on-surface-variant mt-0.5">
              {isOpen
                ? isFr
                  ? "Cliquez pour refermer les explications"
                  : "Click to close explanations"
                : isFr
                ? "Cliquez pour voir les détails"
                : "Click to view details"}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-on-surface-variant flex-shrink-0">
          <span className="font-label-sm text-xs hidden sm:inline">
            {isOpen ? (isFr ? "Fermer" : "Close") : (isFr ? "Ouvrir" : "Open")}
          </span>
          <span
            className={`material-symbols-outlined transition-transform duration-200 ${
              isOpen ? "rotate-180" : ""
            }`}
          >
            expand_more
          </span>
        </div>
      </button>

      {isOpen && (
        <div className="border-t border-surface-variant p-4 sm:p-5 bg-surface-container-low/30 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* 1. Frais de paiement */}
            <div className="p-3.5 bg-white rounded-xl border border-surface-variant flex flex-col justify-between">
              <div className="flex items-center gap-2 mb-1.5">
                <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center flex-shrink-0">
                  <span className="material-symbols-outlined text-[18px]">phone_android</span>
                </div>
                <div>
                  <h3 className="font-semibold text-on-surface text-xs sm:text-sm">
                    {isFr ? "Frais de paiement" : "Payment Fees"}
                  </h3>
                  <span className="text-[11px] font-bold text-primary">
                    {isPrivate ? "0% Portefeuille · 5,1% Mobile" : "0% Portefeuille · 3,1% Mobile"}
                  </span>
                </div>
              </div>
              <p className="text-xs text-on-surface-variant leading-relaxed">
                {isFr
                  ? (isPrivate
                      ? "0% de frais via votre Portefeuille virtuel DIVA Asso. 5,1% de frais lors d'un paiement direct Orange/MTN."
                      : "0% de frais par Portefeuille DIVA Asso. 3,1% de frais en paiement direct Orange/MTN.")
                  : (isPrivate
                      ? "0% fees via DIVA Wallet. 5.1% transaction fee on direct Orange/MTN payments."
                      : "0% fees with DIVA Wallet. 3.1% fee on direct Orange/MTN payments.")}
              </p>
            </div>

            {/* 2. À la bouffe */}
            <div className="p-3.5 bg-white rounded-xl border border-surface-variant flex flex-col justify-between">
              <div className="flex items-center gap-2 mb-1.5">
                <div className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-700 flex items-center justify-center flex-shrink-0">
                  <span className="material-symbols-outlined text-[18px]">emoji_events</span>
                </div>
                <div>
                  <h3 className="font-semibold text-on-surface text-xs sm:text-sm">
                    {isFr ? "À la bouffe" : "When Eating the Pot"}
                  </h3>
                  <span className="text-[11px] font-bold text-emerald-700">
                    {isPrivate ? (isFr ? "Géré par le créateur" : "Managed by creator") : "+ 25 % des frais"}
                  </span>
                </div>
              </div>
              <p className="text-xs text-on-surface-variant leading-relaxed">
                {isFr
                  ? (isPrivate
                      ? "Le bénéficiaire reçoit la cagnotte intégrale selon les paramètres configurés par le créateur de cette cotisation privée."
                      : "Le bénéficiaire du tour encaisse la totalité du pot + 25% des frais de cotisation de la séance.")
                  : (isPrivate
                      ? "The beneficiary receives the full pot according to settings configured by the private manager."
                      : "The round beneficiary collects the full pot + 25% of the session fees.")}
              </p>
            </div>

            {/* 3. Amendes de retard */}
            <div className="p-3.5 bg-white rounded-xl border border-surface-variant flex flex-col justify-between">
              <div className="flex items-center gap-2 mb-1.5">
                <div className="w-8 h-8 rounded-lg bg-amber-500/10 text-amber-700 flex items-center justify-center flex-shrink-0">
                  <span className="material-symbols-outlined text-[18px]">gavel</span>
                </div>
                <div>
                  <h3 className="font-semibold text-on-surface text-xs sm:text-sm">
                    {isFr ? "En cas de retard" : "Late Fines"}
                  </h3>
                  <span className="text-[11px] font-bold text-amber-700">
                    {isPrivate ? "Paramétré par le créateur" : "50 % au bénéficiaire"}
                  </span>
                </div>
              </div>
              <p className="text-xs text-on-surface-variant leading-relaxed">
                {isFr
                  ? (isPrivate
                      ? "Pénalités appliquées selon les montants et le délai choisis par le créateur lors de la création de la cotisation privée."
                      : "50% de chaque amende payée par un retardataire est automatiquement reversée au bénéficiaire du tour.")
                  : (isPrivate
                      ? "Penalties applied based on amounts and delay chosen by the private creator."
                      : "50% of late fines paid are credited directly to the turn beneficiary.")}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
