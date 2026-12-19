import { prisma } from "@/lib/prisma";
import { computePayoutPreview } from "@/lib/payout-preview";
import { creditWalletTx } from "@/lib/wallet-ledger";
import { deductActiveLoansFromPayoutTx } from "@/lib/loans";
import { scheduleInAppNotifications } from "@/lib/notifications/dispatch";
import { formatXAF } from "@/lib/format-currency";
import { sendEmailSafe } from "@/lib/email/resend";
import { renderBrandedEmailHtml } from "@/lib/email/template";
import { enforceCycleCompletionForSession } from "@/lib/cycle-fines-lifecycle";
import { getWalletFlexibleUsageNote } from "@/lib/wallet-credit-notice";
import { getBeneficiaryFeeShareRatio } from "@/lib/private-tontine-finance";
import {
  getCutoffInstant,
  getCycleDateForRound,
  toDueDateKey,
} from "@/lib/tontine-engine";
import type { TontineType } from "@/generated/prisma/enums";

function buildRoundDueDateRange(dueDate: Date): { gte: Date; lte: Date } {
  const key = toDueDateKey(dueDate);
  const start = new Date(key.getTime() - 12 * 60 * 60 * 1000);
  const end = new Date(key.getTime() + 36 * 60 * 60 * 1000);
  return { gte: start, lte: end };
}

/**
 * Resolves the slot designated for `dueDate` in a session:
 * 1. Existing Payout row on `dueDate` (if partial 18:31 or submitted details already exist).
 * 2. Round index `r` whose calendar date equals `dueDate` (`officialPosition === r`).
 * 3. Fallback to first eligible open slot (`officialPosition` asc, zero payouts).
 */
export async function findDesignatedSlotForCycleDate(params: {
  tontineSessionId: string;
  type: TontineType;
  startDate: Date | null;
  dueDate: Date;
}) {
  const targetKey = toDueDateKey(params.dueDate).getTime();
  const range = buildRoundDueDateRange(params.dueDate);

  const existingPayout = await prisma.payout.findFirst({
    where: {
      tontineSessionId: params.tontineSessionId,
      dueDate: range,
    },
    include: {
      membershipSlot: {
        include: {
          membership: { include: { user: true, tontineSession: true } },
        },
      },
    },
  });

  if (existingPayout) {
    return existingPayout.membershipSlot;
  }

  const approvedSlots = await prisma.membershipSlot.findMany({
    where: {
      membership: { tontineSessionId: params.tontineSessionId, status: "APPROVED" },
      officialPosition: { not: null },
    },
    include: {
      membership: { include: { user: true, tontineSession: true } },
      payouts: { select: { id: true, status: true } },
    },
    orderBy: [{ officialPosition: "asc" }],
  });

  if (approvedSlots.length === 0) return null;

  if (params.startDate) {
    const maxPos = Math.max(
      approvedSlots.length,
      ...approvedSlots.map((s) => s.officialPosition ?? 0),
    );
    for (let r = 1; r <= maxPos; r++) {
      const rDate = getCycleDateForRound(params.type, params.startDate, r);
      if (toDueDateKey(rDate).getTime() === targetKey) {
        const matched = approvedSlots.find((s) => s.officialPosition === r);
        if (matched) return matched;
        break;
      }
    }
  }

  return approvedSlots.find((s) => s.payouts.length === 0) ?? null;
}

/**
 * Executes either:
 * - Full 100% payout (`CONFIRMED`) when all approved slots have paid for `dueDate`, OR
 * - Stage-1 18:31 partial payout (`RELEASED`) with `allowPartial: true`, crediting ONLY what
 *   members have actually contributed so far and displaying/notifying the remaining balance
 *   awaited from latecomers, OR
 * - Stage-2 final supplement (`RELEASED` -> `CONFIRMED`) when all latecomers later finalize!
 *
 * Strictly NEVER deducts unpaid fines from the payout.
 */
