import { prisma } from "@/lib/prisma";
import { getPaymentStatus, type FapshiPaymentStatus, type PaymentStatusResult } from "@/lib/fapshi";
import { settleContribution, settleContributionsBatch } from "@/lib/settle-contribution";
import { settleFine } from "@/lib/settle-fine";
import { scheduleInAppNotifications } from "@/lib/notifications/dispatch";
import { triggerAutomatedRefund } from "@/lib/trigger-fapshi-refund";
import { formatXAF } from "@/lib/format-currency";
import { getNextDueDate } from "@/lib/tontine-engine";
import type { PaymentAttempt } from "@/generated/prisma/client";

import { TONTINE_TYPE_LABELS as TONTINE_LABELS } from "@/lib/tontine-labels";

export interface ProcessedTransaction {
  status: FapshiPaymentStatus;
  alreadyProcessed?: boolean;
  /** This transId succeeded on Fapshi's side after its slot was already paid by a different transaction — queued for automated refund. */
  duplicate?: boolean;
  failureReason?: string | null;
}

/**
 * Re-verifies a Fapshi transaction against Fapshi's own API (never trusts a
 * caller-supplied status) and, the first time it sees SUCCESSFUL/FAILED/
 * EXPIRED, settles or fails the matching Contribution or Fine — idempotent,
 * so it's safe to call from both the webhook (push, authoritative) and the
 * member-facing status-poll endpoint (pull, backup for when the webhook is
 * slow or never arrives) without ever double-crediting a payment.
 *
 * A SUCCESSFUL transaction whose target is already PAID by a *different*
 * transId (the double-payment race — e.g. a member and a relative paying
 * the same slot at once) is flagged DUPLICATE_PAID and queued for an
 * automated refund instead of being silently discarded or double-credited.
 */
export async function processFapshiTransaction(transId: string, origin: string): Promise<ProcessedTransaction> {
  const verified = await getPaymentStatus(transId);

  const isSuccess = verified.status === "SUCCESSFUL" || (verified.status as string) === "COMPLETED";
  if (isSuccess) {
    return await handleSuccessful(transId, verified, origin);
  }

  if (verified.status === "FAILED" || verified.status === "EXPIRED") {
    return await handleFailedOrExpired(transId, verified);
  }

  return { status: verified.status };
}

async function handleSuccessful(
  transId: string,
  verified: PaymentStatusResult,
  origin: string,
): Promise<ProcessedTransaction> {
  const attempt = await prisma.paymentAttempt.findUnique({ where: { transId } });

  if (attempt?.contributionId) {
    return await settleOrFlagContribution(attempt, verified, origin);
  }
  if (attempt?.fineId) {
    return await settleOrFlagFine(attempt);
  }
  if (attempt?.bulkPaymentId) {
    return await settleBulkPayment(attempt, verified, origin);
  }

  // No ledger row — a transaction initiated before the PaymentAttempt table
  // existed. Falls back to the old direct-match-by-fapshiTxRef behavior;
  // duplicate detection only applies to attempts recorded going forward.
  return await legacySettleByTxRef(transId, verified, origin);
}

