import { prisma } from "@/lib/prisma";
import { computePayoutPreview } from "@/lib/payout-preview";
import { creditWalletTx } from "@/lib/wallet-ledger";
import { deductActiveLoansFromPayoutTx } from "@/lib/loans";
import { scheduleInAppNotifications } from "@/lib/notifications/dispatch";
import { formatXAF } from "@/lib/format-currency";
import { sendEmailSafe } from "@/lib/email/resend";
import { renderBrandedEmailHtml } from "@/lib/email/template";

export async function executeWalletPayoutForSlot(params: {
  tontineSessionId: string;
  membershipSlotId: string;
  dueDate: Date;
  adminId?: string;
}): Promise<{
  ok: boolean;
  payoutId?: string;
  netPayout?: number;
  alreadyPaid?: boolean;
  error?: string;
}> {
  const { tontineSessionId, membershipSlotId, dueDate, adminId } = params;

  // 1. Verify slot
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

  // 2. Check if already confirmed
  const existingPayout = await prisma.payout.findFirst({
    where: {
      tontineSessionId,
      membershipSlotId,
      dueDate,
    },
  });

  if (
    existingPayout &&
    (existingPayout.status === "CONFIRMED" ||
      existingPayout.status === "RELEASED" ||
      Boolean(existingPayout.releasedAt))
  ) {
    return {
      ok: true,
      alreadyPaid: true,
      payoutId: existingPayout.id,
      netPayout: Number(existingPayout.netPayout),
    };
  }

  // 3. Compute pot preview
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const preview = await computePayoutPreview(session, slot as any, dueDate);
  let finalNetPayout = preview.netPayout;
  let finalDeducted = preview.deducted;

  // 4. Atomic transaction: create/update Payout, deduct loans, credit wallet
  let alreadyPaidInTx = false;
  const payout = await prisma.$transaction(async (tx) => {
    const insideExisting = await tx.payout.findFirst({
      where: {
        tontineSessionId,
        membershipSlotId,
        dueDate,
      },
    });

    if (
      insideExisting &&
      (insideExisting.status === "CONFIRMED" ||
        insideExisting.status === "RELEASED" ||
        Boolean(insideExisting.releasedAt))
    ) {
      alreadyPaidInTx = true;
      return insideExisting;
    }

    const p = insideExisting
      ? await tx.payout.update({
          where: { id: insideExisting.id },
          data: {
            payoutPhone: "DIVA_WALLET",
            payoutAccountName: user.name,
            status: "CONFIRMED",
            pot: preview.pot,
            deducted: preview.deducted,
            netPayout: preview.netPayout,
            releasedByAdminId: adminId ?? null,
            releasedAt: new Date(),
            memberConfirmedAt: new Date(),
            confirmedByAdmin: true,
          },
        })
      : await tx.payout.create({
          data: {
            tontineSessionId,
            membershipSlotId,
            dueDate,
            payoutPhone: "DIVA_WALLET",
            payoutAccountName: user.name,
            status: "CONFIRMED",
            pot: preview.pot,
            deducted: preview.deducted,
            netPayout: preview.netPayout,
            releasedByAdminId: adminId ?? null,
            releasedAt: new Date(),
            memberConfirmedAt: new Date(),
            confirmedByAdmin: true,
          },
        });

    const loanRes = await deductActiveLoansFromPayoutTx(tx, {
      userId: user.id,
      payoutId: p.id,
      availableNetPayout: preview.netPayout,
    });
    finalNetPayout = loanRes.remainingNetPayout;
    finalDeducted = preview.deducted + loanRes.totalLoanDeducted;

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
        description: `Bouffe créditée sur compte principal (${session.title || session.type} · ${slot.beneficiaryName})`,
        metadata: { payoutId: p.id, pot: preview.pot, deducted: finalDeducted },
      });
    }

    if (preview.toDeductFineIds.length > 0) {
      await tx.fine.updateMany({
        where: { id: { in: preview.toDeductFineIds } },
        data: { status: "DEDUCTED" },
      });
    }

    if (preview.toDeductContributions.length > 0) {
      for (const item of preview.toDeductContributions) {
        await tx.contribution.upsert({
          where: {
            membershipSlotId_dueDate: {
              membershipSlotId: item.slotId,
              dueDate,
            },
          },
          create: {
            membershipSlotId: item.slotId,
            dueDate,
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
      netPayout: Number(payout.netPayout),
    };
  }

  // 5. Send notifications
  const notifMsg = `Salut, ${user.name} 👋 ! 🎉 Votre Portefeuille a été rechargé automatiquement de ${formatXAF(finalNetPayout)} pour votre bouffe de ${slot.beneficiaryName} (« ${session.title || session.type} »). Vous pouvez retirer votre argent à tout moment, ou laisser une partie pour cotiser automatiquement sans payer de frais Orange ou MTN.`;

  await scheduleInAppNotifications({
    tontineSessionId,
    type: "PAYMENT_SUCCESS",
    recipients: [
      {
        userId: user.id,
        message: notifMsg,
        actionUrl: "/wallet",
      },
    ],
  }).catch(console.error);

  if (user.email) {
    const emailTitle = `🎉 Votre cagnotte de ${formatXAF(finalNetPayout)} est disponible sur votre Portefeuille !`;
    const html = renderBrandedEmailHtml({
      title: emailTitle,
      bodyText: notifMsg,
      actionUrl: "/wallet",
      actionLabel: "Voir mon Portefeuille",
      recipientName: user.name,
      lang: user.preferredLang === "en" ? "en" : "fr",
    });
    await sendEmailSafe(user.email, emailTitle, html).catch(console.error);
  }

  return { ok: true, payoutId: payout.id, netPayout: finalNetPayout };
}

/**
 * Checks whether 100% of approved slots in a session have paid for `dueDate`,
 * and automatically credits the designated open beneficiary's wallet if so.
 */
export async function maybeAutoCreditPayoutForCycle(
  tontineSessionId: string,
  dueDate: Date,
): Promise<{ triggered: boolean; payoutId?: string; netPayout?: number }> {
  const approvedSlots = await prisma.membershipSlot.findMany({
    where: {
      membership: { tontineSessionId, status: "APPROVED" },
    },
    select: {
      id: true,
      officialPosition: true,
      ballDrawn: true,
      payouts: {
        select: { id: true, status: true },
      },
    },
    orderBy: [{ officialPosition: "asc" }],
  });

  if (approvedSlots.length === 0) return { triggered: false };

  const paidCount = await prisma.contribution.count({
    where: {
      membershipSlotId: { in: approvedSlots.map((s) => s.id) },
      dueDate,
      status: "PAID",
    },
  });

  if (paidCount < approvedSlots.length) {
    return { triggered: false };
  }

  const designated = approvedSlots.find(
    (s) =>
      s.officialPosition !== null &&
      s.ballDrawn !== null &&
      !s.payouts.some((p) => p.status === "CONFIRMED" || p.status === "RELEASED"),
  );

  if (!designated) {
    return { triggered: false };
  }

  const res = await executeWalletPayoutForSlot({
    tontineSessionId,
    membershipSlotId: designated.id,
    dueDate,
  });

  return {
    triggered: res.ok && !res.alreadyPaid,
    payoutId: res.payoutId,
    netPayout: res.netPayout,
  };
}

