"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { type Lang } from "@/lib/i18n/translations";

export function RejoinButton({
  tontineSessionId,
  lang,
}: {
  tontineSessionId: string;
  lang: Lang;
}) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleRejoin() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${tontineSessionId}/rejoin`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          data.error ||
            (lang === "fr"
              ? "Impossible de réintégrer la cotisation."
              : "Could not rejoin this cotisation."),
        );
        setLoading(false);
        return;
      }
      router.refresh();
    } catch {
      setError(
        lang === "fr"
          ? "Erreur réseau lors de la réintégration."
          : "Network error while rejoining.",
      );
      setLoading(false);
    }
  }

  return (
    <div className="w-full flex flex-col items-center gap-2">
      <button
        type="button"
        onClick={handleRejoin}
        disabled={loading}
        className="w-full py-3 px-5 rounded-xl bg-primary hover:opacity-95 text-on-primary font-bold text-sm flex items-center justify-center gap-2 shadow-sm transition-all active:scale-95 cursor-pointer disabled:opacity-60"
      >
        <span className="material-symbols-outlined text-[18px]">replay</span>
        <span>
          {loading
            ? lang === "fr"
              ? "Réintégration en cours..."
              : "Rejoining..."
            : lang === "fr"
              ? "Réintégrer la cotisation"
              : "Rejoin Cotisation"}
        </span>
      </button>
      {error && <p className="text-xs text-error font-semibold text-center">{error}</p>}
    </div>
  );
}
