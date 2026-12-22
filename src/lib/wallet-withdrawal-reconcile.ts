import { prisma } from "@/lib/prisma";
import { getPayoutStatus, isPayoutConfigured } from "@/lib/fapshi-payout";
import { creditWalletTx, type PrismaTx } from "@/lib/wallet-ledger";
import { scheduleInAppNotifications } from "@/lib/notifications/dispatch";
import { sendEmailSafe } from "@/lib/email/resend";
import { renderBrandedEmailHtml } from "@/lib/email/template";
import { formatXAF } from "@/lib/format-currency";
import { logAudit } from "@/lib/audit";

export interface WithdrawalReconcileResult {
  found: boolean;
  withdrawalId?: string;
  fapshiTransId?: string | null;
  status: "CREATED" | "PENDING" | "SUCCESSFUL" | "COMPLETED" | "FAILED" | "EXPIRED" | "REJECTED" | "UNKNOWN";
  refunded: boolean;
  confirmedNow: boolean;
  newBalance?: number;
  reason?: string | null;
}

function isRealFapshiPayoutId(fapshiTransId: string | null | undefined): fapshiTransId is string {
  if (!fapshiTransId) return false;
  return !fapshiTransId.startsWith("ADMIN-DIRECT-") && !fapshiTransId.startsWith("AUTO-LOCAL-");
}

function parseWithdrawalIdFromExternalId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith("wdr-adm-")) return trimmed.slice("wdr-adm-".length);
  if (trimmed.startsWith("wdr-")) return trimmed.slice("wdr-".length);
  return null;
}

async function findMatchingDebitWalletTx(
  tx: PrismaTx,
  withdrawal: { id: string; userId: string; amount: unknown; fapshiTransId: string | null; createdAt: Date },
) {
  if (withdrawal.fapshiTransId) {
    const byRef = await tx.walletTransaction.findFirst({
      where: {
        userId: withdrawal.userId,
        type: "WITHDRAWAL",
        fapshiTxRef: withdrawal.fapshiTransId,
      },
      orderBy: { createdAt: "desc" },
    });
    if (byRef) return byRef;
  }

  // Fallback for rows created before fapshiTxRef was saved on the WITHDRAWAL ledger entry
  const windowStart = new Date(withdrawal.createdAt.getTime() - 10_000);
  const windowEnd = new Date(withdrawal.createdAt.getTime() + 10_000);
  return tx.walletTransaction.findFirst({
    where: {
      userId: withdrawal.userId,
      type: "WITHDRAWAL",
      amount: withdrawal.amount as number,
      createdAt: { gte: windowStart, lte: windowEnd },
    },
    orderBy: { createdAt: "desc" },
  });
}

/**
 * Authoritatively checks Fapshi Disbursement status for a WalletWithdrawal and
 * either finalizes COMPLETED or atomically refunds the member if Fapshi FAILED/EXPIRED.
 */