async function settleOrFlagContribution(
  attempt: PaymentAttempt,
  verified: PaymentStatusResult,
  origin: string,
): Promise<ProcessedTransaction> {
  const transId = attempt.transId;
  const paidAt = verified.dateConfirmed ? new Date(verified.dateConfirmed) : new Date();

  // Row-locked check-and-claim: the first SUCCESSFUL transaction to reach
  // here for this contribution atomically claims PAID status (fast, no
  // external calls while the lock is held); a second concurrent webhook for
  // a different transId then sees PAID and is flagged as a duplicate
  // instead of double-crediting or silently discarding it.
  const outcome = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM contributions WHERE id = ${attempt.contributionId} FOR UPDATE`;
    const fresh = await tx.contribution.findUnique({ where: { id: attempt.contributionId! } });
    if (!fresh) return { kind: "missing" as const };
    if (fresh.status === "PAID") {
      return fresh.fapshiTxRef === transId ? ({ kind: "alreadyProcessed" as const }) : ({ kind: "duplicate" as const });
    }
    await tx.contribution.update({ where: { id: fresh.id }, data: { status: "PAID", paidAt, fapshiTxRef: transId } });
    return { kind: "winner" as const };
  });

  if (outcome.kind === "missing") return { status: "SUCCESSFUL" };

  if (outcome.kind === "alreadyProcessed") {
    await prisma.paymentAttempt.updateMany({
      where: { id: attempt.id, status: { notIn: ["REFUNDED", "REFUND_INITIATED"] } },
      data: { status: "SUCCESSFUL" },
    });
    return { status: "SUCCESSFUL", alreadyProcessed: true };
  }

  if (outcome.kind === "duplicate") {
    // Check if we can automatically roll forward this duplicate payment to the NEXT cycle
    const slot = await prisma.membershipSlot.findFirst({
      where: { contributions: { some: { id: attempt.contributionId! } } },
      include: {
        membership: { include: { user: true, tontineSession: true } },
        contributions: { where: { id: attempt.contributionId! } },
      },
    });

    if (slot && Array.isArray((slot as any).contributions) && (slot as any).contributions.length > 0 && (slot as any).membership?.tontineSession) {
      const currentContrib = (slot as any).contributions[0];
      const session = (slot as any).membership.tontineSession;
      try {
        const nextDueDate = getNextDueDate(session.type, new Date(currentContrib.dueDate.getTime() + 24 * 3600 * 1000));

        // Check if nextDueDate is already paid
        const nextPaid = await prisma.contribution.findUnique({
          where: {
            membershipSlotId_dueDate: {
              membershipSlotId: slot.id,
              dueDate: nextDueDate,
            },
          },
        });

        if (!nextPaid || nextPaid.status !== "PAID") {
          const rolledContribution = await prisma.contribution.upsert({
            where: {
              membershipSlotId_dueDate: {
                membershipSlotId: slot.id,
                dueDate: nextDueDate,
              },
            },
            create: {
              membershipSlotId: slot.id,
              dueDate: nextDueDate,
              amountPaid: currentContrib.amountPaid,
              feePaid: currentContrib.feePaid,
              finePaid: 0,
              status: "PAID",
              paidAt,
              fapshiTxRef: transId,
              payerPhone: currentContrib.payerPhone,
              paidByUserId: currentContrib.paidByUserId,
            },
            update: {
              amountPaid: currentContrib.amountPaid,
              feePaid: currentContrib.feePaid,
              finePaid: 0,
              status: "PAID",
              paidAt,
              fapshiTxRef: transId,
            },
            include: {
              membershipSlot: { include: { membership: { include: { user: true, tontineSession: true } } } },
              paidByUser: true,
            },
          });

          await prisma.paymentAttempt.update({
            where: { id: attempt.id },
            data: {
              status: "SUCCESSFUL",
              contributionId: rolledContribution.id,
            },
          });

          await settleContribution(rolledContribution, { paidAt, origin });

          const targetUser = slot.membership.user;
          const nextDateLabel = nextDueDate.toLocaleDateString("fr-FR", {
            day: "numeric",
            month: "long",
            year: "numeric",
            timeZone: "Africa/Douala",
          });

          await scheduleInAppNotifications({
            tontineSessionId: session.id,
            type: "PAYMENT_SUCCESS",
            recipients: [
              {
                userId: targetUser.id,
                message: `🌿 Votre paiement en double pour ${slot.beneficiaryName} a été automatiquement crédité et coché pour la séance suivante du ${nextDateLabel} (« ${session.title || session.type} ») !`,
                actionUrl: `/sessions/${session.id}`,
              },
            ],
          }).catch(() => {});

          return { status: "SUCCESSFUL" };
        }
      } catch (err) {
        console.error("[processFapshiTransaction] Error rolling duplicate contribution to next cycle:", err);
      }
    }

    await flagDuplicate(attempt, slot?.beneficiaryName ?? "—");
    return { status: "SUCCESSFUL", duplicate: true };
  }

  // winner — finish settlement (receipt/notifications) now that PAID is claimed.
  const contribution = await prisma.contribution.findUnique({
    where: { id: attempt.contributionId! },
    include: {
      membershipSlot: { include: { membership: { include: { user: true, tontineSession: true } } } },
      paidByUser: true,
    },
  });
  if (!contribution) return { status: "SUCCESSFUL" };

  await settleContribution(contribution, { paidAt, origin });
  await prisma.paymentAttempt.update({ where: { id: attempt.id }, data: { status: "SUCCESSFUL" } });
  return { status: "SUCCESSFUL" };
}

async function settleOrFlagFine(attempt: PaymentAttempt): Promise<ProcessedTransaction> {
  const transId = attempt.transId;

  const outcome = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM fines WHERE id = ${attempt.fineId} FOR UPDATE`;
    const fresh = await tx.fine.findUnique({ where: { id: attempt.fineId! } });
    if (!fresh) return { kind: "missing" as const };
    if (fresh.status === "PAID" || fresh.status === "DEDUCTED") {
      return fresh.fapshiTxRef === transId ? ({ kind: "alreadyProcessed" as const }) : ({ kind: "duplicate" as const });
    }
    await tx.fine.update({ where: { id: fresh.id }, data: { status: "PAID", fapshiTxRef: transId } });
    return { kind: "winner" as const };
  });

  if (outcome.kind === "missing") return { status: "SUCCESSFUL" };

  if (outcome.kind === "alreadyProcessed") {
    await prisma.paymentAttempt.updateMany({
      where: { id: attempt.id, status: { notIn: ["REFUNDED", "REFUND_INITIATED"] } },
      data: { status: "SUCCESSFUL" },
    });
    return { status: "SUCCESSFUL", alreadyProcessed: true };
  }

  if (outcome.kind === "duplicate") {
    const slot = await prisma.membershipSlot.findFirst({
      where: { fines: { some: { id: attempt.fineId! } } },
      select: { beneficiaryName: true },
    });
    await flagDuplicate(attempt, slot?.beneficiaryName ?? "—");
    return { status: "SUCCESSFUL", duplicate: true };
  }

  const fine = await prisma.fine.findUnique({
    where: { id: attempt.fineId! },
    include: { membershipSlot: { include: { membership: { include: { user: true, tontineSession: true } } } } },
  });
  if (!fine) return { status: "SUCCESSFUL" };

  await settleFine(fine);
  await prisma.paymentAttempt.update({ where: { id: attempt.id }, data: { status: "SUCCESSFUL" } });
  return { status: "SUCCESSFUL" };
}

