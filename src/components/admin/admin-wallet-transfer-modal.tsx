"use client";

import { useEffect, useMemo, useState } from "react";
import { formatXAF } from "@/lib/format-currency";
import type { Lang } from "@/lib/i18n/translations";

interface TransferUserOption {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  memberCode: string | null;
  walletBalance: number;
}

export function AdminWalletTransferModal({
  lang,
  open,
  onClose,
  initialFromUserId = "",
  onTransferred,
}: {
  lang: Lang;
  open: boolean;
  onClose: () => void;
  initialFromUserId?: string;
  onTransferred?: (payload: {
    fromUserId: string;
    toUserId: string;
    fromBalanceAfter: number;
    toBalanceAfter: number;
  }) => void;
}) {
  const [users, setUsers] = useState<TransferUserOption[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [fromSearch, setFromSearch] = useState("");
  const [toSearch, setToSearch] = useState("");
  const [fromUserId, setFromUserId] = useState(initialFromUserId);
  const [toUserId, setToUserId] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [prevOpenKey, setPrevOpenKey] = useState(`${open}:${initialFromUserId}`);
  const openKey = `${open}:${initialFromUserId}`;
  if (openKey !== prevOpenKey) {
    setPrevOpenKey(openKey);
    if (open) {
      setFromUserId(initialFromUserId || "");
      setToUserId("");
      setAmountInput("");
      setReason("");
      setError(null);
      setSuccess(null);
    }
  }

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    async function loadUsers() {
      setLoadingUsers(true);
      try {
        const res = await fetch("/api/admin/wallet-transfer");
        const data = await res.json();
        if (!cancelled && res.ok && Array.isArray(data.users)) {
          setUsers(data.users);
        }
      } catch {
        // Ignore fetch errors cleanly
      } finally {
        if (!cancelled) setLoadingUsers(false);
      }
    }

    void loadUsers();
    return () => {
      cancelled = true;
    };
  }, [open]);

  const filteredFromUsers = useMemo(() => {
    const q = fromSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.memberCode && u.memberCode.toLowerCase().includes(q)) ||
        (u.phone && u.phone.includes(q)),
    );
  }, [users, fromSearch]);

  const filteredToUsers = useMemo(() => {
    const q = toSearch.trim().toLowerCase();
    return users.filter((u) => {
      if (u.id === fromUserId) return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.memberCode && u.memberCode.toLowerCase().includes(q)) ||
        (u.phone && u.phone.includes(q))
      );
    });
  }, [users, toSearch, fromUserId]);

  const selectedFromUser = users.find((u) => u.id === fromUserId) ?? null;
  const selectedToUser = users.find((u) => u.id === toUserId) ?? null;

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    const parsedAmount = Number(amountInput.replace(/\D/g, ""));
    if (!fromUserId || !toUserId) {
      setError(
        lang === "fr"
          ? "Veuillez sélectionner le membre source et le destinataire."
          : "Please select both source and recipient members.",
      );
      return;
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount < 100) {
      setError(
        lang === "fr"
          ? "Veuillez saisir un montant valide (minimum 100 FCFA)."
          : "Please enter a valid amount (minimum 100 FCFA).",
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/admin/wallet-transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fromUserId,
          toUserId,
          amount: Math.floor(parsedAmount),
          reason: reason.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Erreur lors du transfert.");
        return;
      }

      setUsers((prev) =>
        prev.map((u) => {
          if (u.id === fromUserId) return { ...u, walletBalance: data.fromUserBalanceAfter };
          if (u.id === toUserId) return { ...u, walletBalance: data.toUserBalanceAfter };
          return u;
        }),
      );
      setSuccess(
        lang === "fr"
          ? `Transfert de ${formatXAF(parsedAmount)} effectué avec succès de ${selectedFromUser?.name ?? "source"} vers ${selectedToUser?.name ?? "destinataire"}. Historiques mis à jour et e-mails envoyés.`
          : `Transferred ${formatXAF(parsedAmount)} successfully from ${selectedFromUser?.name ?? "source"} to ${selectedToUser?.name ?? "recipient"}.`,
      );
      setAmountInput("");
      setReason("");
      onTransferred?.({
        fromUserId,
        toUserId,
        fromBalanceAfter: data.fromUserBalanceAfter,
        toBalanceAfter: data.toUserBalanceAfter,
      });
    } catch {
      setError("Erreur réseau lors du transfert.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white rounded-2xl border border-surface-variant shadow-2xl p-5 flex flex-col gap-4 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-outline-variant/30">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-primary">swap_horiz</span>
            <h2 className="font-title-md text-title-md text-on-surface font-bold">
              {lang === "fr"
                ? "Transférer des fonds entre membres"
                : "Transfer Wallet Funds (Member → Member)"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full flex items-center justify-center text-on-surface-variant hover:bg-surface-container cursor-pointer"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        <p className="text-xs text-on-surface-variant leading-relaxed">
          {lang === "fr"
            ? "Débite le portefeuille d'un membre et crédite instantanément un autre membre. Le transfert apparaît dans leurs historiques respectifs avec notification par e-mail."
            : "Debits one member's wallet and instantly credits another member. Recorded in both histories with email notifications."}
        </p>

        {loadingUsers ? (
          <p className="text-xs text-on-surface-variant py-6 text-center">
            {lang === "fr" ? "Chargement des membres..." : "Loading members..."}
          </p>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
            {/* Source User */}
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-bold text-on-surface">
                {lang === "fr" ? "1. Membre source (à débiter)" : "1. Source Member (debit)"}
              </label>
              <input
                type="text"
                value={fromSearch}
                onChange={(e) => setFromSearch(e.target.value)}
                placeholder={lang === "fr" ? "Rechercher par nom, email ou code..." : "Search by name, email or code..."}
                className="w-full rounded-xl border border-surface-variant px-3 py-1.5 text-xs text-on-surface"
              />
              <select
                value={fromUserId}
                onChange={(e) => setFromUserId(e.target.value)}
                className="w-full rounded-xl border-2 border-emerald-600/70 px-3 py-2 text-xs text-on-surface bg-white"
              >
                <option value="">
                  {lang === "fr" ? "Sélectionner le membre source..." : "Select source member..."}
                </option>
                {filteredFromUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.memberCode || u.email}) — Solde : {formatXAF(u.walletBalance)}
                  </option>
                ))}
              </select>
              {selectedFromUser && (
                <p className="text-[11px] font-semibold text-emerald-800">
                  {lang === "fr" ? "Solde disponible :" : "Available balance:"}{" "}
                  <strong>{formatXAF(selectedFromUser.walletBalance)}</strong>
                </p>
              )}
            </div>

            {/* Destination User */}
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-bold text-on-surface">
                {lang === "fr" ? "2. Membre destinataire (à créditer)" : "2. Recipient Member (credit)"}
              </label>
              <input
                type="text"
                value={toSearch}
                onChange={(e) => setToSearch(e.target.value)}
                placeholder={lang === "fr" ? "Rechercher destinataire..." : "Search recipient..."}
                className="w-full rounded-xl border border-surface-variant px-3 py-1.5 text-xs text-on-surface"
              />
              <select
                value={toUserId}
                onChange={(e) => setToUserId(e.target.value)}
                className="w-full rounded-xl border-2 border-emerald-600/70 px-3 py-2 text-xs text-on-surface bg-white"
              >
                <option value="">
                  {lang === "fr" ? "Sélectionner le destinataire..." : "Select recipient..."}
                </option>
                {filteredToUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.memberCode || u.email}) — Solde : {formatXAF(u.walletBalance)}
                  </option>
                ))}
              </select>
            </div>

            {/* Amount */}
            <div className="flex flex-col gap-1">
              <label className="text-xs font-bold text-on-surface">
                {lang === "fr" ? "3. Montant à transférer (FCFA)" : "3. Transfer amount (FCFA)"}
              </label>
              <input
                type="text"
                inputMode="numeric"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value.replace(/\D/g, ""))}
                placeholder="Ex: 5000"
                className="w-full rounded-xl border-2 border-emerald-600/70 px-3 py-2 text-sm font-bold text-on-surface"
              />
            </div>

            {/* Reason */}
            <div className="flex flex-col gap-1">
              <label className="text-xs font-bold text-on-surface">
                {lang === "fr" ? "4. Motif (optionnel)" : "4. Reason (optional)"}
              </label>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={lang === "fr" ? "Ex: Régularisation ou avance de cotisation" : "Ex: Adjustment"}
                maxLength={250}
                className="w-full rounded-xl border border-surface-variant px-3 py-2 text-xs text-on-surface"
              />
            </div>

            {error && (
              <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-semibold">
                {error}
              </div>
            )}
            {success && (
              <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-semibold">
                {success}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl border border-surface-variant text-xs font-bold text-on-surface hover:bg-surface-container cursor-pointer"
              >
                {lang === "fr" ? "Fermer" : "Close"}
              </button>
              <button
                type="submit"
                disabled={submitting || !fromUserId || !toUserId || !amountInput}
                className="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold hover:opacity-90 cursor-pointer disabled:opacity-50"
              >
                {submitting
                  ? lang === "fr"
                    ? "Transfert en cours..."
                    : "Transferring..."
                  : lang === "fr"
                    ? "Confirmer le transfert"
                    : "Confirm Transfer"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export function AdminWalletTransferButton({ lang }: { lang: Lang }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full flex items-center justify-center gap-2 py-3.5 px-4 rounded-xl bg-surface-container-low border border-surface-variant text-primary font-title-sm text-title-sm hover:bg-surface-container active:scale-[0.99] transition-all cursor-pointer shadow-sm"
      >
        <span className="material-symbols-outlined">swap_horiz</span>
        <span>
          {lang === "fr"
            ? "Transférer des fonds entre membres (Portefeuille)"
            : "Transfer Wallet Funds Between Members"}
        </span>
      </button>

      <AdminWalletTransferModal
        lang={lang}
        open={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