export async function executeWalletPayoutForSlot(params: {
  tontineSessionId: string;
  membershipSlotId: string;
  dueDate: Date;
  adminId?: string;
  allowPartial?: boolean;
}): Promise<{
  ok: boolean;
  payoutId?: string;
  netPayout?: number;
  remainingExpected?: number;
  alreadyPaid?: boolean;
  isPartial?: boolean;
  error?: string;
}> {
  const { tontineSessionId, membershipSlotId, dueDate, adminId, allowPartial = false } = params;
  const normalizedDue = toDueDateKey(dueDate);
  const dueRange = buildRoundDueDateRange(dueDate);

  const slot = await prisma.membershipSlot.findUnique({
    where: { id: membershipSlotId },
    include: {
      membership: {
        include: {
          user: true,
          tontineSession: true,
        },
      },
    },
  });

  if (!slot || slot.membership.tontineSessionId !== tontineSessionId) {
    return { ok: false, error: "Slot introuvable dans cette cotisation" };
  }

  const session = slot.membership.tontineSession;
  const user = slot.membership.user;
  const sessionLabel = session.title || session.type;

  const approvedSlots = await prisma.membershipSlot.findMany({
    where: { membership: { tontineSessionId, status: "APPROVED" } },
    select: { id: true },
  });
  const totalSlots = Math.max(1, approvedSlots.length);
  const approvedSlotIds = approvedSlots.map((s) => s.id);

  const paidContribs = approvedSlotIds.length
    ? await prisma.contribution.findMany({
        where: {
          membershipSlotId: { in: approvedSlotIds },
          dueDate: dueRange,
          status: "PAID",
        },
        select: { membershipSlotId: true, amountPaid: true, feePaid: true },
      })
    : [];

  // Deduplicate by membershipSlotId just in case
  const paidBySlot = new Map<string, { amountPaid: number; feePaid: number }>();
  for (const c of paidContribs) {
    if (!paidBySlot.has(c.membershipSlotId)) {
      paidBySlot.set(c.membershipSlotId, {
        amountPaid: Number(c.amountPaid || 0),
        feePaid: Number(c.feePaid || 0),
      });
    }
  }

  const paidCount = paidBySlot.size;
  const allPaid = paidCount >= totalSlots;

  const perSlotAmount = Number(session.amount);
  const perSlotFee = Number(session.fee ?? 0);
  const feeRatio = getBeneficiaryFeeShareRatio(session);
  const expectedBeneficiaryFeeTotal = Math.round(totalSlots * perSlotFee * feeRatio);
  const expectedTotalPot = Math.round(totalSlots * perSlotAmount) + expectedBeneficiaryFeeTotal;

  let collectedAmountSum = 0;
  let collectedFeeSum = 0;
  for (const item of paidBySlot.values()) {
    collectedAmountSum += item.amountPaid;
    collectedFeeSum += item.feePaid;
  }
  const collectedBeneficiaryFee = Math.round(collectedFeeSum * feeRatio);
  const collectedCreatorFee = session.isPrivate
    ? Math.max(0, Math.round(collectedFeeSum) - collectedBeneficiaryFee)
    : 0;
  const collectedPot = Math.round(collectedAmountSum) + collectedBeneficiaryFee;

  const existingPayout = await prisma.payout.findFirst({
    where: {
      tontineSessionId,
      dueDate: dueRange,
    },
  });

  // Already 100% finalized
  if (existingPayout && existingPayout.status === "CONFIRMED") {
    return {
      ok: true,
      alreadyPaid: true,
      payoutId: existingPayout.id,
      netPayout: Number(existingPayout.netPayout || 0),
      remainingExpected: 0,
      isPartial: false,
    };
  }

  // Case 1: Stage-2 Final Supplement (existing partial RELEASED payout + now 100% paid!)
  if (existingPayout && existingPayout.status === "RELEASED") {
    if (!allPaid) {
      return {
        ok: true,
        alreadyPaid: true,
        payoutId: existingPayout.id,
        netPayout: Number(existingPayout.netPayout || 0),
        remainingExpected: Math.max(0, expectedTotalPot - Number(existingPayout.pot || 0)),
        isPartial: true,
      };
    }

    let supplementNet = 0;
    let totalNetCredited = Number(existingPayout.netPayout || 0);
    let extraLoanDeducted = 0;
    let finalizedInTx = false;

    await prisma.$transaction(async (tx) => {
      // Lock & claim the RELEASED payout BEFORE mutating loans/wallets to avoid concurrent duplicate deductions
      const claimed = await tx.payout.updateMany({
        where: { id: existingPayout.id, status: "RELEASED" },
        data: { status: "CONFIRMED" },
      });
      if (claimed.count === 0) {
        return;
      }

      const fresh = await tx.payout.findUnique({ where: { id: existingPayout.id } });
      if (!fresh) {
        return;
      }

      const prevPot = Number(fresh.pot || 0);
      const supplementGross = Math.max(0, collectedPot - prevPot);

      const loanRes = await deductActiveLoansFromPayoutTx(tx, {
        userId: user.id,
        payoutId: fresh.id,
        availableNetPayout: supplementGross,
      });
      supplementNet = loanRes.remainingNetPayout;
      extraLoanDeducted = loanRes.totalLoanDeducted;
      totalNetCredited = Number(fresh.netPayout || 0) + supplementNet;

      await tx.payout.update({
        where: { id: fresh.id },
        data: {
          status: "CONFIRMED",
          pot: collectedPot,
          deducted: Number(fresh.deducted || 0) + extraLoanDeducted,
          netPayout: totalNetCredited,
          memberConfirmedAt: new Date(),
          confirmedByAdmin: true,
        },
      });

      finalizedInTx = true;
      if (supplementNet > 0) {
        await creditWalletTx(tx, {
          userId: user.id,
          amount: supplementNet,
          fee: 0,
          type: "PAYOUT",
          description: `Complément de bouffe finalisé (${sessionLabel} · ${slot.beneficiaryName})`,
          metadata: {
            payoutId: fresh.id,
            stage: "SUPPLEMENT",
            supplementNet,
            totalPot: collectedPot,
            deducted: Number(fresh.deducted || 0) + extraLoanDeducted,
          },
        });
      }

      // Crédit complémentaire éventuel de la part créateur sur cotisation privée
      if (session.isPrivate && session.creatorId && collectedCreatorFee > 0) {
        const priorCreatorTxs = await tx.walletTransaction.findMany({
          where: {
            userId: session.creatorId,
            type: "PAYOUT",
            ...(fresh.releasedAt
              ? { createdAt: { gte: new Date(fresh.releasedAt.getTime() - 60_000) } }
              : {}),
          },
          select: { amount: true, metadata: true },
        });
        const alreadyCreditedCreator = priorCreatorTxs
          .filter((w) => {
            const meta = w.metadata as Record<string, unknown> | null;
            return meta?.payoutId === fresh.id && meta?.role === "CREATOR_FEE";
          })
          .reduce((sum, w) => sum + Number(w.amount || 0), 0);
        const creatorSupplement = Math.max(0, collectedCreatorFee - alreadyCreditedCreator);
        if (creatorSupplement > 0) {
          await creditWalletTx(tx, {
            userId: session.creatorId,
            amount: creatorSupplement,
            fee: 0,
            type: "PAYOUT",
            description: `Complément part gestionnaire frais additionnels (${sessionLabel} · ${slot.beneficiaryName})`,
            metadata: {
              payoutId: fresh.id,
              role: "CREATOR_FEE",
              stage: "SUPPLEMENT",
              tontineSessionId,
            },
          });
        }
      }
    });

    if (!finalizedInTx) {
      return {
        ok: true,
        alreadyPaid: true,
        payoutId: existingPayout.id,
        netPayout: totalNetCredited,
        remainingExpected: 0,
        isPartial: false,
      };
    }

    const lang = user.preferredLang === "en" ? "en" : "fr";
    const walletHint = getWalletFlexibleUsageNote(lang);
    const supplementMsg =
      lang === "en"
        ? `All latecomers for "${sessionLabel}" (${slot.beneficiaryName}) have completed their contributions! 🎉 Your Wallet was credited with the final supplement of ${formatXAF(supplementNet)} (Total received for this turn: ${formatXAF(totalNetCredited)}).\n\n${walletHint}`
        : `Tous les retardataires de « ${sessionLabel} » (${slot.beneficiaryName}) ont finalisé leurs cotisations ! 🎉 Votre Portefeuille vient d'être rechargé du complément de ${formatXAF(supplementNet)} (Total reçu pour ce tour : ${formatXAF(totalNetCredited)}).\n\n${walletHint}`;

    await scheduleInAppNotifications({
      tontineSessionId,
      type: "PAYMENT_SUCCESS",
      recipients: [{ userId: user.id, message: supplementMsg, actionUrl: "/wallet" }],
    }).catch(console.error);

    if (user.email) {
      const emailTitle =
        lang === "en"
          ? `🎉 Final payout supplement credited: +${formatXAF(supplementNet)}!`
          : `🎉 Complément de cagnotte crédité : +${formatXAF(supplementNet)} !`;
      const html = renderBrandedEmailHtml({
        title: emailTitle,
        bodyText: supplementMsg,
        actionUrl: "/wallet",
        actionLabel: lang === "en" ? "View my Wallet" : "Voir mon Portefeuille",
        recipientName: user.name,
        lang,
      });
      await sendEmailSafe(user.email, emailTitle, html).catch(console.error);
    }

    await enforceCycleCompletionForSession(tontineSessionId).catch(() => {});

    return {
      ok: true,
      payoutId: existingPayout.id,
      netPayout: supplementNet,
      remainingExpected: 0,
      isPartial: false,
    };
  }

  // Case 2: No released payout yet -> Full payout (if allPaid) OR Partial 18:31 payout (if allowPartial)
  if (!allPaid && !allowPartial) {
    return { ok: false, error: "Toutes les cotisations ne sont pas encore réglées avant 18h31." };
  }

  // Strictly collected amounts when partial, or full pot preview when allPaid
  // (Never deduct unpaid fines!)
  let grossPotToCredit = collectedPot;
  let baseDeducted = 0;
  let toDeductContributions: Array<{ slotId: string; beneficiaryName: string; amount: number; fee: number }> = [];
  let stage1CreatorFee = collectedCreatorFee;

  if (allPaid) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const preview = await computePayoutPreview(session, slot as any, normalizedDue);
    grossPotToCredit = preview.netPayout;
    baseDeducted = preview.deducted;
    toDeductContributions = preview.toDeductContributions;
    stage1CreatorFee = preview.creatorAdditionalFeeShare ?? collectedCreatorFee;
  }

  let finalNetPayout = grossPotToCredit;
  let finalDeducted = baseDeducted;
  let alreadyPaidInTx = false;
  const targetStatus = allPaid ? "CONFIRMED" : "RELEASED";

  const payout = await prisma.$transaction(async (tx) => {
    const insideExisting = await tx.payout.findFirst({
      where: {
        tontineSessionId,
        dueDate: dueRange,
      },
    });

    if (insideExisting && (insideExisting.status === "CONFIRMED" || insideExisting.status === "RELEASED" || Boolean(insideExisting.releasedAt))) {
      alreadyPaidInTx = true;
      return insideExisting;
    }

    const p = insideExisting
      ? await tx.payout.update({
          where: { id: insideExisting.id },
          data: {
            membershipSlotId,
            dueDate: normalizedDue,
            payoutPhone: "DIVA_WALLET",
            payoutAccountName: user.name,
            status: targetStatus,
            pot: collectedPot,
            deducted: baseDeducted,
            netPayout: grossPotToCredit,
            releasedByAdminId: adminId ?? null,
            releasedAt: new Date(),
            memberConfirmedAt: allPaid ? new Date() : null,
            confirmedByAdmin: allPaid,
          },
        })
      : await tx.payout.create({
          data: {
            tontineSessionId,
            membershipSlotId,
            dueDate: normalizedDue,
            payoutPhone: "DIVA_WALLET",
            payoutAccountName: user.name,
            status: targetStatus,
            pot: collectedPot,
            deducted: baseDeducted,
            netPayout: grossPotToCredit,
            releasedByAdminId: adminId ?? null,
            releasedAt: new Date(),
            memberConfirmedAt: allPaid ? new Date() : null,
            confirmedByAdmin: allPaid,
          },
        });

    const loanRes = await deductActiveLoansFromPayoutTx(tx, {
      userId: user.id,
      payoutId: p.id,
      availableNetPayout: grossPotToCredit,
    });
    finalNetPayout = loanRes.remainingNetPayout;
    finalDeducted = baseDeducted + loanRes.totalLoanDeducted;

    if (loanRes.totalLoanDeducted > 0) {
      await tx.payout.update({
        where: { id: p.id },
        data: { deducted: finalDeducted, netPayout: finalNetPayout },
      });
    }

    if (finalNetPayout > 0) {
      await creditWalletTx(tx, {
        userId: user.id,
        amount: finalNetPayout,
        fee: 0,
        type: "PAYOUT",
        description: allPaid
          ? `Bouffe créditée sur compte principal (${sessionLabel} · ${slot.beneficiaryName})`
          : `Bouffe (1er versement 18h31 · ${paidCount}/${totalSlots} cotisations) (${sessionLabel} · ${slot.beneficiaryName})`,
        metadata: {
          payoutId: p.id,
          stage: allPaid ? "FULL" : "PARTIAL_18H31",
          pot: collectedPot,
          expectedTotalPot,
          remainingExpected: Math.max(0, expectedTotalPot - collectedPot),
          deducted: finalDeducted,
        },
      });
    }

    // Crédit part gestionnaire des frais additionnels sur cotisation privée
    if (session.isPrivate && session.creatorId && stage1CreatorFee > 0) {
      await creditWalletTx(tx, {
        userId: session.creatorId,
        amount: stage1CreatorFee,
        fee: 0,
        type: "PAYOUT",
        description: `Part gestionnaire frais additionnels (${sessionLabel} · ${slot.beneficiaryName})`,
        metadata: {
          payoutId: p.id,
          role: "CREATOR_FEE",
          stage: allPaid ? "FULL" : "PARTIAL_18H31",
          tontineSessionId,
          privateAdditionalFeePayoutPct: session.privateAdditionalFeePayoutPct ?? 100,
        },
      });
    }

    if (toDeductContributions.length > 0) {
      for (const item of toDeductContributions) {
        await tx.contribution.upsert({
          where: {
            membershipSlotId_dueDate: {
              membershipSlotId: item.slotId,
              dueDate: normalizedDue,
            },
          },
          create: {
            membershipSlotId: item.slotId,
            dueDate: normalizedDue,
            amountPaid: item.amount,
            feePaid: item.fee,
            finePaid: 0,
            status: "PAID",
            paidAt: new Date(),
            recordedByAdminId: adminId ?? null,
            paidByUserId: user.id,
          },
          update: {
            amountPaid: item.amount,
            feePaid: item.fee,
            status: "PAID",
            paidAt: new Date(),
            recordedByAdminId: adminId ?? null,
            failureReason: null,
          },
        });
      }
    }

    return p;
  });

  if (alreadyPaidInTx) {
    return {
      ok: true,
      alreadyPaid: true,
      payoutId: payout.id,
      netPayout: Number(payout.netPayout || 0),
      remainingExpected: Math.max(0, expectedTotalPot - Number(payout.pot || 0)),
      isPartial: payout.status === "RELEASED",
    };
  }

  const remainingExpected = allPaid ? 0 : Math.max(0, expectedTotalPot - collectedPot);
  const unpaidCount = Math.max(0, totalSlots - paidCount);
  const lang = user.preferredLang === "en" ? "en" : "fr";
  const walletHint = getWalletFlexibleUsageNote(lang);

  const notifMsg = allPaid
    ? lang === "en"
      ? `🎉 Your Wallet was automatically credited with ${formatXAF(finalNetPayout)} for ${slot.beneficiaryName} ("${sessionLabel}"). ${walletHint}`
      : `🎉 Votre Portefeuille a été rechargé automatiquement de ${formatXAF(finalNetPayout)} pour votre bouffe de ${slot.beneficiaryName} (« ${sessionLabel} »). ${walletHint}`
    : lang === "en"
      ? `🎉 Your Wallet was credited with ${formatXAF(finalNetPayout)} (${paidCount}/${totalSlots} slots contributed so far out of ${formatXAF(expectedTotalPot)} expected for "${sessionLabel}"). Remaining expected: ${formatXAF(remainingExpected)} (${unpaidCount} late slot(s)). As soon as all latecomers complete their payments, the remaining balance will be credited to you automatically.\n\n${walletHint}`
      : `🎉 Votre Portefeuille a été rechargé de ${formatXAF(finalNetPayout)} (en fonction des ${paidCount}/${totalSlots} noms ayant déjà cotisé pour ${slot.beneficiaryName} dans « ${sessionLabel} »). Il reste un montant de ${formatXAF(remainingExpected)} que ${unpaidCount} nom(s) n'ont pas encore cotisé sur un total prévu de ${formatXAF(expectedTotalPot)}. Dès qu'ils auront tous cotisé, vous serez automatiquement crédité(e) du reste !\n\n${walletHint}`;

  await scheduleInAppNotifications({
    tontineSessionId,
    type: "PAYMENT_SUCCESS",
    recipients: [{ userId: user.id, message: notifMsg, actionUrl: "/wallet" }],
  }).catch(console.error);

  if (user.email) {
    const emailTitle = allPaid
      ? lang === "en"
        ? `🎉 Your pot of ${formatXAF(finalNetPayout)} is available in your Wallet!`
        : `🎉 Votre cagnotte de ${formatXAF(finalNetPayout)} est disponible sur votre Portefeuille !`
      : lang === "en"
        ? `💰 Partial pot credited: ${formatXAF(finalNetPayout)} (${formatXAF(remainingExpected)} remaining)`
        : `💰 Bouffe créditée : ${formatXAF(finalNetPayout)} (reste ${formatXAF(remainingExpected)} attendu)`;
    const html = renderBrandedEmailHtml({
      title: emailTitle,
      bodyText: notifMsg,
      actionUrl: "/wallet",
      actionLabel: lang === "en" ? "View my Wallet" : "Voir mon Portefeuille",
      recipientName: user.name,
      lang,
    });
    await sendEmailSafe(user.email, emailTitle, html).catch(console.error);
  }

  if (allPaid) {
    await enforceCycleCompletionForSession(tontineSessionId).catch(() => {});
  }

  return {
    ok: true,
    payoutId: payout.id,
    netPayout: finalNetPayout,
    remainingExpected,
    isPartial: !allPaid,
  };
}

