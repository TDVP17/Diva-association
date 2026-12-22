import { prisma } from "@/lib/prisma";
import { processFapshiTransaction } from "@/lib/process-fapshi-transaction";
import { settlePendingFapshiDeposit } from "@/lib/wallet-reconcile";
import { reconcilePendingFapshiWithdrawals } from "@/lib/wallet-withdrawal-reconcile";

export interface ReconcilePendingOptions {
  /** Scope pending checks to a single user (member pages / fines / wallet). */
  userId?: string;
  /** Scope pending checks to a single tontine session (/sessions/[id] or admin view). */
  tontineSessionId?: string;
  /** Maximum age of PENDING attempts to inspect (defaults to 72 hours). */
  maxAgeHours?: number;
  /** Override origin used when generating receipt links. */
  origin?: string;
}

/**
 * Queries Fapshi live for any recent `PENDING` PaymentAttempts (and Wallet
 * TOPUPs) that have not yet been settled (e.g. if the payer exited the USSD
 * waiting modal early or Fapshi's webhook failed).
 *
 * Fast no-op (<3ms, 0 external calls) when there are no pending rows.
 */
export async function reconcilePendingPayments(
  options: ReconcilePendingOptions = {},
): Promise<{ checked: number; settled: number }> {
  const maxAgeHours = options.maxAgeHours ?? 72;
  const since = new Date(Date.now() - maxAgeHours * 60 * 60 * 1000);
  const origin = (
    options.origin ||
    process.env.NEXTAUTH_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "https://divaasso.com"
  ).replace(/^https?:\/\/www\.divaasso\.com/i, "https://divaasso.com");

  const attemptWhere: Record<string, unknown> = {
    status: "PENDING",
    createdAt: { gte: since },
  };

  if (options.tontineSessionId) {
    attemptWhere.OR = [
      {
        contribution: {
          membershipSlot: {
            membership: { tontineSessionId: options.tontineSessionId },
          },
        },
      },
      {
        fine: {
          membershipSlot: {
            membership: { tontineSessionId: options.tontineSessionId },
          },
        },
      },
    ];
  } else if (options.userId) {
    attemptWhere.OR = [
      {
        contribution: {
          OR: [
            { paidByUserId: options.userId },
            { membershipSlot: { membership: { userId: options.userId } } },
          ],
        },
      },
      {
        fine: {
          membershipSlot: { membership: { userId: options.userId } },
        },
      },
      {
        bulkPayment: { userId: options.userId },
      },
    ];
  }

  const pendingAttempts = await prisma.paymentAttempt.findMany({
    where: attemptWhere,
    orderBy: { createdAt: "desc" },
    take: 15,
    select: { transId: true },
  });

  let checked = 0;
  let settled = 0;

  for (const row of pendingAttempts) {
    checked++;
    try {
      const res = await processFapshiTransaction(row.transId, origin);
      if (res.status === "SUCCESSFUL" || (res.status as string) === "COMPLETED") {
        settled++;
      }
    } catch (err) {
      console.warn(`[reconcile] error checking attempt ${row.transId}:`, err);
    }
  }

  if (!options.tontineSessionId) {
    const pendingTopups = await prisma.walletTransaction.findMany({
      where: {
        ...(options.userId ? { userId: options.userId } : {}),
        type: "DEPOSIT",
        status: "PENDING",
        fapshiTxRef: { not: null },
        createdAt: { gte: since },
      },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: { fapshiTxRef: true },
    });

    for (const tx of pendingTopups) {
      if (!tx.fapshiTxRef) continue;
      checked++;
      try {
        const res = await settlePendingFapshiDeposit(tx.fapshiTxRef);
        if (res.status === "SUCCESSFUL") settled++;
      } catch (err) {
        console.warn(`[reconcile] error checking wallet topup ${tx.fapshiTxRef}:`, err);
      }
    }

    const wRes = await reconcilePendingFapshiWithdrawals({
      userId: options.userId,
      maxAgeHours,
    }).catch(() => ({ checked: 0, confirmed: 0, refunded: 0 }));
    checked += wRes.checked;
    settled += wRes.confirmed + wRes.refunded;
  }

  return { checked, settled };
}
