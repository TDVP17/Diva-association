"use client";

import { useState } from "react";
import { formatXAF } from "@/lib/format-currency";
import type { Lang } from "@/lib/i18n/translations";

export interface AdminFineDetailRow {
  id: string;
  sessionTitle: string;
  isPrivate: boolean;
  payerName: string;
  slotName: string;
  status: string;
  dueDate: string;
  grossAmount: number;
  adminShareAmount: number;
  indemnityPct: number;
  indemnityAmount: number;
  indemnityDistributed: boolean;
  indemnityDistributedAt: string | null;
  indemnityRecipientName: string | null;
  indemnityRecipientSlotsCount: number;
  notified: boolean;
}

export function AdminFinesCard({
  adminFinesShare,
  totalGrossFines,
  fineDetails,
  lang,
}: {
  adminFinesShare: number;
  totalGrossFines: number;
  fineDetails: AdminFineDetailRow[];
  lang: Lang;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"paid" | "indemnities">("paid");

  const paidRows = fineDetails;
  const indemnityRows = fineDetails.filter(
    (f) => f.indemnityDistributed && f.indemnityAmount > 0,
  );
  const totalIndemnitiesPaid = indemnityRows.reduce(
    (sum, r) => sum + r.indemnityAmount,
    0,
  );

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-left bg-white hover:bg-emerald-50/40 rounded-2xl shadow-sm border border-slate-200 hover:border-emerald-400 p-4 transition-all cursor-pointer group flex flex-col justify-between"
      >
        <div className="flex items-center justify-between gap-2 w-full">
          <p className="text-xs font-bold text-slate-500 uppercase">
            {lang === "fr" ? "Amendes (Part Admin)" : "Fines (Admin Share)"}
          </p>
          <span className="material-symbols-outlined text-[18px] text-emerald-700 group-hover:translate-x-0.5 transition-transform">
            open_in_new
          </span>
        </div>
        <p className="text-xl font-extrabold text-emerald-900 mt-1">
          {formatXAF(adminFinesShare)}
        </p>
        <p className="text-[11px] text-slate-500 mt-1">
          {lang === "fr"
            ? `Total collecté : ${formatXAF(totalGrossFines)} · Cliquer pour voir le détail`
            : `Gross collected: ${formatXAF(totalGrossFines)} · Click for details`}
        </p>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
          onClick={() => setOpen(false)}
        >
          <div
            className="bg-white rounded-3xl w-full max-w-2xl p-6 shadow-2xl border border-slate-100 max-h-[90vh] flex flex-col gap-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
                  {lang === "fr"
                    ? "Détail des amendes & part de 50 %"
                    : "Fines Breakdown & 50% Indemnity"}
                </h3>
                <p className="text-xs text-slate-500">
                  {lang === "fr"
                    ? `Part Admin : ${formatXAF(adminFinesShare)} · Indemnités versées : ${formatXAF(totalIndemnitiesPaid)}`
                    : `Admin Share: ${formatXAF(adminFinesShare)} · Indemnities Paid: ${formatXAF(totalIndemnitiesPaid)}`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 hover:bg-slate-200 flex items-center justify-center cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            <div className="flex gap-2 border-b border-slate-200 pb-2">
              <button
                type="button"
                onClick={() => setTab("paid")}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors ${
                  tab === "paid"
                    ? "bg-emerald-700 text-white"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                {lang === "fr"
                  ? `Amendes payées (${paidRows.length})`
                  : `Fines Paid (${paidRows.length})`}
              </button>
              <button
                type="button"
                onClick={() => setTab("indemnities")}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors ${
                  tab === "indemnities"
                    ? "bg-emerald-700 text-white"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                {lang === "fr"
                  ? `Parts 50 % reçues & notifiées (${indemnityRows.length})`
                  : `50% Indemnities Received & Notified (${indemnityRows.length})`}
              </button>
            </div>

            <div className="overflow-y-auto flex-1 flex flex-col gap-2.5 pr-1">
              {tab === "paid" ? (
                paidRows.length === 0 ? (
                  <p className="text-xs text-slate-500 text-center py-6">
                    {lang === "fr"
                      ? "Aucune amende réglée enregistrée."
                      : "No settled fines recorded yet."}
                  </p>
                ) : (
                  paidRows.map((f) => (
                    <div
                      key={f.id}
                      className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-slate-900">
                          {f.slotName} ({f.payerName})
                        </p>
                        <p className="text-slate-500">
                          {f.sessionTitle} ·{" "}
                          {new Date(f.dueDate).toLocaleDateString(
                            lang === "fr" ? "fr-FR" : "en-GB",
                            { timeZone: "Africa/Douala" },
                          )}
                        </p>
                      </div>
                      <div className="text-left sm:text-right flex-shrink-0">
                        <p className="font-extrabold text-emerald-800">
                          {lang === "fr" ? "Part Admin :" : "Admin:"}{" "}
                          {formatXAF(f.adminShareAmount)}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {lang === "fr" ? "Amende payée :" : "Fine paid:"}{" "}
                          {formatXAF(f.grossAmount)} ({f.status})
                        </p>
                      </div>
                    </div>
                  ))
                )
              ) : indemnityRows.length === 0 ? (
                <p className="text-xs text-slate-500 text-center py-6">
                  {lang === "fr"
                    ? "Aucune indemnité de 50 % encore versée."
                    : "No 50% indemnity credited yet."}
                </p>
              ) : (
                indemnityRows.map((f) => (
                  <div
                    key={`ind-${f.id}`}
                    className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-emerald-950">
                        {f.indemnityRecipientName || "—"}
                        {f.indemnityRecipientSlotsCount > 1
                          ? ` (${f.indemnityRecipientSlotsCount} ${lang === "fr" ? "noms" : "slots"})`
                          : ""}
                      </p>
                      <p className="text-emerald-800/80">
                        {lang === "fr"
                          ? `Suite au retard de ${f.slotName} (${f.payerName}) · ${f.sessionTitle}`
                          : `For late payment by ${f.slotName} (${f.payerName}) · ${f.sessionTitle}`}
                      </p>
                      {f.indemnityDistributedAt && (
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {lang === "fr" ? "Versé le " : "Credited on "}
                          {new Date(f.indemnityDistributedAt).toLocaleDateString(
                            lang === "fr" ? "fr-FR" : "en-GB",
                            { timeZone: "Africa/Douala" },
                          )}
                        </p>
                      )}
                    </div>
                    <div className="text-left sm:text-right flex-shrink-0 flex flex-col items-start sm:items-end gap-1">
                      <span className="font-extrabold text-emerald-800 text-sm">
                        +{formatXAF(f.indemnityAmount)} ({f.indemnityPct}%)
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          f.notified
                            ? "bg-emerald-100 text-emerald-800 border border-emerald-300"
                            : "bg-amber-100 text-amber-800 border border-amber-200"
                        }`}
                      >
                        <span className="material-symbols-outlined text-[12px]">
                          {f.notified ? "mark_email_read" : "schedule"}
                        </span>
                        {f.notified
                          ? lang === "fr"
                            ? "Portefeuille & Mail notifiés"
                            : "Wallet & Email notified"
                          : lang === "fr"
                            ? "Crédité en portefeuille"
                            : "Credited to wallet"}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