/**
 * Checks the payout status for `(tontineSessionId, dueDate)`:
 * 1. If a partial RELEASED payout already exists and 100% of approved slots have now paid,
 *    automatically releases the Stage-2 final supplement (`CONFIRMED`).
 * 2. If no released payout exists yet and 100% have paid, releases the full payout immediately (`CONFIRMED`).
 * 3. If no released payout exists yet and 18:31 Cameroon cutoff on `dueDate` has passed (`now >= getCutoffInstant(dueDate)`),
 *    automatically releases Stage-1 partial payout (`RELEASED`) of whatever has been collected so far.
 */
export async function maybeAutoCreditPayoutForCycle(
  tontineSessionId: string,
  dueDate: Date,
  now: Date = new Date(),
): Promise<{ triggered: boolean; payoutId?: string; netPayout?: number; isPartial?: boolean; remainingExpected?: number }> {
  if (!prisma.tontineSession?.findUnique) return { triggered: false };
  const session = await prisma.tontineSession.findUnique({
    where: { id: tontineSessionId },
    select: {
      id: true,
      type: true,
      status: true,
      startDate: true,
      isPrivate: true,
      privateApprovalStatus: true,
    },
  });

  if (!session || session.status === "DRAFT") return { triggered: false };
  if (session.isPrivate && session.privateApprovalStatus !== "APPROVED") return { triggered: false };

  const approvedSlots = await prisma.membershipSlot.findMany({
    where: { membership: { tontineSessionId, status: "APPROVED" } },
    select: { id: true, officialPosition: true, ballDrawn: true },
    orderBy: [{ officialPosition: "asc" }],
  });

  if (approvedSlots.length === 0) return { triggered: false };

  const dueRange = buildRoundDueDateRange(dueDate);
  const existingPayout = await prisma.payout.findFirst({
    where: { tontineSessionId, dueDate: dueRange },
    select: { id: true, status: true, membershipSlotId: true },
  });

  if (existingPayout?.status === "CONFIRMED") {
    return { triggered: false };
  }

  const paidContribs = await prisma.contribution.findMany({
    where: {
      membershipSlotId: { in: approvedSlots.map((s) => s.id) },
      dueDate: dueRange,
      status: "PAID",
    },
    select: { membershipSlotId: true },
  });
  const paidCount = new Set(paidContribs.map((c) => c.membershipSlotId)).size;
  const allPaid = paidCount >= approvedSlots.length;
  const cutoffPassed = now.getTime() >= getCutoffInstant(dueDate).getTime();

  // Stage 2: Partial payout already exists -> wait until 100% of latecomers have paid
  if (existingPayout?.status === "RELEASED") {
    if (!allPaid) return { triggered: false };
    const res = await executeWalletPayoutForSlot({
      tontineSessionId,
      membershipSlotId: existingPayout.membershipSlotId,
      dueDate,
    });
    return {
      triggered: res.ok && !res.alreadyPaid,
      payoutId: res.payoutId,
      netPayout: res.netPayout,
      remainingExpected: 0,
      isPartial: false,
    };
  }

  // Stage 1 (or immediate 100% full payout)
  if (!allPaid && !cutoffPassed) {
    return { triggered: false };
  }

  const designated = await findDesignatedSlotForCycleDate({
    tontineSessionId,
    type: session.type,
    startDate: session.startDate,
    dueDate,
  });

  if (
    !designated ||
    designated.officialPosition === null ||
    (!session.isPrivate && designated.ballDrawn === null)
  ) {
    return { triggered: false };
  }

  const res = await executeWalletPayoutForSlot({
    tontineSessionId,
    membershipSlotId: designated.id,
    dueDate,
    allowPartial: cutoffPassed,
  });

  return {
    triggered: res.ok && !res.alreadyPaid,
    payoutId: res.payoutId,
    netPayout: res.netPayout,
    isPartial: res.isPartial,
    remainingExpected: res.remainingExpected,
  };
}
