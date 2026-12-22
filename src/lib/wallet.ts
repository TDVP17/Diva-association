import { prisma } from "@/lib/prisma";
import { formatXAF } from "@/lib/format-currency";

export interface WalletOperation {
  id: string;
  type:
    | "DEPOSIT"
    | "CONTRIBUTION"
    | "FINE"
    | "PAYOUT"
    | "WITHDRAWAL"
    | "REFUND"
    | "ADMIN_ADJUST"
    | "LOAN_DISBURSEMENT"
    | "LOAN_REPAYMENT"
    | "TRANSFER_IN"
    | "TRANSFER_OUT"
    | "RELATIVE_CONTRIBUTION";
  direction: "IN" | "OUT";
  title: string;
  subtitle: string;
  amount: number;
  formattedAmount: string;
  fee: number;
  date: string;
  timestamp: number;
  rawDate: Date;
  status: string;
  beneficiaryName?: string | null;
  payerPhone?: string | null;
  phoneLabel?: string | null;
  paymentChannel?: string | null;
  txRef?: string | null;
  receiptPdfUrl?: string | null;
  balanceBefore?: number | null;
  balanceAfter?: number | null;
}

/**
 * Calculates the recharge fee percentage for a member:
 * - If member has any APPROVED membership in a private cotisation: 5.1%
 * - If member has both public and private cotisations: 5.1%
 * - If member only has public cotisations (or none yet): 3.1%
 */
export async function getUserWalletFeeRate(userId: string): Promise<{
  feeRate: number;
  percentage: number;
  isPrivateMember: boolean;
  hasPublicAndPrivate: boolean;
}> {
  const approvedMemberships = await prisma.membership.findMany({
    where: {
      userId,
      status: "APPROVED",
    },
    select: {
      tontineSession: {
        select: {
          id: true,
          isPrivate: true,
        },
      },
    },
  });

  const hasPrivate = approvedMemberships.some((m) => m.tontineSession.isPrivate);
  const hasPublic = approvedMemberships.some((m) => !m.tontineSession.isPrivate);

  if (hasPrivate) {
    return {
      feeRate: 0.051,
      percentage: 5.1,
      isPrivateMember: true,
      hasPublicAndPrivate: hasPublic,
    };
  }

  return {
    feeRate: 0.031,
    percentage: 3.1,
    isPrivateMember: false,
    hasPublicAndPrivate: false,
  };
}

/**
 * Loads wallet details, balance, total cotisé, and transactions.
 * Transactions are limited to 30 days (1 month) for members; older records
 * are archived for the member but remain permanently stored for admins.
 */
