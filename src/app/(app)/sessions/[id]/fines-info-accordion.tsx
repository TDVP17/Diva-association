"use client";

import { useState } from "react";
import type { Lang } from "@/lib/i18n/translations";
import { formatXAF } from "@/lib/format-currency";

interface FinesInfoAccordionProps {
  lang: Lang;
  fineAmount: number;
  fineIntervalHours: number;
  limitTime: string;
}

export function FinesInfoAccordion({
  lang,
  fineAmount,
  fineIntervalHours,
  limitTime,
}: FinesInfoAccordionProps) {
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
          <div className="w-10 h-10 rounded-xl bg-amber-500/10 text-amber-700 flex items-center justify-center flex-shrink-0">
            <span className="material-symbols-outlined text-[22px]">gavel</span>
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-title-sm text-title-sm text-on-surface font-bold">
                {isFr ? "Comment fonctionnent les amendes ?" : "How Do Late Fines Work?"}
              </h2>
              <span className="font-label-sm text-xs px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200/80 font-semibold">
                {formatXAF(fineAmount)} / {fineIntervalHours}h
              </span>
            </div>
            <p className="font-label-sm text-xs text-on-surface-variant mt-0.5">
              {isOpen
                ? (isFr ? "Cliquez pour refermer" : "Click to close")
                : (isFr ? `Échéance ${limitTime} · ${formatXAF(fineAmount)} par retard` : `Deadline ${limitTime} · ${formatXAF(fineAmount)} fine`)}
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
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* 1. Heure limite */}
            <div className="p-3 bg-white rounded-xl border border-surface-variant flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center flex-shrink-0 mt-0.5">
                <span className="material-symbols-outlined text-[18px]">schedule</span>
              </div>
              <div className="text-xs">
                <p className="font-semibold text-on-surface text-xs sm:text-sm">
                  {isFr ? "Heure limite" : "Payment Deadline"} : <span className="text-primary font-bold">{limitTime}</span>
                </p>
                <p className="text-on-surface-variant mt-0.5 leading-relaxed text-[11px] sm:text-xs">
                  {isFr
                    ? `À régler avant ${limitTime}. Dès cette heure passée, l'amende s'applique.`
                    : `Must be paid before ${limitTime}. Once passed, the fine applies.`}
                </p>
              </div>
            </div>

            {/* 2. Montant */}
            <div className="p-3 bg-white rounded-xl border border-surface-variant flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-amber-500/10 text-amber-700 flex items-center justify-center flex-shrink-0 mt-0.5">
                <span className="material-symbols-outlined text-[18px]">payments</span>
              </div>
              <div className="text-xs">
                <p className="font-semibold text-on-surface text-xs sm:text-sm">
                  {isFr ? "Montant" : "Amount"} : <span className="text-amber-800 font-bold">{formatXAF(fineAmount)}</span> / nom
                </p>
                <p className="text-on-surface-variant mt-0.5 leading-relaxed text-[11px] sm:text-xs">
                  {isFr
                    ? `Forfait fixe de ${formatXAF(fineAmount)} par nom impayé à l'échéance.`
                    : `Fixed penalty of ${formatXAF(fineAmount)} per unpaid slot at deadline.`}
                </p>
              </div>
            </div>

            {/* 3. Périodicité */}
            <div className="p-3 bg-white rounded-xl border border-surface-variant flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-rose-500/10 text-rose-700 flex items-center justify-center flex-shrink-0 mt-0.5">
                <span className="material-symbols-outlined text-[18px]">update</span>
              </div>
              <div className="text-xs">
                <p className="font-semibold text-on-surface text-xs sm:text-sm">
                  {isFr ? "Fréquence" : "Frequency"} : <span className="text-rose-700 font-bold">Toutes les {fineIntervalHours}h</span>
                </p>
                <p className="text-on-surface-variant mt-0.5 leading-relaxed text-[11px] sm:text-xs">
                  {isFr
                    ? `1ère amende dès ${limitTime}, puis ${formatXAF(fineAmount)} toutes les ${fineIntervalHours}h de retard.`
                    : `1st fine at ${limitTime}, then ${formatXAF(fineAmount)} every ${fineIntervalHours}h.`}
                </p>
              </div>
            </div>

            {/* 4. Règlement */}
            <div className="p-3 bg-white rounded-xl border border-surface-variant flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-700 flex items-center justify-center flex-shrink-0 mt-0.5">
                <span className="material-symbols-outlined text-[18px]">account_balance_wallet</span>
              </div>
              <div className="text-xs">
                <p className="font-semibold text-on-surface text-xs sm:text-sm">
                  {isFr ? "Règlement" : "Settlement"} : <span className="text-emerald-700 font-bold">À la charge du membre</span>
                </p>
                <p className="text-on-surface-variant mt-0.5 leading-relaxed text-[11px] sm:text-xs">
                  {isFr
                    ? "Chaque membre règle ses amendes lui-même. Toutes les amendes doivent être soldées avant d'intégrer une autre cotisation."
                    : "Members settle their own fines. All fines must be settled before joining a new cotisation."}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
