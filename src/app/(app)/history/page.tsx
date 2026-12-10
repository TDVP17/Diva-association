import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { getLang, getTranslator } from "@/lib/i18n/get-lang";
import { formatXAF } from "@/lib/format-currency";
import { TONTINE_TYPE_LABELS } from "@/lib/tontine-labels";
import { normalizeCameroonPhone } from "@/lib/fapshi";
import { WalletReceiptDownloadButton } from "@/components/wallet-receipt-download-button";

interface Row {
  kind:
    | "contribution"
    | "fine"
    | "relative_contribution"
    | "duplicate_refund"
    | "payout"
    | "wallet_in"
    | "wallet_out";
  id: string;
  date: Date;
  sessionLabel: string;
  beneficiaryName: string;
  namesCount: number;
  position?: number | null;
  reason: string;
  totalAmount: number;
  pureAmount?: number;
  feeAmount?: number;
  fineAmount?: number;
  status: string;
  payerName?: string | null;
  payerPhone?: string | null;
  phoneLabel?: string | null;
  paymentChannel?: string | null;
  txRef?: string | null;
  receiptPdfUrl?: string | null;
  refundReason?: string | null;
  balanceAfter?: number | null;
}

export default async function HistoryPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  const lang = await getLang();
  const t = getTranslator(lang);

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { phone: true, name: true },
  });
  const userPhone = user?.phone ? normalizeCameroonPhone(user.phone) : null;

  const [slots, archives, contributionsForOthers, duplicateAttempts, payouts, walletTxs] = await Promise.all([
    prisma.membershipSlot.findMany({
      where: { membership: { userId: session.user.id } },
      include: {
        contributions: {
          orderBy: { dueDate: "desc" },
          include: { paidByUser: { select: { name: true } } },
        },
        fines: { orderBy: { dueDate: "desc" } },
        membership: { include: { tontineSession: true } },
      },
    }),
    prisma.transactionArchive.findMany({
      where: { userId: session.user.id },
      orderBy: { periodStart: "desc" },
    }),
    prisma.contribution.findMany({
      where: { paidByUserId: session.user.id },
      include: {
        membershipSlot: {
          include: {
            membership: { include: { user: { select: { id: true, name: true } }, tontineSession: true } },
          },
        },
      },
      orderBy: { paidAt: "desc" },
    }),
    prisma.paymentAttempt.findMany({
      where: {
        status: { in: ["DUPLICATE_PAID", "REFUND_INITIATED", "REFUNDED", "REFUND_FAILED_MANUAL_REVIEW"] },
        OR: [
          ...(userPhone ? [{ payerPhone: userPhone }] : []),
          { contribution: { membershipSlot: { membership: { userId: session.user.id } } } },
          { fine: { membershipSlot: { membership: { userId: session.user.id } } } },
        ],
      },
      include: {
        contribution: {
          include: {
            membershipSlot: { include: { membership: { include: { tontineSession: true } } } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.payout.findMany({
      where: {
        membershipSlot: { membership: { userId: session.user.id } },
        status: { in: ["RELEASED", "CONFIRMED"] },
      },
      include: {
        membershipSlot: {
          include: {
            membership: { include: { tontineSession: true } },
          },
        },
      },
      orderBy: { releasedAt: "desc" },
    }),
    prisma.walletTransaction.findMany({
      where: {
        userId: session.user.id,
        status: { in: ["COMPLETED", "SUCCESSFUL", "PAID"] },
      },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
  ]);

  function isArchived(date: Date): boolean {
    return archives.some((a) => date >= a.periodStart && date <= a.periodEnd);
  }

  const rows: Row[] = [];

  // 1. Group & consolidate own contributions (if multiple slots paid together)
  type RawContribution = {
    id: string;
    beneficiaryName: string;
    dueDate: Date;
    paidAt: Date | null;
    amountPaid: number;
    feePaid: number;
    finePaid: number;
    status: string;
    fapshiTxRef: string | null;
    bulkPaymentId: string | null;
    receiptPdfUrl: string | null;
    paidByUserName: string | null;
    payerPhone: string | null;
    sessionLabel: string;
    tontineSessionId: string;
  };

  const rawOwnContributions: RawContribution[] = [];
  for (const slot of slots) {
    const sessionLabel =
      slot.membership.tontineSession.title ||
      TONTINE_TYPE_LABELS[slot.membership.tontineSession.type] ||
      slot.membership.tontineSession.type;
    for (const c of slot.contributions) {
      if (isArchived(c.dueDate)) continue;
      rawOwnContributions.push({
        id: c.id,
        beneficiaryName: slot.beneficiaryName,
        dueDate: c.dueDate,
        paidAt: c.paidAt,
        amountPaid: Number(c.amountPaid),
        feePaid: Number(c.feePaid),
        finePaid: Number(c.finePaid),
        status: c.status,
        fapshiTxRef: c.fapshiTxRef,
        bulkPaymentId: c.bulkPaymentId,
        receiptPdfUrl: c.receiptPdfUrl,
        paidByUserName: c.paidByUser?.name ?? null,
        payerPhone: c.payerPhone,
        sessionLabel,
        tontineSessionId: slot.membership.tontineSessionId,
      });
    }

    // Fines
    for (const f of slot.fines) {
      if (isArchived(f.dueDate)) continue;
      rows.push({
        kind: "fine",
        id: f.id,
        date: f.createdAt ?? f.dueDate,
        sessionLabel,
        beneficiaryName: slot.beneficiaryName,
        namesCount: 1,
        reason: `${t("fineLabel")} — ${sessionLabel} (${slot.beneficiaryName})`,
        totalAmount: Number(f.amount),
        status: f.status,
        payerName: user?.name ?? null,
        payerPhone: f.payerPhone,
        txRef: f.fapshiTxRef,
        receiptPdfUrl: null,
      });
    }
  }

  // Group own contributions by payment batch
  const ownGroups = new Map<string, RawContribution[]>();
  for (const c of rawOwnContributions) {
    let key: string;
    const rootTx = c.fapshiTxRef ? c.fapshiTxRef.split("-")[0].trim() : null;
    if (c.bulkPaymentId) {
      key = `bulk_${c.bulkPaymentId}`;
    } else if (rootTx) {
      key = `tx_${rootTx}`;
    } else if (c.paidAt) {
      // Group if paid in the same 60-second window for the same session
      const timeBucket = Math.floor(c.paidAt.getTime() / 60000);
      key = `time_${c.tontineSessionId}_${timeBucket}_${c.dueDate.toISOString().slice(0, 10)}`;
    } else {
      key = `single_${c.id}`;
    }

    const list = ownGroups.get(key) ?? [];
    list.push(c);
    ownGroups.set(key, list);
  }

  for (const group of ownGroups.values()) {
    const first = group[0];
    const effectiveDate = first.paidAt ?? first.dueDate;
    const distinctNames = [...new Set(group.map((item) => item.beneficiaryName))];
    const beneficiaryName = distinctNames.join(", ");
    const pureAmount = group.reduce((sum, item) => sum + item.amountPaid, 0);
    const feeAmount = group.reduce((sum, item) => sum + item.feePaid, 0);
    const fineAmount = group.reduce((sum, item) => sum + item.finePaid, 0);
    const totalAmount = pureAmount + feeAmount + fineAmount; // Net amount strictly without operator fees

    const paidByLabel = first.paidByUserName
      ? ` (${t("paidByRelativeBadge", { name: first.paidByUserName })})`
      : "";
    const reason = `${t("cycleContributionReason")} — ${first.sessionLabel}${paidByLabel}`;

    const receiptPdfUrl = first.status === "PAID"
      ? (first.bulkPaymentId
          ? `/api/files/bulk-${first.bulkPaymentId}-owner.pdf`
          : first.receiptPdfUrl)
      : null;

    rows.push({
      kind: "contribution",
      id: first.id,
      date: effectiveDate,
      sessionLabel: first.sessionLabel,
      beneficiaryName,
      namesCount: group.length,
      reason,
      totalAmount,
      pureAmount,
      feeAmount,
      fineAmount: fineAmount > 0 ? fineAmount : undefined,
      status: first.status,
      payerName: first.paidByUserName ?? user?.name ?? null,
      payerPhone: first.payerPhone === "DIVA_WALLET" ? null : first.payerPhone,
      phoneLabel: first.payerPhone === "DIVA_WALLET" ? null : t("payerPhoneLabel"),
      paymentChannel:
        first.payerPhone === "DIVA_WALLET"
          ? lang === "en"
            ? "Wallet"
            : "Portefeuille"
          : null,
      txRef: first.fapshiTxRef,
      receiptPdfUrl,
    });
  }

  // 2. Group & consolidate contributions made for relatives
  type RawRelativeContribution = {
    id: string;
    beneficiaryName: string;
    targetMemberName: string;
    targetUserId: string;
    dueDate: Date;
    paidAt: Date | null;
    amountPaid: number;
    feePaid: number;
    finePaid: number;
    status: string;
    fapshiTxRef: string | null;
    bulkPaymentId: string | null;
    receiptPdfUrl: string | null;
    payerPhone: string | null;
    sessionLabel: string;
    tontineSessionId: string;
  };

  const rawRelativeList: RawRelativeContribution[] = [];
  for (const c of contributionsForOthers) {
    if (slots.some((s) => s.id === c.membershipSlotId)) continue;
    if (isArchived(c.dueDate)) continue;

    const sessionLabel =
      c.membershipSlot.membership.tontineSession.title ||
      TONTINE_TYPE_LABELS[c.membershipSlot.membership.tontineSession.type] ||
      c.membershipSlot.membership.tontineSession.type;

    rawRelativeList.push({
      id: c.id,
      beneficiaryName: c.membershipSlot.beneficiaryName,
      targetMemberName: c.membershipSlot.membership.user.name,
      targetUserId: c.membershipSlot.membership.user.id,
      dueDate: c.dueDate,
      paidAt: c.paidAt,
      amountPaid: Number(c.amountPaid),
      feePaid: Number(c.feePaid),
      finePaid: Number(c.finePaid),
      status: c.status,
      fapshiTxRef: c.fapshiTxRef,
      bulkPaymentId: c.bulkPaymentId,
      receiptPdfUrl: c.receiptPdfUrl,
      payerPhone: c.payerPhone,
      sessionLabel,
      tontineSessionId: c.membershipSlot.membership.tontineSessionId,
    });
  }

  const relativeGroups = new Map<string, RawRelativeContribution[]>();
  for (const c of rawRelativeList) {
    let key: string;
    const rootTx = c.fapshiTxRef ? c.fapshiTxRef.split("-")[0].trim() : null;
    if (c.bulkPaymentId) {
      key = `bulk_${c.bulkPaymentId}`;
    } else if (rootTx) {
      key = `tx_${rootTx}`;
    } else if (c.paidAt) {
      const timeBucket = Math.floor(c.paidAt.getTime() / 60000);
      key = `time_${c.targetUserId}_${c.tontineSessionId}_${timeBucket}_${c.dueDate.toISOString().slice(0, 10)}`;
    } else {
      key = `single_${c.id}`;
    }

    const list = relativeGroups.get(key) ?? [];
    list.push(c);
    relativeGroups.set(key, list);
  }

  for (const group of relativeGroups.values()) {
    const first = group[0];
    const effectiveDate = first.paidAt ?? first.dueDate;
    const distinctNames = [...new Set(group.map((item) => item.beneficiaryName))];
    const slotNamesJoined = distinctNames.join(", ");
    const beneficiaryName = `${slotNamesJoined} (${first.targetMemberName})`;
    const pureAmount = group.reduce((sum, item) => sum + item.amountPaid, 0);
    const feeAmount = group.reduce((sum, item) => sum + item.feePaid, 0);
    const fineAmount = group.reduce((sum, item) => sum + item.finePaid, 0);
    const totalAmount = pureAmount + feeAmount + fineAmount; // Net amount strictly without operator fees

    const reason = `${t("relativeContributionReason")} — ${first.sessionLabel} (${first.targetMemberName})`;

    const receiptPdfUrl = first.status === "PAID"
      ? (first.bulkPaymentId
          ? `/api/files/bulk-${first.bulkPaymentId}-payer.pdf`
          : first.receiptPdfUrl)
      : null;

    rows.push({
      kind: "relative_contribution",
      id: first.id,
      date: effectiveDate,
      sessionLabel: first.sessionLabel,
      beneficiaryName,
      namesCount: group.length,
      reason,
      totalAmount,
      pureAmount,
      feeAmount,
      fineAmount: fineAmount > 0 ? fineAmount : undefined,
      status: first.status,
      payerName: user?.name ?? t("youLabel"),
      payerPhone: first.payerPhone === "DIVA_WALLET" ? null : first.payerPhone,
      phoneLabel: first.payerPhone === "DIVA_WALLET" ? null : t("payerPhoneLabel"),
      paymentChannel:
        first.payerPhone === "DIVA_WALLET"
          ? lang === "en"
            ? "Wallet"
            : "Portefeuille"
          : null,
      txRef: first.fapshiTxRef,
      receiptPdfUrl,
    });
  }

  // 3. Duplicate refunds
  for (const attempt of duplicateAttempts) {
    const sessionTitle =
      attempt.contribution?.membershipSlot?.membership?.tontineSession?.title ??
      attempt.contribution?.membershipSlot?.membership?.tontineSession?.type ??
      "DIVA Cotisation";
    const slotName = attempt.contribution?.membershipSlot?.beneficiaryName ?? "Cotisation";

    rows.push({
      kind: "duplicate_refund",
      id: attempt.id,
      date: attempt.refundedAt ?? attempt.updatedAt,
      sessionLabel: sessionTitle,
      beneficiaryName: slotName,
      namesCount: 1,
      reason: t("duplicateRefundTitle"),
      totalAmount: Number(attempt.amount),
      status: attempt.status,
      payerPhone: attempt.payerPhone,
      txRef: attempt.refundTransId ?? attempt.transId,
      refundReason: attempt.refundReason,
    });
  }

  // 4. Payouts received ("bouffes")
  for (const p of payouts) {
    if (isArchived(p.releasedAt ?? p.dueDate)) continue;
    const sessionLabel =
      p.membershipSlot.membership.tontineSession.title ||
      TONTINE_TYPE_LABELS[p.membershipSlot.membership.tontineSession.type] ||
      p.membershipSlot.membership.tontineSession.type;
    const netAmount = Number(p.netPayout ?? Number(p.pot ?? 0) - Number(p.deducted ?? 0));
    const grossPot = Number(p.pot ?? 0);
    const deductedAmount = Number(p.deducted ?? 0);

    rows.push({
      kind: "payout",
      id: p.id,
      date: p.releasedAt ?? p.detailsSubmittedAt,
      sessionLabel,
      beneficiaryName: p.membershipSlot.beneficiaryName,
      namesCount: 1,
      position: p.membershipSlot.officialPosition,
      reason:
        lang === "fr"
          ? `Gain de tontine reçu (Bouffe) — ${sessionLabel} (Tour N° ${p.membershipSlot.officialPosition ?? "?"})`
          : `Payout received (Pot turn) — ${sessionLabel} (Turn #${p.membershipSlot.officialPosition ?? "?"})`,
      totalAmount: netAmount,
      pureAmount: grossPot,
      fineAmount: deductedAmount > 0 ? deductedAmount : undefined,
      status: p.status,
      payerName: "DIVA Asso (Cagnotte)",
      payerPhone: p.payoutPhone === "DIVA_WALLET" ? null : p.payoutPhone,
      phoneLabel: p.payoutPhone === "DIVA_WALLET" ? null : lang === "en" ? "Payout phone" : "Tél. de réception",
      paymentChannel:
        p.payoutPhone === "DIVA_WALLET"
          ? lang === "en"
            ? "Wallet"
            : "Portefeuille"
          : null,
      txRef: p.fapshiTransId,
      receiptPdfUrl: `/api/payouts/${p.id}/receipt`,
    });
  }

  // 5. Wallet Ledger Entrées / Sorties (recharges, transferts, retraits, indemnités, prêts)
  const existingPayoutIds = new Set(payouts.map((p) => p.id));
  for (const tx of walletTxs) {
    if (isArchived(tx.createdAt)) continue;
    // Contributions via wallet already appear as rich contribution rows above
    if (tx.type === "CONTRIBUTION") continue;
    const meta = (tx.metadata ?? {}) as Record<string, unknown>;
    if (tx.type === "PAYOUT" && typeof meta.payoutId === "string" && existingPayoutIds.has(meta.payoutId)) {
      continue;
    }

    const balBefore = tx.balanceBefore != null ? Number(tx.balanceBefore) : null;
    const balAfter = tx.balanceAfter != null ? Number(tx.balanceAfter) : null;
    const isAdminCredit =
      tx.type === "ADMIN_ADJUST" &&
      balBefore != null &&
      balAfter != null &&
      balAfter >= balBefore;
    const isCredit =
      tx.type === "DEPOSIT" ||
      tx.type === "PAYOUT" ||
      tx.type === "REFUND" ||
      tx.type === "LOAN_DISBURSEMENT" ||
      tx.type === "TRANSFER_IN" ||
      isAdminCredit;

    const labelByType =
      tx.type === "TRANSFER_IN"
        ? lang === "fr"
          ? "Transfert reçu (Portefeuille)"
          : "Wallet transfer received"
        : tx.type === "TRANSFER_OUT"
          ? lang === "fr"
            ? "Transfert envoyé (Portefeuille)"
            : "Wallet transfer sent"
          : tx.type === "DEPOSIT"
            ? lang === "fr"
              ? "Recharge Portefeuille"
              : "Wallet Top-up"
            : tx.type === "WITHDRAWAL"
              ? lang === "fr"
                ? "Retrait Portefeuille"
                : "Wallet Withdrawal"
              : tx.type === "PAYOUT"
                ? lang === "fr"
                  ? "Indemnité / Crédit Portefeuille"
                  : "Indemnity / Wallet Credit"
                : tx.type === "REFUND"
                  ? lang === "fr"
                    ? "Remboursement Portefeuille"
                    : "Wallet Refund"
                  : tx.type === "LOAN_DISBURSEMENT"
                    ? lang === "fr"
                      ? "Prêt d'urgence versé"
                      : "Emergency Loan Disbursed"
                    : tx.type === "LOAN_REPAYMENT"
                      ? lang === "fr"
                        ? "Remboursement prêt"
                        : "Loan Repayment"
                      : lang === "fr"
                        ? "Ajustement Portefeuille"
                        : "Wallet Adjustment";

    const targetPerson =
      tx.type === "TRANSFER_OUT" && typeof meta.recipientName === "string"
        ? `${meta.recipientName}${typeof meta.recipientCode === "string" ? ` (${meta.recipientCode})` : ""}`
        : tx.type === "TRANSFER_IN" && typeof meta.senderName === "string"
          ? `${meta.senderName}${typeof meta.senderCode === "string" ? ` (${meta.senderCode})` : ""}`
          : typeof meta.accountName === "string"
            ? meta.accountName
            : user?.name ?? "—";

    const resolvedTxPhone =
      tx.type === "TRANSFER_OUT"
        ? typeof meta.recipientPhone === "string"
          ? meta.recipientPhone
          : typeof meta.phone === "string"
            ? meta.phone
            : null
        : tx.type === "TRANSFER_IN"
          ? typeof meta.senderPhone === "string"
            ? meta.senderPhone
            : typeof meta.phone === "string"
              ? meta.phone
              : null
          : tx.type === "PAYOUT"
            ? null
            : typeof meta.phone === "string"
              ? meta.phone
              : null;

    const resolvedTxPhoneLabel =
      tx.type === "TRANSFER_OUT"
        ? lang === "en"
          ? "Recipient phone"
          : "Tél. destinataire"
        : tx.type === "TRANSFER_IN"
          ? lang === "en"
            ? "Sender phone"
            : "Tél. expéditeur"
          : lang === "en"
            ? "Payment phone"
            : "Tél. de paiement";

    const resolvedTxChannel =
      tx.type === "PAYOUT"
        ? lang === "en"
          ? "Wallet"
          : "Portefeuille"
        : null;

    rows.push({
      kind: isCredit ? "wallet_in" : "wallet_out",
      id: tx.id,
      date: tx.createdAt,
      sessionLabel: labelByType,
      beneficiaryName: targetPerson,
      namesCount: 1,
      reason: tx.description || labelByType,
      totalAmount: Number(tx.amount),
      status: "PAID",
      payerPhone: resolvedTxPhone,
      phoneLabel: resolvedTxPhone ? resolvedTxPhoneLabel : null,
      paymentChannel: resolvedTxChannel,
      txRef: tx.reference || tx.fapshiTxRef || tx.id,
      receiptPdfUrl: null,
      balanceAfter: balAfter,
    });
  }

  // Sort by date descending
  rows.sort((a, b) => b.date.getTime() - a.date.getTime());

  return (
    <main className="px-container-padding py-stack-gap-lg max-w-3xl lg:max-w-4xl mx-auto w-full pb-20">
      <div className="mb-stack-gap-md flex items-center justify-between">
        <div>
          <h1 className="font-title-md text-title-md text-primary">{t("transactionHistory")}</h1>
          <p className="font-body-md text-xs sm:text-sm text-on-surface-variant mt-0.5">
            {lang === "fr"
              ? "Historique détaillé et transparent de toutes vos cotisations, gains de tontine reçus et remboursements."
              : "Detailed and transparent history of all your contributions, payouts received, and refunds."}
          </p>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="bg-white rounded-xl p-8 text-center shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant flex flex-col items-center gap-2">
          <span className="material-symbols-outlined text-outline text-4xl">receipt_long</span>
          <p className="font-body-md text-body-md text-on-surface-variant">{t("noTransactionsYet")}</p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {rows.map((r) => {
            const isPaid = r.status === "PAID";
            const isPending = r.status === "PENDING";
            const isLate = r.status === "LATE";
            const isRefunded = r.status === "REFUNDED";
            const isRefundPending = r.status === "DUPLICATE_PAID" || r.status === "REFUND_INITIATED";
            const isFailed = r.status === "FAILED" || r.status === "REFUND_FAILED_MANUAL_REVIEW";
            const isPayout = r.kind === "payout" || r.kind === "wallet_in";
            const isWalletOut = r.kind === "wallet_out";

            return (
              <div
                key={`${r.kind}-${r.id}`}
                className={`bg-white rounded-xl p-4 sm:p-5 shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border transition-all ${
                  isPayout
                    ? "border-emerald-300 bg-gradient-to-br from-emerald-50/40 via-white to-white"
                    : isWalletOut
                      ? "border-red-200 bg-red-50/15"
                      : isRefunded || isRefundPending
                        ? "border-cyan-200 bg-cyan-50/20"
                        : isPaid
                          ? "border-surface-variant hover:border-primary/30"
                          : isPending
                            ? "border-amber-200 bg-amber-50/15"
                            : isLate
                              ? "border-orange-200 bg-orange-50/15"
                              : "border-red-200 bg-red-50/10"
                }`}
              >
                {/* Header: badge, status, total */}
                <div className="flex items-start justify-between gap-3 mb-2.5">
                  <div className="flex items-center gap-2 flex-wrap min-w-0">
                    {r.kind === "payout" ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold uppercase tracking-wider bg-emerald-700 text-white shadow-xs">
                        <span className="material-symbols-outlined text-[15px]">emoji_events</span>
                        {lang === "fr" ? "Gain de tontine (Bouffe)" : "Payout received"}
                      </span>
                    ) : r.kind === "wallet_in" ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold uppercase tracking-wider bg-emerald-100 text-emerald-900 border border-emerald-300">
                        <span className="material-symbols-outlined text-[15px]">south_west</span>
                        {r.sessionLabel}
                      </span>
                    ) : r.kind === "wallet_out" ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold uppercase tracking-wider bg-red-100 text-red-900 border border-red-200">
                        <span className="material-symbols-outlined text-[15px]">north_east</span>
                        {r.sessionLabel}
                      </span>
                    ) : r.kind === "duplicate_refund" ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold uppercase tracking-wider bg-cyan-100 text-cyan-900 border border-cyan-300">
                        <span className="material-symbols-outlined text-[15px]">currency_exchange</span>
                        {t("duplicateRefundTitle")}
                      </span>
                    ) : r.kind === "relative_contribution" ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold uppercase tracking-wider bg-indigo-100 text-indigo-900 border border-indigo-200">
                        <span className="material-symbols-outlined text-[15px]">family_restroom</span>
                        {t("relativeContributionReason")}
                      </span>
                    ) : r.kind === "fine" ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold uppercase tracking-wider bg-amber-100 text-amber-900 border border-amber-200">
                        <span className="material-symbols-outlined text-[15px]">warning</span>
                        {t("fineLabel")}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold uppercase tracking-wider bg-emerald-100 text-emerald-900 border border-emerald-200">
                        <span className="material-symbols-outlined text-[15px]">payments</span>
                        {t("cycleContributionReason")}
                      </span>
                    )}

                    {/* Status badge */}
                    {isPayout ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold bg-[#d1fae5] text-[#065f46]">
                        <span className="material-symbols-outlined text-[14px]">check_circle</span>
                        {r.status === "CONFIRMED"
                          ? lang === "fr"
                            ? "Reçu & Confirmé"
                            : "Confirmed"
                          : lang === "fr"
                            ? "Virement envoyé"
                            : "Sent"}
                      </span>
                    ) : isPaid ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold bg-[#d1fae5] text-[#065f46]">
                        <span className="material-symbols-outlined text-[14px]">check_circle</span>
                        {lang === "fr" ? "Validé" : t("checkedPaid")}
                      </span>
                    ) : isPending ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                        <span className="material-symbols-outlined text-[14px]">schedule</span>
                        {lang === "fr" ? "En attente" : "Pending"}
                      </span>
                    ) : isLate ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold bg-orange-100 text-orange-800 border border-orange-200">
                        <span className="material-symbols-outlined text-[14px]">warning</span>
                        {lang === "fr" ? "En retard" : "Late"}
                      </span>
                    ) : null}
                    {isRefunded && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold bg-cyan-100 text-cyan-800">
                        <span className="material-symbols-outlined text-[14px]">check_circle</span>
                        {t("duplicateRefundStatusRefunded")}
                      </span>
                    )}
                    {isRefundPending && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold bg-amber-100 text-amber-800">
                        <span className="material-symbols-outlined text-[14px]">hourglass_top</span>
                        {t("duplicateRefundStatusPending")}
                      </span>
                    )}
                    {isFailed && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold bg-red-100 text-red-800">
                        <span className="material-symbols-outlined text-[14px]">cancel</span>
                        {t("notifStatusFailed")}
                      </span>
                    )}
                  </div>

                  <div className="text-right flex-shrink-0">
                    <div
                      className={`font-numeric-data text-lg sm:text-xl font-extrabold ${
                        isPayout
                          ? "text-emerald-700 font-black"
                          : isWalletOut
                            ? "text-red-600 font-black"
                            : isRefunded
                              ? "text-cyan-700"
                              : "text-on-surface"
                      }`}
                    >
                      {isPayout || isRefunded
                        ? `+${formatXAF(r.totalAmount)}`
                        : isWalletOut
                          ? `-${formatXAF(r.totalAmount)}`
                          : formatXAF(r.totalAmount)}
                    </div>
                  </div>
                </div>

                {/* Reason title */}
                <h3 className="font-label-md text-sm sm:text-base font-bold text-on-surface mb-2">
                  {r.reason}
                </h3>

                {/* Details box - clean, compact, cites names and amount directly */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-on-surface-variant bg-surface-container-low/50 rounded-lg p-3 border border-surface-variant/60">
                  {/* Clean date (no clutter) */}
                  <div className="flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[16px] text-primary">calendar_today</span>
                    <span className="text-on-surface font-medium">
                      {r.date.toLocaleDateString(lang === "fr" ? "fr-FR" : "en-GB", {
                        timeZone: "Africa/Douala",
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                      })}
                    </span>
                  </div>

                  {/* Beneficiary name(s) cited cleanly */}
                  <div className="flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[16px] text-primary">
                      {r.namesCount > 1 ? "group" : "person"}
                    </span>
                    <span>
                      <strong className="text-on-surface">
                        {r.namesCount > 1 ? (lang === "fr" ? "Noms" : "Names") : (lang === "fr" ? "Nom" : "Name")} :
                      </strong>{" "}
                      {r.beneficiaryName}
                    </span>
                  </div>

                  {/* Payout extra info */}
                  {r.kind === "payout" && (
                    <div className="flex items-center gap-1.5 sm:col-span-2 text-emerald-950 font-semibold bg-emerald-50/80 p-2 rounded-lg border border-emerald-200">
                      <span className="material-symbols-outlined text-[16px] text-emerald-700">stars</span>
                      <span>
                        {r.position ? (lang === "fr" ? `Position : Tour N° ${r.position}` : `Position: Turn #${r.position}`) : ""}
                        {r.pureAmount !== undefined && r.pureAmount !== r.totalAmount && (
                          <span className="ml-2 font-normal text-emerald-800 text-xs">
                            (Cagnotte : {formatXAF(r.pureAmount)}{r.fineAmount ? ` · Déductions : -${formatXAF(r.fineAmount)}` : ""})
                          </span>
                        )}
                      </span>
                    </div>
                  )}

                  {/* Fine detail only when a late fine actually applies */}
                  {r.fineAmount !== undefined && r.fineAmount > 0 && (
                    <div className="flex items-center justify-between text-xs sm:col-span-2 bg-amber-50/70 p-2 rounded-lg border border-amber-200">
                      <span className="text-amber-900 font-medium">{t("fineDetailLabel")}</span>
                      <span className="font-semibold text-error">+{formatXAF(r.fineAmount)}</span>
                    </div>
                  )}

                  {/* Payment channel (Wallet) */}
                  {r.paymentChannel && (
                    <div className="flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-[16px] text-primary">account_balance_wallet</span>
                      <span>
                        <strong className="text-on-surface">{lang === "fr" ? "Mode :" : "Method:"}</strong>{" "}
                        {r.paymentChannel}
                      </span>
                    </div>
                  )}

                  {/* Payer / Counterparty phone */}
                  {r.payerPhone && (
                    <div className="flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-[16px] text-primary">smartphone</span>
                      <span>
                        <strong className="text-on-surface">{r.phoneLabel || t("payerPhoneLabel")} :</strong> {r.payerPhone}
                      </span>
                    </div>
                  )}

                  {/* Transaction ref */}
                  {r.txRef && (
                    <div className="flex items-center gap-1.5 font-mono text-[11px] truncate">
                      <span className="material-symbols-outlined text-[16px] text-primary">tag</span>
                      <span>
                        <strong className="text-on-surface">{t("transactionRefLabel")} :</strong> {r.txRef}
                      </span>
                    </div>
                  )}

                  {r.balanceAfter != null && (
                    <div className="flex items-center gap-1.5 text-xs">
                      <span className="material-symbols-outlined text-[16px] text-emerald-700">account_balance_wallet</span>
                      <span>
                        <strong className="text-on-surface">
                          {lang === "fr" ? "Nouveau solde :" : "New balance:"}
                        </strong>{" "}
                        {formatXAF(r.balanceAfter)}
                      </span>
                    </div>
                  )}
                </div>

                {/* Refund reason */}
                {r.refundReason && (
                  <p className="mt-2 text-xs text-cyan-900 bg-cyan-100/70 p-2 rounded-md border border-cyan-200 flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[16px]">info</span>
                    <span>{r.refundReason}</span>
                  </p>
                )}

                {/* Download image receipt & optional PDF/WhatsApp */}
                {r.receiptPdfUrl ? (
                  <div className="mt-3 pt-2.5 border-t border-surface-variant flex items-center justify-end gap-2 flex-wrap">
                    <WalletReceiptDownloadButton
                      receipt={{
                        id: r.id,
                        direction: isPayout || isRefunded ? "IN" : "OUT",
                        title: r.sessionLabel,
                        subtitle: r.reason,
                        formattedAmount: `${isPayout || isRefunded ? "+" : "-"} ${formatXAF(r.totalAmount)}`,
                        date: `${r.date.toLocaleDateString(lang === "fr" ? "fr-FR" : "en-GB", { timeZone: "Africa/Douala", day: "numeric", month: "short", year: "numeric" })} ${r.date.toLocaleTimeString("fr-FR", { timeZone: "Africa/Douala", hour: "2-digit", minute: "2-digit" })}`,
                        status: lang === "fr" ? "Validé" : "Confirmed",
                        beneficiaryName: r.beneficiaryName,
                        payerPhone: r.payerPhone,
                        phoneLabel: r.phoneLabel,
                        paymentChannel: r.paymentChannel,
                        txRef: r.txRef || r.id,
                        balanceAfter: r.balanceAfter ?? null,
                        lang,
                      }}
                    />
                    <a
                      href={r.receiptPdfUrl.startsWith("/") ? r.receiptPdfUrl : `/api/files/${r.receiptPdfUrl}`}
                      target="_blank"
                      rel="noreferrer"
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-white text-xs font-semibold shadow-xs transition-colors ${
                        r.kind === "payout"
                          ? "bg-emerald-700 hover:bg-emerald-800"
                          : "bg-primary hover:bg-primary/90"
                      }`}
                    >
                      <span className="material-symbols-outlined text-[16px]">picture_as_pdf</span>
                      {r.kind === "payout"
                        ? (lang === "fr" ? "Télécharger le reçu de gain (PDF)" : "Download Payout Receipt (PDF)")
                        : t("downloadReceiptPdf")}
                    </a>
                    <a
                      href={`https://api.whatsapp.com/send?text=${encodeURIComponent(
                        lang === "fr"
                          ? `Salut, voici le reçu de cotisation pour ${r.beneficiaryName} (${r.sessionLabel}) : ${r.receiptPdfUrl.startsWith("http") ? r.receiptPdfUrl : `/api/files/${r.receiptPdfUrl}`}`
                          : `Hello, here is the contribution receipt for ${r.beneficiaryName} (${r.sessionLabel}): ${r.receiptPdfUrl.startsWith("http") ? r.receiptPdfUrl : `/api/files/${r.receiptPdfUrl}`}`,
                      )}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#25D366] hover:bg-[#128C7E] text-white text-xs font-semibold shadow-xs transition-colors"
                    >
                      <span className="material-symbols-outlined text-[16px]">share</span>
                      <span>WhatsApp</span>
                    </a>
                  </div>
                ) : (
                  <div className="mt-3 pt-2.5 border-t border-surface-variant flex items-center justify-end gap-2">
                    <WalletReceiptDownloadButton
                      receipt={{
                        id: r.id,
                        direction: isPayout || isRefunded ? "IN" : "OUT",
                        title: r.sessionLabel,
                        subtitle: r.reason,
                        formattedAmount: `${isPayout || isRefunded ? "+" : "-"} ${formatXAF(r.totalAmount)}`,
                        date: `${r.date.toLocaleDateString(lang === "fr" ? "fr-FR" : "en-GB", { timeZone: "Africa/Douala", day: "numeric", month: "short", year: "numeric" })} ${r.date.toLocaleTimeString("fr-FR", { timeZone: "Africa/Douala", hour: "2-digit", minute: "2-digit" })}`,
                        status: lang === "fr" ? "Validé" : "Confirmed",
                        beneficiaryName: r.beneficiaryName,
                        payerPhone: r.payerPhone,
                        phoneLabel: r.phoneLabel,
                        paymentChannel: r.paymentChannel,
                        txRef: r.txRef || r.id,
                        balanceAfter: r.balanceAfter ?? null,
                        lang,
                      }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {archives.length > 0 && (
        <section className="mt-section-margin">
          <h2 className="font-title-sm text-title-sm text-primary mb-stack-gap-md">{t("archivedHistoryTitle")}</h2>
          <div className="bg-white rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant overflow-hidden">
            {archives.map((a, i) => (
              <div
                key={a.id}
                className={`flex items-center justify-between gap-2 px-4 py-3 ${i < archives.length - 1 ? "border-b border-surface-variant" : ""}`}
              >
                <span className="font-label-md text-label-md text-on-surface">
                  {a.periodStart.getUTCFullYear()}
                </span>
                <a
                  href={`/api/files/${a.pdfUrl}`}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-1.5 font-label-sm text-label-sm text-primary underline"
                >
                  <span className="material-symbols-outlined text-[18px]">download</span>
                  {t("downloadReceiptPdf")}
                </a>
              </div>
            ))}
          </div>
        </section>
      )}
    </main>
  );
}
