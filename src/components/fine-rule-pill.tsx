"use client";

import { useState } from "react";
import { formatXAF } from "@/lib/format-currency";

interface FineRulePillProps {
  fineAmount: number;
  fineIntervalHours: number;
  limitTime: string;
  lang: string;
  compact?: boolean;
  className?: string;
}

export function FineRulePill({
  fineAmount,
  fineIntervalHours,
  limitTime,
  lang,
  compact = false,
  className = "",
}: FineRulePillProps) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className={`relative z-20 ${compact ? "" : "mt-1.5 max-w-md"} ${className}`}>
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsOpen((prev) => !prev);
        }}
        className={
          compact
            ? "cursor-pointer inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50/90 border border-amber-200/70 text-amber-800 text-[11px] font-medium hover:bg-amber-100 transition-colors text-left"
            : "cursor-pointer inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200/70 text-[11px] font-medium hover:bg-amber-100 transition-colors shadow-2xs"
        }
        aria-expanded={isOpen}
      >
        <span className="material-symbols-outlined text-[14px] text-amber-600 shrink-0">verified_user</span>
        <span>
          {lang === "fr" ? "Règles des amendes :" : "Fine rules:"}{" "}
          <strong className="font-semibold tabular-nums">{formatXAF(fineAmount)}</strong>
        </span>
      </button>
      {isOpen && (
        <div
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          className="font-body-sm text-[11px] text-slate-700 mt-1.5 bg-amber-50/95 p-2 rounded-lg border border-amber-200/80 leading-relaxed shadow-sm text-left"
        >
          {lang === "fr"
            ? `Amende de ${formatXAF(fineAmount)} après ${limitTime}, puis toutes les ${fineIntervalHours}h si le paiement n'est pas fait.`
            : `Fine of ${formatXAF(fineAmount)} after ${limitTime}, then every ${fineIntervalHours}h if unpaid.`}
        </div>
      )}
    </div>
  );
}
