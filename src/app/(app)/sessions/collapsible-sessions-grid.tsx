"use client";

import { useState, type ReactNode } from "react";
import { playUiTapSound } from "@/lib/sound-effects";
import type { Lang } from "@/lib/i18n/translations";

interface CollapsibleSessionsGridProps {
  items: ReactNode[];
  lang: Lang;
  initialVisibleCount?: number;
}

/**
 * Renders an ordered list of tontine session cards, collapsing extra items behind
 * a "Voir tout (+N)" / "See all (+N)" toggle button until expanded by the user.
 */
export function CollapsibleSessionsGrid({
  items,
  lang,
  initialVisibleCount = 1,
}: CollapsibleSessionsGridProps) {
  const [showAll, setShowAll] = useState(false);

  const hasMore = items.length > initialVisibleCount;
  const hiddenCount = Math.max(0, items.length - initialVisibleCount);
  const visibleItems = showAll || !hasMore ? items : items.slice(0, initialVisibleCount);

  return (
    <div>
      <div className="flex flex-col gap-3 lg:grid lg:grid-cols-2 xl:grid-cols-3 lg:gap-3.5">
        {visibleItems}
      </div>

      {hasMore && (
        <button
          type="button"
          onClick={() => {
            playUiTapSound();
            setShowAll((prev) => !prev);
          }}
          className={`mt-2.5 w-full py-2.5 px-4 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-colors active:scale-[0.99] cursor-pointer ${
            showAll
              ? "bg-slate-100/80 hover:bg-slate-100 border-slate-200/80 text-slate-600 hover:text-slate-800"
              : "bg-emerald-50/80 hover:bg-emerald-50 border-emerald-200/80 text-emerald-800 hover:text-emerald-900 shadow-2xs"
          }`}
        >
          <span>
            {showAll
              ? lang === "en"
                ? "Show less"
                : "Voir moins"
              : lang === "en"
                ? `See all (+${hiddenCount})`
                : `Voir tout (+${hiddenCount})`}
          </span>
          <span className="material-symbols-outlined text-[17px]">
            {showAll ? "expand_less" : "expand_more"}
          </span>
        </button>
      )}
    </div>
  );
}
