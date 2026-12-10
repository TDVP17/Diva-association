"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { type Lang } from "@/lib/i18n/translations";

export function CycleFinishedActions({
  tontineSessionId,
  isPrivateOwner,
  lang,
}: {
  tontineSessionId: string;
  isPrivateOwner?: boolean;
  lang: Lang;
}) {
  const router = useRouter();
  const [stayConfirmed, setStayConfirmed] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleLeave() {
    const confirmMsg =
      lang === "fr"
        ? "Êtes-vous sûr de vouloir quitter cette cotisation ? Vous ne participerez pas au prochain cycle."
        : "Are you sure you want to leave this cotisation? You will not be enrolled in the next cycle.";
    if (!window.confirm(confirmMsg)) return;

    setLeaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${tontineSessionId}/leave`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          data.error ||
            (lang === "fr"
              ? "Impossible de quitter cette cotisation."
              : "Could not leave this cotisation."),
        );
        setLeaving(false);
        return;
      }
      router.push("/sessions");
      router.refresh();
    } catch {
      setError(
        lang === "fr"
          ? "Erreur réseau lors de la sortie."
          : "Network error while leaving.",
      );
      setLeaving(false);
    }
  }

  return (
    <div className="mt-3 pt-3 border-t border-emerald-500/30 flex flex-col gap-2.5">
      <div className="inline-flex items-center gap-1.5 text-[11px] font-bold text-amber-200">
        <span className="material-symbols-outlined text-[16px]">verified</span>
        <span>
          {lang === "fr"
            ? "Aucune amende impayée · Vous restez maintenu(e) pour le prochain cycle"
            : "No unpaid fines · You remain enrolled for the next cycle"}
        </span>
      </div>

      {stayConfirmed ? (
        <p className="text-xs font-semibold text-emerald-200 bg-emerald-900/60 border border-emerald-400/30 rounded-xl px-3 py-2">
          {lang === "fr"
            ? "✅ Parfait ! Votre maintien pour le prochain cycle est confirmé. Vous pouvez aussi ajuster vos noms ci-dessous."
            : "✅ Confirmed! You are staying for the next cycle. You can also adjust your names below."}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setStayConfirmed(true)}
            className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-emerald-950 font-bold text-xs flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer shadow-sm"
          >
            <span className="material-symbols-outlined text-[16px]">check_circle</span>
            <span>
              {lang === "fr" ? "Rester dans la cotisation" : "Stay in Cotisation"}
            </span>
          </button>

          {!isPrivateOwner && (
            <button
              type="button"
              onClick={handleLeave}
              disabled={leaving}
              className="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-red-500/20 border border-white/25 hover:border-red-300/60 text-white font-bold text-xs flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-[16px]">logout</span>
              <span>
                {leaving
                  ? lang === "fr"
                    ? "Sortie en cours..."
                    : "Leaving..."
                  : lang === "fr"
                    ? "Quitter la cotisation"
                    : "Leave Cotisation"}
              </span>
            </button>
          )}
        </div>
      )}

      {error && <p className="text-xs text-red-200 font-semibold">{error}</p>}
    </div>
  );
}
