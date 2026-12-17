"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { Lang } from "@/lib/i18n/translations";

/**
 * Shared Screen 3 (Confirmation de soumission) card used both immediately
 * after submitting KYC documents in KycModal and when revisiting a pending
 * public cotisation join/verification state.
 */
export function KycPendingConfirmationCard({
  lang,
  title,
  subtitle,
  body,
  children,
  onNavigate,
}: {
  lang: Lang;
  title?: string;
  subtitle?: string;
  body: string;
  children?: ReactNode;
  onNavigate?: () => void;
}) {
  const isFr = lang === "fr";
  const resolvedTitle = title ?? (isFr ? "Demande soumise avec succès !" : "Request submitted successfully!");
  const nextSteps = [
    isFr ? "Vérification des pièces par DIVA Asso" : "Document verification by DIVA Asso",
    isFr ? "Notification dès validation" : "Notification upon approval",
    isFr ? "Accès complet à la cotisation" : "Full access to the cotisation",
  ];

  return (
    <div className="w-full flex flex-col items-center text-center">
      <div className="w-20 h-20 rounded-full bg-emerald-100/90 border-4 border-emerald-50 flex items-center justify-center text-[#064e3b] mb-4 shadow-2xs">
        <span
          className="material-symbols-outlined text-[40px]"
          style={{ fontVariationSettings: "'FILL' 1" }}
        >
          verified_user
        </span>
      </div>

      <h2 className="text-xl font-extrabold text-primary tracking-tight mb-1.5">{resolvedTitle}</h2>
      {subtitle && <p className="text-xs sm:text-sm font-bold text-on-surface mb-2">{subtitle}</p>}
      {children}
      <p className="text-xs sm:text-sm text-on-surface-variant max-w-sm leading-relaxed mb-5">{body}</p>

      <div className="w-full rounded-2xl border border-outline-variant/60 bg-surface p-4 text-left space-y-3.5 shadow-2xs">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-on-surface-variant">{isFr ? "Statut" : "Status"}</span>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold">
            <span className="material-symbols-outlined text-[14px]">schedule</span>
            {isFr ? "En cours d'examen" : "Under review"}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-outline-variant/40">
          <span className="text-xs font-medium text-on-surface-variant">
            {isFr ? "Délai estimé" : "Estimated delay"}
          </span>
          <span className="text-xs font-bold text-on-surface">
            {isFr ? "Sous 24h à 48h ouvrées" : "Within 24h to 48h"}
          </span>
        </div>

        <div className="pt-2.5 border-t border-outline-variant/40 space-y-2.5">
          <p className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
            {isFr ? "Étapes suivantes" : "Next steps"}
          </p>
          <div className="space-y-2">
            {nextSteps.map((label, idx) => (
              <div key={label} className="flex items-center gap-2.5">
                <span className="w-5 h-5 rounded-full bg-emerald-100 text-[#064e3b] text-[11px] font-bold flex items-center justify-center shrink-0">
                  {idx + 1}
                </span>
                <span className="text-xs font-medium text-on-surface">{label}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="w-full mt-5 space-y-2">
        <Link
          href="/sessions"
          onClick={onNavigate}
          className="w-full py-3 rounded-xl bg-[#064e3b] hover:bg-primary text-white text-sm font-bold shadow-sm flex items-center justify-center active:scale-[0.99] transition-all"
        >
          {isFr ? "Retour à mes cotisations" : "Back to my cotisations"}
        </Link>
        <Link
          href="/profile"
          onClick={onNavigate}
          className="w-full py-2 rounded-xl text-primary hover:bg-surface-container-low text-xs sm:text-sm font-semibold flex items-center justify-center transition-colors"
        >
          {isFr ? "Voir mon profil" : "View my profile"}
        </Link>
      </div>
    </div>
  );
}