export async function settleOrRefundFapshiWithdrawal(params: {
  transId?: string;
  externalId?: string;
  withdrawalId?: string;
}): Promise<WithdrawalReconcileResult> {
  if (!isPayoutConfigured()) {
    return { found: false, status: "UNKNOWN", refunded: false, confirmedNow: false };
  }

  const cleanTrans = params.transId?.trim();
  const parsedFromExt =
    parseWithdrawalIdFromExternalId(params.externalId) ||
    parseWithdrawalIdFromExternalId(cleanTrans);
  const cleanId = params.withdrawalId?.trim() || parsedFromExt;

  const orFilters: Array<Record<string, unknown>> = [];
  if (cleanId) orFilters.push({ id: cleanId });
  if (cleanTrans && !cleanTrans.startsWith("wdr-")) orFilters.push({ fapshiTransId: cleanTrans });

  if (orFilters.length === 0) {
    return { found: false, status: "UNKNOWN", refunded: false, confirmedNow: false };
  }

  const withdrawal = await prisma.walletWithdrawal.findFirst({
    where: { OR: orFilters },
    include: {
      user: { select: { id: true, name: true, email: true, preferredLang: true, walletBalance: true } },
    },
  });

  if (!withdrawal) {
    return { found: false, status: "UNKNOWN", refunded: false, confirmedNow: false };
  }

  if (!isRealFapshiPayoutId(withdrawal.fapshiTransId)) {
    return {
      found: true,
      withdrawalId: withdrawal.id,
      fapshiTransId: withdrawal.fapshiTransId,
      status: withdrawal.status as WithdrawalReconcileResult["status"],
      refunded: Boolean(withdrawal.reversedAt),
      confirmedNow: false,
      newBalance: Number(withdrawal.user.walletBalance || 0),
    };
  }

  if (withdrawal.reversedAt || withdrawal.status === "FAILED" || withdrawal.status === "REJECTED") {
    return {
      found: true,
      withdrawalId: withdrawal.id,
      fapshiTransId: withdrawal.fapshiTransId,
      status: withdrawal.status === "REJECTED" ? "REJECTED" : "FAILED",
      refunded: false,
      confirmedNow: false,
      newBalance: Number(withdrawal.user.walletBalance || 0),
      reason: withdrawal.rejectionReason,
    };
  }

  let fapshiRes: Awaited<ReturnType<typeof getPayoutStatus>>;
  try {
    fapshiRes = await getPayoutStatus(withdrawal.fapshiTransId);
  } catch (err) {
    console.warn(`[withdrawal-reconcile] getPayoutStatus failed for ${withdrawal.fapshiTransId}:`, err);
    return {
      found: true,
      withdrawalId: withdrawal.id,
      fapshiTransId: withdrawal.fapshiTransId,
      status: "PENDING",
      refunded: false,
      confirmedNow: false,
      newBalance: Number(withdrawal.user.walletBalance || 0),
    };
  }

  const fStatus = fapshiRes.status;
  const amount = Number(withdrawal.amount);
  const lang = withdrawal.user.preferredLang === "en" ? "en" : "fr";

  if (fStatus === "FAILED" || fStatus === "EXPIRED") {
    const failureReason =
      fapshiRes.reason?.trim() ||
      (lang === "fr"
        ? "Échec du transfert opérateur (Fapshi Disbursement)"
        : "Operator transfer failed (Fapshi Disbursement)");
    const refundRef = `REF-WDR-${withdrawal.id.slice(-12).toUpperCase()}`;

    const txOutcome = await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM wallet_withdrawals WHERE id = ${withdrawal.id} FOR UPDATE`;
        const fresh = await tx.walletWithdrawal.findUnique({ where: { id: withdrawal.id } });
        if (!fresh || fresh.reversedAt || fresh.status === "FAILED" || fresh.status === "REJECTED") {
          const u = await tx.user.findUnique({ where: { id: withdrawal.userId }, select: { walletBalance: true } });
          return { refunded: false, newBalance: Number(u?.walletBalance || 0) };
        }

        const existingRefund = await tx.walletTransaction.findUnique({ where: { reference: refundRef } });
        if (existingRefund) {
          await tx.walletWithdrawal.update({
            where: { id: withdrawal.id },
            data: {
              status: "FAILED",
              reversedAt: new Date(),
              rejectionReason: failureReason,
              reversalReason: failureReason,
            },
          });
          const u = await tx.user.findUnique({ where: { id: withdrawal.userId }, select: { walletBalance: true } });
          return { refunded: false, newBalance: Number(u?.walletBalance || 0) };
        }

        await tx.walletWithdrawal.update({
          where: { id: withdrawal.id },
          data: {
            status: "FAILED",
            reversedAt: new Date(),
            rejectionReason: failureReason,
            reversalReason: failureReason,
          },
        });

        const origDebit = await findMatchingDebitWalletTx(tx, withdrawal);
        if (origDebit && origDebit.status !== "FAILED") {
          await tx.walletTransaction.update({
            where: { id: origDebit.id },
            data: {
              status: "FAILED",
              fapshiTxRef: withdrawal.fapshiTransId,
            },
          });
        }

        const credit = await creditWalletTx(tx, {
          userId: withdrawal.userId,
          amount,
          type: "REFUND",
          reference: refundRef,
          fapshiTxRef: withdrawal.fapshiTransId,
          description:
            lang === "fr"
              ? `Remboursement automatique : échec du retrait vers ${withdrawal.provider} ${withdrawal.phone}`
              : `Automatic refund: failed withdrawal to ${withdrawal.provider} ${withdrawal.phone}`,
          metadata: {
            withdrawalId: withdrawal.id,
            fapshiTransId: withdrawal.fapshiTransId,
            reason: failureReason,
          },
        });

        return { refunded: true, newBalance: credit.balanceAfter };
      },
      { maxWait: 15000, timeout: 25000 },
    );

    if (txOutcome.refunded) {
      const notifMsg =
        lang === "fr"
          ? `Le transfert de votre retrait de ${formatXAF(amount)} vers ${withdrawal.provider} ${withdrawal.phone} a échoué chez l'opérateur (${failureReason}). Les ${formatXAF(amount)} ont été automatiquement recrédités sur votre Portefeuille. Nouveau solde : ${formatXAF(txOutcome.newBalance)}.`
          : `Your withdrawal of ${formatXAF(amount)} to ${withdrawal.provider} ${withdrawal.phone} failed on the operator network (${failureReason}). ${formatXAF(amount)} has been automatically refunded to your Wallet. New balance: ${formatXAF(txOutcome.newBalance)}.`;

      await scheduleInAppNotifications({
        type: "WITHDRAWAL_REJECTED",
        recipients: [{ userId: withdrawal.userId, message: notifMsg, actionUrl: "/wallet" }],
      }).catch(() => {});

      if (withdrawal.user.email) {
        const title =
          lang === "fr"
            ? `Échec du retrait — ${formatXAF(amount)} recrédités`
            : `Withdrawal Failed — ${formatXAF(amount)} Refunded`;
        const html = renderBrandedEmailHtml({
          title,
          bodyText: notifMsg,
          actionUrl: "/wallet",
          actionLabel: lang === "fr" ? "Voir mon portefeuille" : "View my wallet",
          recipientName: withdrawal.user.name,
          lang,
        });
        await sendEmailSafe(withdrawal.user.email, title, html).catch(() => {});
      }

      await logAudit({
        actorId: withdrawal.userId,
        action: "wallet_withdrawal_fapshi_failed_refunded",
        targetType: "WalletWithdrawal",
        targetId: withdrawal.id,
        metadata: {
          amount,
          phone: withdrawal.phone,
          provider: withdrawal.provider,
          fapshiTransId: withdrawal.fapshiTransId,
          failureReason,
          newBalance: txOutcome.newBalance,
        },
      });
    }

    return {
      found: true,
      withdrawalId: withdrawal.id,
      fapshiTransId: withdrawal.fapshiTransId,
      status: "FAILED",
      refunded: txOutcome.refunded,
      confirmedNow: false,
      newBalance: txOutcome.newBalance,
      reason: failureReason,
    };
  }

  if (fStatus === "SUCCESSFUL" || fStatus === "COMPLETED") {
    const confirmOutcome = await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM wallet_withdrawals WHERE id = ${withdrawal.id} FOR UPDATE`;
        const fresh = await tx.walletWithdrawal.findUnique({ where: { id: withdrawal.id } });
        if (!fresh) return { newlyConfirmed: false };

        const wasAlreadyCompleted = fresh.status === "COMPLETED";
        if (!wasAlreadyCompleted) {
          await tx.walletWithdrawal.update({
            where: { id: withdrawal.id },
            data: { status: "COMPLETED" },
          });
        }

        const origDebit = await findMatchingDebitWalletTx(tx, withdrawal);
        if (origDebit && origDebit.status !== "COMPLETED") {
          await tx.walletTransaction.update({
            where: { id: origDebit.id },
            data: {
              status: "COMPLETED",
              fapshiTxRef: withdrawal.fapshiTransId,
            },
          });
        }

        return { newlyConfirmed: !wasAlreadyCompleted };
      },
      { maxWait: 15000, timeout: 25000 },
    );

    if (confirmOutcome.newlyConfirmed) {
      const msg =
        lang === "fr"
          ? `Votre retrait de ${formatXAF(amount)} a été transféré avec succès vers votre compte ${withdrawal.provider} ${withdrawal.phone} (0 % de frais).`
          : `Your withdrawal of ${formatXAF(amount)} has been sent successfully to your ${withdrawal.provider} account ${withdrawal.phone} (0% fees).`;

      await scheduleInAppNotifications({
        type: withdrawal.requiresAdminApproval ? "WITHDRAWAL_APPROVED" : "ADMIN_BROADCAST",
        recipients: [{ userId: withdrawal.userId, message: msg, actionUrl: "/wallet" }],
      }).catch(() => {});

      if (withdrawal.user.email) {
        const title =
          lang === "fr"
            ? `Retrait effectué avec succès (${formatXAF(amount)})`
            : `Withdrawal completed (${formatXAF(amount)})`;
        const html = renderBrandedEmailHtml({
          title,
          bodyText: msg,
          actionUrl: "/wallet",
          actionLabel: lang === "fr" ? "Voir mon portefeuille" : "View my wallet",
          recipientName: withdrawal.user.name,
          lang,
        });
        await sendEmailSafe(withdrawal.user.email, title, html).catch(() => {});
      }

      await logAudit({
        actorId: withdrawal.userId,
        action: "wallet_withdrawal_fapshi_confirmed",
        targetType: "WalletWithdrawal",
        targetId: withdrawal.id,
        metadata: { amount, phone: withdrawal.phone, provider: withdrawal.provider, fapshiTransId: withdrawal.fapshiTransId },
      });
    }

    return {
      found: true,
      withdrawalId: withdrawal.id,
      fapshiTransId: withdrawal.fapshiTransId,
      status: "COMPLETED",
      refunded: false,
      confirmedNow: confirmOutcome.newlyConfirmed,
      newBalance: Number(withdrawal.user.walletBalance || 0),
    };
  }

  return {
    found: true,
    withdrawalId: withdrawal.id,
    fapshiTransId: withdrawal.fapshiTransId,
    status: fStatus,
    refunded: false,
    confirmedNow: false,
    newBalance: Number(withdrawal.user.walletBalance || 0),
  };
}

/**
 * Checks recent unresolved Fapshi payouts (AUTO_PROCESSED / APPROVED) and
 * reconciles them automatically (confirming COMPLETED or auto-refunding FAILED/EXPIRED).
 */
export async function reconcilePendingFapshiWithdrawals(options?: {
  userId?: string;
  maxAgeHours?: number;
}): Promise<{ checked: number; confirmed: number; refunded: number }> {
  if (!isPayoutConfigured()) {
    return { checked: 0, confirmed: 0, refunded: 0 };
  }

  const maxAgeHours = options?.maxAgeHours ?? 72;
  const since = new Date(Date.now() - maxAgeHours * 60 * 60 * 1000);

  const pending = await prisma.walletWithdrawal.findMany({
    where: {
      ...(options?.userId ? { userId: options.userId } : {}),
      status: { in: ["AUTO_PROCESSED", "APPROVED"] },
      reversedAt: null,
      fapshiTransId: { not: null },
      createdAt: { gte: since },
    },
    orderBy: { createdAt: "desc" },
    take: 15,
    select: { id: true, fapshiTransId: true },
  });

  let checked = 0;
  let confirmed = 0;
  let refunded = 0;

  for (const w of pending) {
    if (!isRealFapshiPayoutId(w.fapshiTransId)) continue;
    checked++;
    const res = await settleOrRefundFapshiWithdrawal({
      withdrawalId: w.id,
      transId: w.fapshiTransId,
    });
    if (res.confirmedNow) confirmed++;
    if (res.refunded) refunded++;
  }

  return { checked, confirmed, refunded };
}