/**
 * Settles a Global Payment: one Fapshi transId claims every Contribution
 * linked to this BulkPayment at once. No duplicate/refund branch is needed
 * here (unlike settleOrFlagContribution) — initiateBulkPayment locks every
 * membership_slot row before creating these PENDING contributions, and
 * initiateSlotPayment's own in-flight guard checks that same PENDING+
 * fapshiTxRef window, so a slot bundled into a bulk payment can't also be
 * independently claimed by a competing single-slot payment in the meantime.
 * A contribution found already PAID here is skipped, not flagged, on the
 * assumption it was settled out-of-band (e.g. an admin manual override).
 */
async function settleBulkPayment(
  attempt: PaymentAttempt,
  verified: PaymentStatusResult,
  origin: string,
): Promise<ProcessedTransaction> {
  const transId = attempt.transId;
  const paidAt = verified.dateConfirmed ? new Date(verified.dateConfirmed) : new Date();

  const outcome = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bulk_payments WHERE id = ${attempt.bulkPaymentId} FOR UPDATE`;
    const fresh = await tx.bulkPayment.findUnique({ where: { id: attempt.bulkPaymentId! } });
    if (!fresh) return { kind: "missing" as const };
    if (fresh.status === "SUCCESSFUL") return { kind: "alreadyProcessed" as const };

    const contributions = await tx.contribution.findMany({
      where: { bulkPaymentId: fresh.id },
      include: {
        membershipSlot: {
          include: {
            membership: { include: { tontineSession: true } },
          },
        },
      },
    });
    for (const c of contributions) {
      await tx.$queryRaw`SELECT id FROM contributions WHERE id = ${c.id} FOR UPDATE`;
    }
    const claimedIds: string[] = [];
    for (const c of contributions) {
      if (c.status === "PAID") {
        // Roll forward duplicate payment to the NEXT cycle!
        try {
          const sessionType = c.membershipSlot.membership.tontineSession.type;
          const nextDue = getNextDueDate(sessionType, new Date(c.dueDate.getTime() + 24 * 3600 * 1000));
          const rolled = await tx.contribution.upsert({
            where: {
              membershipSlotId_dueDate: {
                membershipSlotId: c.membershipSlotId,
                dueDate: nextDue,
              },
            },
            create: {
              membershipSlotId: c.membershipSlotId,
              dueDate: nextDue,
              amountPaid: c.amountPaid,
              feePaid: c.feePaid,
              finePaid: 0,
              status: "PAID",
              paidAt,
              fapshiTxRef: `${transId}-${c.id}-next`,
              payerPhone: c.payerPhone,
              paidByUserId: c.paidByUserId,
            },
            update: {
              amountPaid: c.amountPaid,
              feePaid: c.feePaid,
              finePaid: 0,
              status: "PAID",
              paidAt,
              fapshiTxRef: `${transId}-${c.id}-next`,
            },
          });
          claimedIds.push(rolled.id);
        } catch {
          // If cannot roll forward, keep existing
        }
        continue;
      }
      await tx.contribution.update({
        where: { id: c.id },
        data: { status: "PAID", paidAt, fapshiTxRef: `${transId}-${c.id}` },
      });
      claimedIds.push(c.id);
    }
    await tx.bulkPayment.update({ where: { id: fresh.id }, data: { status: "SUCCESSFUL" } });
    return { kind: "winner" as const, claimedIds };
  });

  if (outcome.kind === "missing") return { status: "SUCCESSFUL" };

  if (outcome.kind === "alreadyProcessed") {
    await prisma.paymentAttempt.updateMany({
      where: { id: attempt.id, status: { notIn: ["REFUNDED", "REFUND_INITIATED"] } },
      data: { status: "SUCCESSFUL" },
    });
    return { status: "SUCCESSFUL", alreadyProcessed: true };
  }

  const contributions = await prisma.contribution.findMany({
    where: { id: { in: outcome.claimedIds } },
    include: {
      membershipSlot: { include: { membership: { include: { user: true, tontineSession: true } } } },
      paidByUser: true,
    },
  });

  if (contributions.length === 1) {
    await settleContribution(contributions[0], { paidAt, origin });
  } else if (contributions.length > 1) {
    await settleContributionsBatch(contributions, {
      paidAt,
      origin,
      transRefOverride: transId,
      bulkPaymentId: attempt.bulkPaymentId!,
    });
  }

  await prisma.paymentAttempt.update({ where: { id: attempt.id }, data: { status: "SUCCESSFUL" } });
  return { status: "SUCCESSFUL" };
}

async function flagDuplicate(attempt: PaymentAttempt, slotLabel: string): Promise<void> {
  await prisma.paymentAttempt.update({
    where: { id: attempt.id },
    data: {
      status: "DUPLICATE_PAID",
      refundReason: `Remboursement automatique : Paiement en double détecté (problème réseau) pour ${slotLabel}`,
      nextRefundAttemptAt: new Date(),
    },
  });
  // Best-effort immediate attempt so the payer is refunded as fast as
  // possible; the retry cron is the durable backstop if this throws.
  try {
    await triggerAutomatedRefund(attempt.id);
  } catch (error) {
    console.error("[refund] immediate duplicate-payment refund attempt failed:", error);
  }
}

async function legacySettleByTxRef(
  transId: string,
  verified: PaymentStatusResult,
  origin: string,
): Promise<ProcessedTransaction> {
  const contribution = await prisma.contribution.findUnique({
    where: { fapshiTxRef: transId },
    include: {
      membershipSlot: { include: { membership: { include: { user: true, tontineSession: true } } } },
      paidByUser: true,
    },
  });
  if (contribution) {
    if (contribution.status === "PAID") {
      return { status: "SUCCESSFUL", alreadyProcessed: true };
    }
    const paidAt = verified.dateConfirmed ? new Date(verified.dateConfirmed) : new Date();
    await settleContribution(contribution, { paidAt, origin });
    return { status: "SUCCESSFUL" };
  }

  const fine = await prisma.fine.findUnique({
    where: { fapshiTxRef: transId },
    include: { membershipSlot: { include: { membership: { include: { user: true, tontineSession: true } } } } },
  });
  if (fine) {
    if (fine.status === "PAID") {
      return { status: "SUCCESSFUL", alreadyProcessed: true };
    }
    await settleFine(fine);
    return { status: "SUCCESSFUL" };
  }

  return { status: "SUCCESSFUL" };
}

async function handleFailedOrExpired(transId: string, verified: PaymentStatusResult): Promise<ProcessedTransaction> {
  const failureReason = verified.reason ?? null;

  await prisma.paymentAttempt.updateMany({
    where: { transId, status: "PENDING" },
    data: { status: verified.status === "FAILED" ? "FAILED" : "EXPIRED" },
  });

  // Bulk-paid contributions never get their own fapshiTxRef set until the
  // payment actually succeeds (see settleBulkPayment), so a failed/expired
  // Global Payment has to be looked up by BulkPayment.transId instead of the
  // fapshiTxRef-based lookups below.
  const bulkPayment = await prisma.bulkPayment.findUnique({ where: { transId } });
  if (bulkPayment && bulkPayment.status !== "SUCCESSFUL" && bulkPayment.status !== "FAILED") {
    await prisma.bulkPayment.update({ where: { id: bulkPayment.id }, data: { status: "FAILED", failureReason } });
    const failedContributions = await prisma.contribution.findMany({
      where: { bulkPaymentId: bulkPayment.id, status: { notIn: ["PAID", "FAILED"] } },
    });
    if (failedContributions.length > 0) {
      await prisma.contribution.updateMany({
        where: { id: { in: failedContributions.map((c) => c.id) } },
        data: { status: "FAILED", failureReason },
      });
      const netTotal = failedContributions.reduce(
        (sum, c) => sum + Number(c.amountPaid || 0) + Number(c.feePaid || 0) + Number(c.finePaid || 0),
        0,
      );
      // Montant net de cotisation uniquement (sans les 3,1% de Fapshi)
      const amount = netTotal > 0 ? netTotal : Math.round(Number(bulkPayment.amount) / 1.031);
      await scheduleInAppNotifications({
        type: "PAYMENT_FAILED",
        recipients: [
          {
            userId: bulkPayment.userId,
            message: `Your combined payment of ${formatXAF(amount)} for ${failedContributions.length} names did not go through. Please try again.`,
            messageKey: "bulkPaymentFailedNotifMessage",
            messageVars: { amount: formatXAF(amount), count: String(failedContributions.length) },
            actionUrl: "/sessions",
          },
        ],
      });
    }
  }

  const contribution = await prisma.contribution.findUnique({
    where: { fapshiTxRef: transId },
    include: { membershipSlot: { include: { membership: { include: { tontineSession: true } } } } },
  });
  if (contribution && contribution.status !== "PAID" && contribution.status !== "FAILED") {
    await prisma.contribution.update({
      where: { id: contribution.id },
      data: { status: "FAILED", failureReason },
    });
    const { membership } = contribution.membershipSlot;
    const sessionLabel = membership.tontineSession.title || TONTINE_LABELS[membership.tontineSession.type] || membership.tontineSession.type;
    const amount = Number(contribution.amountPaid) + Number(contribution.feePaid) + Number(contribution.finePaid);
    await scheduleInAppNotifications({
      tontineSessionId: membership.tontineSessionId,
      type: "PAYMENT_FAILED",
      recipients: [
        {
          userId: membership.userId,
          message: `Your ${formatXAF(amount)} payment for ${sessionLabel} did not go through. Please try again.`,
          messageKey: "paymentFailedNotifMessage",
          messageVars: { amount: formatXAF(amount), session: sessionLabel },
          actionUrl: `/sessions/${membership.tontineSessionId}`,
        },
        ...(contribution.paidByUserId && contribution.paidByUserId !== membership.userId
          ? [
              {
                userId: contribution.paidByUserId,
                message: `Votre tentative de cotisation de ${formatXAF(amount)} pour ${sessionLabel} n'a pas pu aboutir. Veuillez réessayer.`,
                messageKey: "paymentFailedNotifMessage" as const,
                messageVars: { amount: formatXAF(amount), session: sessionLabel },
                actionUrl: "/contribute-for-relative",
              },
            ]
          : []),
      ],
    });
  }

  const fine = await prisma.fine.findUnique({
    where: { fapshiTxRef: transId },
    include: { membershipSlot: { include: { membership: { include: { tontineSession: true } } } } },
  });
  if (fine && fine.status !== "PAID" && fine.status !== "DEDUCTED" && fine.status !== "FAILED") {
    await prisma.fine.update({
      where: { id: fine.id },
      data: { status: "FAILED", failureReason },
    });
    const { membership } = fine.membershipSlot;
    const sessionLabel = membership.tontineSession.title || TONTINE_LABELS[membership.tontineSession.type] || membership.tontineSession.type;
    await scheduleInAppNotifications({
      tontineSessionId: membership.tontineSessionId,
      type: "PAYMENT_FAILED",
      recipients: [
        {
          userId: membership.userId,
          message: `Your ${formatXAF(Number(fine.amount))} fine payment for ${sessionLabel} did not go through. Please try again.`,
          messageKey: "paymentFailedNotifMessage",
          messageVars: { amount: formatXAF(Number(fine.amount)), session: sessionLabel },
          actionUrl: "/fines",
        },
      ],
    });
  }

  return { status: verified.status, failureReason };
}
