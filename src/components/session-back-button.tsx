"use client";

import { useRouter } from "next/navigation";
import { translate, type Lang } from "@/lib/i18n/translations";

/**
 * Compact back button rendered inside fixed/static page headers on routes
 * where the layout-level BackBar is hidden so the header remains pinned on scroll.
 */
export function SessionBackButton({ lang }: { lang: Lang }) {
  const router = useRouter();

  return (
    <div className="pb-1.5">
      <button
        type="button"
        onClick={() => router.back()}
        className="inline-flex items-center gap-1 font-label-md text-label-md text-on-surface-variant hover:text-primary transition-colors -ml-1 px-1 py-1 rounded cursor-pointer"
      >
        <span className="material-symbols-outlined text-[20px]">arrow_back</span>
        {translate(lang, "goBack")}
      </button>
    </div>
  );
}
