"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { translate, type Lang } from "@/lib/i18n/translations";
import { getCycleDateForRound } from "@/lib/tontine-engine";
import { playCelebrationSound } from "@/lib/sound-effects";
import type { TontineType } from "@/generated/prisma/enums";

export interface MemberSlotInfo {
  id: string;
  beneficiaryName: string;
  officialPosition: number | null;
  ballDrawn: number | null;
  isPaidOut?: boolean;
}

/**
 * Compact header row placed directly under CotisationHeroCard:
 * - Left: optional "Voir la description" toggle pill
 * - Right corner: compact "Tours à bouffe (N) ⌄" pill that expands the member's
 *   slots/positions/payout dates without taking an extra fixed banner card.
 */
export function TonTourBanner({
  mySlots,
  sessionType,
  startDate,
  tontineSessionId,
  isBeneficiaryTurn = false,
  designatedSlotId,
  isPrivate = false,
  showTurns = true,
  description,
  lang,
}: {
  mySlots: MemberSlotInfo[];
  sessionType: TontineType;
  startDate: Date;
  tontineSessionId?: string;
  isBeneficiaryTurn?: boolean;
  designatedSlotId?: string | null;
  isPrivate?: boolean;
  showTurns?: boolean;
  description?: string | null;
  lang: Lang;
}) {
  const router = useRouter();
  const [turnsOpen, setTurnsOpen] = useState(false);
  const [descOpen, setDescOpen] = useState(false);
  const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string>) => translate(lang, key, vars);

  const hasDescription = Boolean(description && description.trim().length > 0);
  const hasTurns = showTurns && mySlots && mySlots.length > 0;

  if (!hasDescription && !hasTurns) return null;

  const hasUndrawnSlots = isPrivate
    ? mySlots.some((s) => s.officialPosition === null)
    : mySlots.some((s) => s.ballDrawn === null);

  function getSlotDate(pos: number | null) {
    if (pos === null) return "";
    try {
      const cycleDate = getCycleDateForRound(sessionType, startDate, pos);
      return cycleDate.toLocaleDateString(lang === "fr" ? "fr-FR" : "en-US", {
        timeZone: "Africa/Douala",
        day: "numeric",
        month: "long",
        year: "numeric",
      });
    } catch {
      return "";
    }
  }

  function getPosLabel(pos: number | null) {
    if (pos === null) return "";
    if (pos === 1) return lang === "fr" ? "1ère position" : "1st position";
    if (pos === 2) return lang === "fr" ? "2e position" : "2nd position";
    if (pos === 3) return lang === "fr" ? "3e position" : "3rd position";
    return `${pos}e position`;
  }

  const sortedSlots = [...(mySlots || [])].sort((a, b) => {
    const posA = a.officialPosition ?? 999999;
    const posB = b.officialPosition ?? 999999;
    return posA - posB;
  });

  return (
    <div className="my-1.5 w-full select-none">
      {/* Compact Single Row: Description pill (left) + Tours à bouffe (N) pill (right corner) */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        {hasDescription ? (
          <button
            type="button"
            onClick={() => setDescOpen((prev) => !prev)}
            className="cursor-pointer inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200/80 font-medium text-[11px] hover:bg-emerald-100 transition-colors shadow-2xs"
          >
            <span className="text-[12px]">✨</span>
            <span>{t("seeDescription")}</span>
            <span className="material-symbols-outlined text-[14px]">
              {descOpen ? "expand_less" : "expand_more"}
            </span>
          </button>
        ) : (
          <span />
        )}

        {hasTurns && (
          <button
            type="button"
            onClick={() => {
              playCelebrationSound();
              setTurnsOpen((prev) => !prev);
            }}
            aria-expanded={turnsOpen}
            className="ml-auto cursor-pointer inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200/80 text-[11px] font-bold transition-colors shadow-2xs"
          >
            <span>
              {lang === "fr"
                ? `Tours à bouffe (${mySlots.length})`
                : `Payout turns (${mySlots.length})`}
            </span>
            <span className="material-symbols-outlined text-[15px]">
              {turnsOpen ? "expand_less" : "expand_more"}
            </span>
          </button>
        )}
      </div>

      {/* Collapsible Description */}
      {hasDescription && descOpen && (
        <p className="font-body-sm text-xs text-on-surface-variant mt-1.5 whitespace-pre-line leading-relaxed bg-surface-container-low/80 p-2.5 rounded-xl border border-surface-variant">
          {description}
        </p>
      )}

      {/* Collapsible Tours à bouffe Panel */}
      {hasTurns && turnsOpen && (
        <div className="mt-2 p-2.5 rounded-2xl bg-white border border-slate-200/80 shadow-sm flex flex-col gap-2">
          {hasUndrawnSlots ? (
            <div
              onClick={() => {
                if (!isPrivate && tontineSessionId) router.push(`/sessions/${tontineSessionId}/draw`);
              }}
              role={isPrivate ? undefined : "button"}
              tabIndex={isPrivate ? undefined : 0}
              onKeyDown={(e) => {
                if (!isPrivate && (e.key === "Enter" || e.key === " ") && tontineSessionId) {
                  router.push(`/sessions/${tontineSessionId}/draw`);
                }
              }}
              className={`flex items-center gap-2.5 p-2 rounded-xl bg-amber-50/70 border border-amber-200/70 ${
                isPrivate ? "" : "cursor-pointer hover:bg-amber-50 transition-colors"
              }`}
            >
              <span className="text-base">🎲</span>
              <div className="min-w-0 flex-1">
                <p className="font-bold text-slate-900 text-xs">
                  {isPrivate
                    ? lang === "fr"
                      ? "Classement des tours en attente"
                      : "Payout order pending"
                    : lang === "fr"
                      ? "Tirez votre boule chanceuse !"
                      : "Pick your lucky ball!"}
                </p>
                <p className="text-[11px] text-slate-600">
                  {isPrivate
                    ? lang === "fr"
                      ? "Le gestionnaire n'a pas encore attribué les positions."
                      : "The manager has not assigned positions yet."
                    : lang === "fr"
                      ? "Cliquez pour participer au tirage et découvrir votre date."
                      : "Click to join the draw and see your date."}
                </p>
              </div>
              {!isPrivate && (
                <span className="material-symbols-outlined text-amber-800 text-[18px]">arrow_forward</span>
              )}
            </div>
          ) : (
            <>
              <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider px-0.5">
                {lang === "fr"
                  ? `Détails de vos ${mySlots.length} tour(s) à bouffe :`
                  : `Your ${mySlots.length} payout turn(s):`}
              </p>
              {sortedSlots.map((s) => {
                const isThisSlotTurn = isBeneficiaryTurn && s.id === designatedSlotId;
                const isPaidOut = Boolean(s.isPaidOut);
                const posStr = getPosLabel(s.officialPosition);
                const dateStr = getSlotDate(s.officialPosition);

                return (
                  <div
                    key={s.id}
                    className={`flex items-center justify-between gap-2 p-2.5 rounded-xl border transition-all ${
                      isPaidOut
                        ? "bg-emerald-50/60 border-emerald-200"
                        : isThisSlotTurn
                          ? "bg-emerald-50/90 border-emerald-300 shadow-xs"
                          : "bg-slate-50/70 border-slate-100"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {isPaidOut && (
                          <span
                            className="material-symbols-outlined text-[16px] text-emerald-700"
                            title={lang === "fr" ? "Déjà bouffé" : "Already paid out"}
                          >
                            check_circle
                          </span>
                        )}
                        <span className="font-bold text-xs sm:text-sm text-slate-900">
                          {s.beneficiaryName}
                        </span>
                        {posStr && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-700 font-semibold shadow-2xs">
                            {posStr}
                          </span>
                        )}
                        {isPaidOut ? (
                          <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 font-bold">
                            <span className="material-symbols-outlined text-[12px]">check</span>
                            <span>{lang === "fr" ? "Bouffé" : "Paid out"}</span>
                          </span>
                        ) : isThisSlotTurn ? (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-600 text-white font-bold animate-pulse shadow-xs">
                            {lang === "fr" ? "C'est le moment ! 🎉" : "Right now! 🎉"}
                          </span>
                        ) : null}
                      </div>
                      {dateStr && (
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {lang === "fr" ? `Date : ${dateStr}` : `Date: ${dateStr}`}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}
    </div>
  );
}