export async function getUserWalletData(
  userId: string,
  options?: { includeAllForAdmin?: boolean; lang?: "fr" | "en" },
) {
  const lang = options?.lang === "en" ? "en" : "fr";
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      walletBalance: true,
    },
  });

  if (!user) throw new Error("User not found");

  const feeInfo = await getUserWalletFeeRate(userId);

  // Total cotisé (sum of all PAID contributions across all user's slots)
  const paidContributions = await prisma.contribution.findMany({
    where: {
      status: "PAID",
      membershipSlot: {
        membership: {
          userId,
        },
      },
    },
    select: {
      amountPaid: true,
    },
  });

  const totalContributed = paidContributions.reduce(
    (sum, c) => sum + Number(c.amountPaid || 0),
    0
  );

  // Date boundary: 1 month (30 days ago) for member view
  const oneMonthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  // 1. Direct wallet transactions (deposits, withdrawals, wallet-paid contributions, payouts, loans)
  // Strictly filter for confirmed/successful transactions for the wallet operations list.
  const walletTxWhere = options?.includeAllForAdmin
    ? { userId }
    : {
        userId,
        createdAt: { gte: oneMonthAgo },
        OR: [
          { status: { in: ["SUCCESSFUL", "COMPLETED", "PAID"] } },
          { type: "WITHDRAWAL" as const, status: { in: ["PENDING", "FAILED"] } },
        ],
      };

  // 1. Fetch wallet ledger, contributions, relative contributions, and payouts
  const [walletTx, pendingDeposits, ownContributions, relativeContributions, payouts] = await Promise.all([
    prisma.walletTransaction.findMany({
      where: walletTxWhere,
      orderBy: { createdAt: "desc" },
      take: options?.includeAllForAdmin ? 500 : 50,
    }),
    prisma.walletTransaction.findMany({
      where: {
        userId,
        status: "PENDING",
        type: "DEPOSIT",
        createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
      },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
    prisma.contribution.findMany({
      where: {
        membershipSlot: { membership: { userId } },
        status: "PAID",
        ...(options?.includeAllForAdmin ? {} : { paidAt: { gte: oneMonthAgo } }),
      },
      include: {
        membershipSlot: {
          include: {
            membership: { include: { tontineSession: true } },
          },
        },
        paidByUser: { select: { name: true, phone: true } },
        bulkPayment: { select: { payerPhone: true } },
      },
      orderBy: { paidAt: "desc" },
      take: options?.includeAllForAdmin ? 500 : 50,
    }),
    prisma.contribution.findMany({
      where: {
        paidByUserId: userId,
        status: "PAID",
        ...(options?.includeAllForAdmin ? {} : { paidAt: { gte: oneMonthAgo } }),
        membershipSlot: { membership: { userId: { not: userId } } },
      },
      include: {
        membershipSlot: {
          include: {
            membership: { include: { tontineSession: true, user: { select: { name: true, phone: true } } } },
          },
        },
        paidByUser: { select: { name: true, phone: true } },
        bulkPayment: { select: { payerPhone: true } },
      },
      orderBy: { paidAt: "desc" },
      take: options?.includeAllForAdmin ? 500 : 50,
    }),
    prisma.payout.findMany({
      where: {
        membershipSlot: { membership: { userId } },
        status: { in: ["RELEASED", "CONFIRMED"] },
        ...(options?.includeAllForAdmin ? {} : { releasedAt: { gte: oneMonthAgo } }),
      },
      include: {
        membershipSlot: {
          include: {
            membership: { include: { tontineSession: true } },
          },
        },
      },
      orderBy: { releasedAt: "desc" },
      take: options?.includeAllForAdmin ? 200 : 20,
    }),
  ]);

  const formatDateTime = (d: Date) => {
    const dateStr = d.toLocaleDateString(lang === "en" ? "en-GB" : "fr-FR", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "Africa/Douala",
    });
    const timeStr = d.toLocaleTimeString(lang === "en" ? "en-GB" : "fr-FR", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Africa/Douala",
    });
    return lang === "en" ? `${dateStr} at ${timeStr}` : `${dateStr} à ${timeStr}`;
  };

  const operations: WalletOperation[] = [];
  const handledFapshiRefs = new Set<string>();
  const handledPayoutIds = new Set<string>();

  // A. Wallet ledger transactions
  for (const tx of walletTx) {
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
    if (tx.fapshiTxRef) handledFapshiRefs.add(tx.fapshiTxRef);

    const meta = (tx.metadata as Record<string, unknown> | null) ?? {};
    if (typeof meta.payoutId === "string") {
      handledPayoutIds.add(meta.payoutId);
    }
    const metaPhone = typeof meta.phone === "string" ? meta.phone : null;
    const metaRecipientPhone = typeof meta.recipientPhone === "string" ? meta.recipientPhone : null;
    const metaSenderPhone = typeof meta.senderPhone === "string" ? meta.senderPhone : null;
    const resolvedPhone =
      tx.type === "TRANSFER_OUT"
        ? metaRecipientPhone || metaPhone
        : tx.type === "TRANSFER_IN"
          ? metaSenderPhone || metaPhone
          : tx.type === "CONTRIBUTION" || tx.type === "PAYOUT"
            ? null
            : metaPhone;

    const resolvedPhoneLabel =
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

    const resolvedChannel =
      tx.type === "CONTRIBUTION" || tx.type === "PAYOUT"
        ? lang === "en"
          ? "Wallet"
          : "Portefeuille"
        : null;

    const metaBeneficiary =
      tx.type === "TRANSFER_OUT" && typeof meta.recipientName === "string"
        ? `${meta.recipientName}${typeof meta.recipientCode === "string" ? ` (${meta.recipientCode})` : ""}`
        : tx.type === "TRANSFER_IN" && typeof meta.senderName === "string"
          ? `${meta.senderName}${typeof meta.senderCode === "string" ? ` (${meta.senderCode})` : ""}`
          : typeof meta.accountName === "string"
            ? meta.accountName
            : null;

    operations.push({
      id: `wtx-${tx.id}`,
      type: tx.type,
      direction: isCredit ? "IN" : "OUT",
      title:
        tx.type === "DEPOSIT"
          ? lang === "en"
            ? "Wallet top-up"
            : "Recharge portefeuille"
          : tx.type === "PAYOUT"
            ? lang === "en"
              ? "Pot / Indemnity received"
              : "Cagnotte / Indemnité reçue"
            : tx.type === "WITHDRAWAL"
              ? tx.status === "PENDING"
                ? lang === "en"
                  ? "Withdrawal pending"
                  : "Retrait en cours"
                : tx.status === "FAILED"
                  ? lang === "en"
                    ? "Withdrawal failed"
                    : "Retrait échoué"
                  : lang === "en"
                    ? "Withdrawal completed"
                    : "Retrait effectué"
              : tx.type === "TRANSFER_IN"
                ? lang === "en"
                  ? "Transfer received"
                  : "Transfert reçu"
                : tx.type === "TRANSFER_OUT"
                  ? lang === "en"
                    ? "Transfer sent"
                    : "Transfert envoyé"
                  : tx.type === "REFUND"
                    ? lang === "en"
                      ? "Refund received"
                      : "Remboursement reçu"
                    : tx.type === "LOAN_DISBURSEMENT"
                      ? lang === "en"
                        ? "Emergency loan received"
                        : "Prêt d'urgence reçu"
                      : tx.type === "LOAN_REPAYMENT"
                        ? lang === "en"
                          ? "Loan repayment"
                          : "Remboursement prêt"
                        : tx.type === "CONTRIBUTION"
                          ? lang === "en"
                            ? "Contribution paid via Wallet"
                            : "Cotisation payée depuis le Portefeuille"
                          : lang === "en"
                            ? "Wallet operation"
                            : "Opération portefeuille",
      subtitle: tx.description || (lang === "en" ? "Wallet Operation" : "Opération Portefeuille"),
      amount: Number(tx.amount),
      formattedAmount: `${isCredit ? "+" : "-"} ${formatXAF(Number(tx.amount))}`,
      fee: Number(tx.fee || 0),
      date: formatDateTime(tx.createdAt),
      timestamp: tx.createdAt.getTime(),
      rawDate: tx.createdAt,
      status:
        tx.status === "COMPLETED" || tx.status === "SUCCESSFUL" || tx.status === "PAID"
          ? lang === "en"
            ? "Confirmed"
            : "Validé"
          : tx.status === "PENDING"
            ? lang === "en"
              ? "Pending"
              : "En cours"
            : tx.status === "FAILED"
              ? lang === "en"
                ? "Failed · Refunded"
                : "Échoué · Remboursé"
              : tx.status,
      beneficiaryName: metaBeneficiary || user.name,
      payerPhone: resolvedPhone,
      phoneLabel: resolvedPhone ? resolvedPhoneLabel : null,
      paymentChannel: resolvedChannel,
      txRef: tx.reference || tx.fapshiTxRef || tx.id,
      receiptPdfUrl: null,
      balanceBefore: balBefore,
      balanceAfter: balAfter,
    });
  }

  // B. Relative contributions (cotisations pour un proche)
  for (const c of relativeContributions) {
    if (c.payerPhone === "DIVA_WALLET") continue;
    if (c.fapshiTxRef && handledFapshiRefs.has(c.fapshiTxRef)) continue;
    if (c.fapshiTxRef) handledFapshiRefs.add(c.fapshiTxRef);

    const sessionTitle =
      c.membershipSlot?.membership?.tontineSession?.title ||
      c.membershipSlot?.membership?.tontineSession?.type ||
      "Tontine";
    const beneficiaryUserName = c.membershipSlot?.membership?.user?.name;
    const beneficiary = beneficiaryUserName
      ? `${c.membershipSlot?.beneficiaryName || ""} (${beneficiaryUserName})`
      : c.membershipSlot?.beneficiaryName || (lang === "en" ? "Relative" : "Proche");
    const dateToUse = c.paidAt || c.createdAt;
    const phoneWhoPaid = c.payerPhone || c.bulkPayment?.payerPhone || c.paidByUser?.phone || null;

    operations.push({
      id: `rel-contrib-${c.id}`,
      type: "RELATIVE_CONTRIBUTION",
      direction: "OUT",
      title: lang === "en" ? "Contribution for a relative" : "Cotisation pour un proche",
      subtitle: `${lang === "en" ? "Contribution for a relative" : "Cotisation pour un proche"} — ${sessionTitle} (${beneficiary})`,
      amount: Number(c.amountPaid),
      formattedAmount: `- ${formatXAF(Number(c.amountPaid))}`,
      fee: Number(c.feePaid || 0),
      date: formatDateTime(dateToUse),
      timestamp: dateToUse.getTime(),
      rawDate: dateToUse,
      status: lang === "en" ? "Confirmed" : "Validé",
      beneficiaryName: beneficiary,
      payerPhone: phoneWhoPaid,
      phoneLabel: lang === "en" ? "Payment phone" : "Tél. de paiement",
      txRef: c.fapshiTxRef || c.id,
      receiptPdfUrl: c.bulkPaymentId
        ? `/api/files/receipts/${user.id}/bulk-${c.bulkPaymentId}-payer.pdf`
        : c.receiptPdfUrl?.startsWith("/")
          ? c.receiptPdfUrl
          : c.receiptPdfUrl
            ? `/api/files/${c.receiptPdfUrl}`
            : `/api/files/receipts/${c.membershipSlot.membership.userId}/${c.id}.pdf`,
    });
  }

  // C. Own direct contributions (not already represented in walletTx)
  for (const c of ownContributions) {
    if (c.payerPhone === "DIVA_WALLET") continue;
    if (c.fapshiTxRef && handledFapshiRefs.has(c.fapshiTxRef)) continue;
    if (c.fapshiTxRef) handledFapshiRefs.add(c.fapshiTxRef);

    const sessionTitle =
      c.membershipSlot.membership.tontineSession.title ||
      c.membershipSlot.membership.tontineSession.type;
    const beneficiary = c.membershipSlot.beneficiaryName;
    const dateToUse = c.paidAt || c.createdAt;
    const phoneWhoPaid = c.payerPhone || c.bulkPayment?.payerPhone || c.paidByUser?.phone || null;

    operations.push({
      id: `own-contrib-${c.id}`,
      type: "CONTRIBUTION",
      direction: "OUT",
      title: lang === "en" ? "Tontine contribution" : "Cotisation tontine",
      subtitle: `${lang === "en" ? "Contribution" : "Cotisation"} — ${sessionTitle} (${beneficiary})`,
      amount: Number(c.amountPaid),
      formattedAmount: `- ${formatXAF(Number(c.amountPaid))}`,
      fee: Number(c.feePaid || 0),
      date: formatDateTime(dateToUse),
      timestamp: dateToUse.getTime(),
      rawDate: dateToUse,
      status: lang === "en" ? "Confirmed" : "Validé",
      beneficiaryName: beneficiary,
      payerPhone: phoneWhoPaid,
      phoneLabel: lang === "en" ? "Payment phone" : "Tél. de paiement",
      txRef: c.fapshiTxRef || c.id,
      receiptPdfUrl: c.bulkPaymentId
        ? `/api/files/receipts/${user.id}/bulk-${c.bulkPaymentId}-owner.pdf`
        : c.receiptPdfUrl?.startsWith("/")
          ? c.receiptPdfUrl
          : c.receiptPdfUrl
            ? `/api/files/${c.receiptPdfUrl}`
            : `/api/files/receipts/${user.id}/${c.id}.pdf`,
    });
  }

  // D. Payouts received (gains de tontine)
  for (const p of payouts) {
    // Deduplicate: if payout was already credited in walletTx or payoutPhone is DIVA_WALLET, skip
    if (handledPayoutIds.has(p.id) || p.payoutPhone === "DIVA_WALLET") {
      continue;
    }

    const sessionTitle =
      p.membershipSlot.membership.tontineSession.title ||
      p.membershipSlot.membership.tontineSession.type;
    const beneficiary = p.membershipSlot.beneficiaryName;
    const dateToUse = p.releasedAt || p.detailsSubmittedAt || new Date();
    const payoutAmt = Number(p.netPayout || p.pot || 0);

    operations.push({
      id: `payout-${p.id}`,
      type: "PAYOUT",
      direction: "IN",
      title: lang === "en" ? "Payout received" : "Gain de tontine reçu",
      subtitle: `${lang === "en" ? "Tontine pot" : "Cagnotte tontine"} — ${sessionTitle} (${beneficiary})`,
      amount: payoutAmt,
      formattedAmount: `+ ${formatXAF(payoutAmt)}`,
      fee: 0,
      date: formatDateTime(dateToUse),
      timestamp: dateToUse.getTime(),
      rawDate: dateToUse,
      status: lang === "en" ? "Confirmed" : "Validé",
      beneficiaryName: beneficiary,
      payerPhone: p.payoutPhone || null,
      phoneLabel: lang === "en" ? "Payout phone" : "Tél. de réception",
      txRef: p.fapshiTransId || p.id,
      receiptPdfUrl: `/api/payouts/${p.id}/receipt`,
    });
  }

  // Sort unified operations by date descending
  operations.sort((a, b) => b.timestamp - a.timestamp);

  // Count how many older wallet transactions exist
  const olderOperationsCount = options?.includeAllForAdmin
    ? 0
    : await prisma.walletTransaction.count({
        where: {
          userId,
          status: { in: ["SUCCESSFUL", "COMPLETED", "PAID"] },
          createdAt: { lt: oneMonthAgo },
        },
      });

  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      walletBalance: Number(user.walletBalance || 0),
      formattedBalance: formatXAF(Number(user.walletBalance || 0)),
    },
    totalContributed,
    formattedTotalContributed: formatXAF(totalContributed),
    feeInfo,
    operations,
    pendingDeposits: pendingDeposits.map((tx) => ({
      id: tx.id,
      amount: Number(tx.amount),
      fee: Number(tx.fee || 0),
      transId: tx.fapshiTxRef || "",
      date: formatDateTime(tx.createdAt),
      description: tx.description,
    })),
    olderOperationsCount,
  };
}
