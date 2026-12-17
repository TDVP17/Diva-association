import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/require-admin";
import { computePayoutPreview } from "@/lib/payout-preview";
import { sendPayout, FapshiPayoutError } from "@/lib/fapshi-payout";
import { detectMobileMoneyProvider, fapshiMediumFor } from "@/lib/mobile-money-provider";
import { checkFinancialServiceAvailability } from "@/lib/financial-service-control";
import { sendEmailSafe } from "@/lib/email/resend";
import { renderBrandedEmailHtml } from "@/lib/email/template";
import { payoutReleasedMessage } from "@/lib/whatsapp/templates";
import { getNextDueDate, getMostRecentDueDate } from "@/lib/tontine-engine";
import { logAudit } from "@/lib/audit";
import { getDesignatedSlot } from "@/lib/round-robin-lock";
import { payoutTurnMessage } from "@/lib/whatsapp/templates";
import { scheduleInAppNotifications, scheduleNotifications } from "@/lib/notifications/dispatch";
import { TONTINE_TYPE_LABELS } from "@/lib/tontine-labels";
import { formatXAF } from "@/lib/format-currency";
import { creditWalletTx } from "@/lib/wallet-ledger";
import { deductActiveLoansFromPayoutTx } from "@/lib/loans";
import { enforceCycleCompletionForSession } from "@/lib/cycle-fines-lifecycle";
import { getWalletFlexibleUsageNote } from "@/lib/wallet-credit-notice";

const directPayoutSchema = z.object({
  tontineSessionId: z.string().min(1),
  membershipSlotId: z.string().min(1),
  payoutPhone: z.string().trim().optional(),
  payoutAccountName: z.string().trim().max(100).optional(),
  customAmount: z.coerce.number().positive().optional(),
  dueDate: z.string().optional(),
  overrideUnpaid: z.boolean().optional(),
  channel: z.enum(["FAPSHI", "DIRECT", "WALLET"]).default("WALLET"),
});

function normalizePhone(raw: string): string {
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("00237") && digits.length > 9) digits = digits.slice(5);
  if (digits.startsWith("237") && digits.length > 9) digits = digits.slice(3);
  return digits;
}

export async function POST(request: Request) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const parsed = directPayoutSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const { tontineSessionId, membershipSlotId, payoutPhone, payoutAccountName, customAmount, channel } = parsed.data;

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
    return NextResponse.json({ error: "Slot not found in this cotisation" }, { status: 404 });
  }

  const session = slot.membership.tontineSession;
  const user = slot.membership.user;

  // Check if payout claim exists for this slot
  const existingPayout = await prisma.payout.findFirst({
    where: {
      tontineSessionId,
      membershipSlotId,
    },
    orderBy: { detailsSubmittedAt: "desc" },
  });

  // Cycle due date: prefer explicit dueDate, or existing claim dueDate, or most recent concluded cycle
  const dueDate = parsed.data.dueDate
    ? new Date(parsed.data.dueDate)
    : (existingPayout?.dueDate ?? getMostRecentDueDate(session.type, new Date()));

  if (existingPayout && existingPayout.status !== "DETAILS_SUBMITTED" && existingPayout.dueDate.getTime() === dueDate.getTime()) {
    return NextResponse.json(
      { error: "A payout has already been released or confirmed for this slot in this cycle" },
      { status: 409 },
    );
  }

  // Règle Diva : c'est uniquement lorsque tout le monde a cotisé (y compris le bénéficiaire) que la cagnotte peut être versée
  const allApprovedSlots = await prisma.membershipSlot.findMany({
    where: {
      membership: { tontineSessionId, status: "APPROVED" },
    },
    select: { id: true, beneficiaryName: true },
  });

  const unpaidSlots = await prisma.membershipSlot.findMany({
    where: {
      id: { in: allApprovedSlots.map((s) => s.id) },
      contributions: {
        none: {
          dueDate,
          status: "PAID",
        },
      },
    },
    select: { beneficiaryName: true },
  });

  if (unpaidSlots.length > 0 && !parsed.data.overrideUnpaid) {
    const unpaidNames = unpaidSlots.map((s) => s.beneficiaryName).join(", ");
    return NextResponse.json(
      {
        error: `Impossible de verser la cagnotte : tous les membres doivent avoir cotisé avant le versement. Noms en attente (${unpaidSlots.length}) : ${unpaidNames}.`,
        unpaidCount: unpaidSlots.length,
        canOverride: true,
      },
      { status: 409 },
    );
  }

  const { pot, deducted, netPayout: computedNetPayout, toDeductFineIds, toDeductContributions } = await computePayoutPreview(
    session,
    slot,
    dueDate,
  );

  const netPayout = customAmount ?? computedNetPayout;
  const normalized = payoutPhone ? normalizePhone(payoutPhone) : "DIVA_WALLET";
  if (channel !== "WALLET" && !/^[6-9]\d{8}$/.test(normalized)) {
    return NextResponse.json(
      { error: "Numéro de téléphone invalide. Il doit comporter 9 chiffres camerounais (ex: 6XXXXXXXX)." },
      { status: 400 },
    );
  }
  const provider = channel === "WALLET" ? null : detectMobileMoneyProvider(normalized);
  if (channel === "FAPSHI" && !provider) {
    return NextResponse.json(
      { error: "Opérateur non reconnu pour ce numéro. Fapshi supporte uniquement les numéros Orange Money et MTN Mobile Money Cameroun." },
      { status: 400 },
    );
  }
  const medium = provider ? fapshiMediumFor(provider) : undefined;
  const cleanAccountName = (payoutAccountName || slot.beneficiaryName || user.name).trim().replace(/["\\]/g, "");
  if (channel === "FAPSHI" && (!cleanAccountName || cleanAccountName.length < 2)) {
    return NextResponse.json(
      { error: "Le nom du bénéficiaire sur le compte est requis pour le virement Fapshi." },
      { status: 400 },
    );
  }

  let fapshiResult: { transId: string };
  if (channel === "FAPSHI") {
    if (provider) {
      const serviceCheck = await checkFinancialServiceAvailability({
        provider,
        direction: "OUT",
      });
      if (!serviceCheck.allowed) {
        return NextResponse.json(
          {
            error:
              serviceCheck.message ||
              "Les décaissements via cet opérateur sont momentanément indisponibles. Vous pouvez utiliser le mode 'Portefeuille DIVA'.",
          },
          { status: 503 },
        );
      }
    }
    try {
      fapshiResult = await sendPayout({
        amount: Math.round(netPayout),
        phone: normalized,
        medium,
        name: cleanAccountName,
        externalId: `direct-${slot.id}-${dueDate.getTime()}`,
        message: `Cotisation DIVA - Gain de ${slot.beneficiaryName}`,
      });
    } catch (err) {
      console.error("[admin/payouts/direct] Fapshi payout error:", err);
      if (err instanceof FapshiPayoutError) {
        return NextResponse.json(
          {
            error: `${err.message}. Si votre solde Fapshi Payout est insuffisant, vous pouvez choisir 'Portefeuille DIVA' ou 'Virement Direct'.`,
          },
          { status: 502 },
        );
      }
      return NextResponse.json(
        { error: "Le virement Fapshi a échoué. Veuillez vérifier votre solde Fapshi Payout ou utiliser le mode 'Portefeuille DIVA'." },
        { status: 502 },
      );
    }
  } else if (channel === "WALLET") {
    fapshiResult = {
      transId: `WALLET-${slot.id.slice(-6).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`,
    };
  } else {
    // Virement direct / manuel via le numéro de l'admin
    fapshiResult = {
      transId: `MANUAL-${slot.id.slice(-6).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`,
    };
  }

  // Persist payout row + credit main wallet + deduct any active loan atomically
  let finalNetPayout = netPayout;
  let finalDeducted = deducted;
  const payoutRecord = await prisma.$transaction(async (tx) => {
    const rec = existingPayout
      ? await tx.payout.update({
        where: { id: existingPayout.id },
        data: {
          payoutPhone: channel === "WALLET" ? "DIVA_WALLET" : normalized,
          payoutAccountName: cleanAccountName,
          status: "CONFIRMED",
          pot,
          deducted,
          netPayout,
          fapshiTransId: fapshiResult.transId,
          releasedByAdminId: admin.user.id,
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
          payoutPhone: channel === "WALLET" ? "DIVA_WALLET" : normalized,
          payoutAccountName: cleanAccountName,
          status: "CONFIRMED",
          pot,
          deducted,
          netPayout,
          fapshiTransId: fapshiResult.transId,
          releasedByAdminId: admin.user.id,
          releasedAt: new Date(),
          memberConfirmedAt: new Date(),
          confirmedByAdmin: true,
        },
      });

    const loanRes = await deductActiveLoansFromPayoutTx(tx, {
      userId: user.id,
      payoutId: rec.id,
      availableNetPayout: netPayout,
    });
    finalNetPayout = loanRes.remainingNetPayout;
    finalDeducted = deducted + loanRes.totalLoanDeducted;

    if (loanRes.totalLoanDeducted > 0) {
      await tx.payout.update({
        where: { id: rec.id },
        data: { deducted: finalDeducted, netPayout: finalNetPayout },
      });
    }

    if (channel === "WALLET" && finalNetPayout > 0) {
      await creditWalletTx(tx, {
        userId: user.id,
        amount: finalNetPayout,
        fee: 0,
        type: "PAYOUT",
        description: `Bouffe créditée sur compte principal (${session.title || session.type} · ${slot.beneficiaryName})`,
        metadata: { payoutId: rec.id, pot, deducted: finalDeducted },
      });
    }

    return rec;
  });

  if (channel === "WALLET") {
    const walletLang = user.preferredLang === "en" ? "en" : "fr";
    const walletHint = getWalletFlexibleUsageNote(walletLang);
    await scheduleInAppNotifications({
      tontineSessionId,
      type: "PAYMENT_SUCCESS",
      recipients: [
        {
          userId: user.id,
          message:
            walletLang === "en"
              ? `Congratulations ${user.name}! Your DIVA Asso Wallet was credited with ${formatXAF(finalNetPayout)} for ${slot.beneficiaryName} (${session.title || session.type}). ${walletHint}`
              : `Félicitations ${user.name} ! Votre Portefeuille DIVA Asso a été rechargé de ${formatXAF(finalNetPayout)} pour votre bouffe de ${slot.beneficiaryName} (${session.title || session.type}). ${walletHint}`,
          actionUrl: "/wallet",
        },
      ],
    }).catch(() => { });
  }

  if (toDeductFineIds.length > 0) {
    await prisma.fine.updateMany({
      where: { id: { in: toDeductFineIds } },
      data: { status: "DEDUCTED" },
    });
  }

  if (toDeductContributions.length > 0) {
    await Promise.all(
      toDeductContributions.map((item) =>
        prisma.contribution.upsert({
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
            failureReason: null,
          },
          update: {
            amountPaid: item.amount,
            feePaid: item.fee,
            finePaid: 0,
            status: "PAID",
            paidAt: new Date(),
            failureReason: null,
          },
        }),
      ),
    );
  }

  // Send notifications
  const userLang = user.preferredLang === "en" ? "en" : "fr";
  const baseReleaseMsg = payoutReleasedMessage(
    userLang,
    user.name,
    slot.beneficiaryName,
    netPayout,
    deducted,
  );
  const releaseMsg =
    channel === "WALLET"
      ? `${baseReleaseMsg}\n\n${getWalletFlexibleUsageNote(userLang)}`
      : baseReleaseMsg;

  if (user.email) {
    const emailHtml = renderBrandedEmailHtml({
      title: userLang === "fr" ? "Virement de cagnotte effectué ! 💰" : "Payout Disbursed! 💰",
      bodyText: releaseMsg,
      actionUrl: `/sessions/${tontineSessionId}`,
      actionLabel: userLang === "fr" ? "Consulter ma cagnotte" : "View My Pot",
      lang: userLang,
    });
    await sendEmailSafe(
      user.email,
      userLang === "fr" ? "DIVA Asso — Virement de cagnotte effectué ! 💰" : "DIVA Asso — Payout Disbursed! 💰",
      emailHtml,
    );
  }

  await prisma.notification.create({
    data: {
      userId: user.id,
      tontineSessionId,
      channel: "IN_APP",
      type: "PAYOUT_TURN",
      message: `Votre virement de gain (${slot.beneficiaryName}) de ${Math.round(netPayout)} FCFA a été envoyé directement sur votre compte ${payoutAccountName} (${normalized}) !`,
      messageKey: "payoutReleasedInApp",
      messageVars: { name: slot.beneficiaryName, amount: String(Math.round(netPayout)) },
      status: "SENT",
      readAt: null,
      actionUrl: `/sessions/${tontineSessionId}`,
    },
  });

  // Notify next designated beneficiary only if their ball is drawn AND at least half have contributed
  const newDesignatedSlot = await getDesignatedSlot(tontineSessionId);
  if (newDesignatedSlot && newDesignatedSlot.ballDrawn !== null) {
    const nextDue = getNextDueDate(session.type, new Date());
    const approvedMemberships = await prisma.membership.findMany({
      where: { tontineSessionId, status: "APPROVED" },
      include: { slots: true },
    });
    const allSlots = approvedMemberships.flatMap((m) => m.slots);
    const paidContributionsCount = await prisma.contribution.count({
      where: {
        membershipSlotId: { in: allSlots.map((s) => s.id) },
        dueDate: nextDue,
        status: "PAID",
      },
    });

    if (allSlots.length > 0 && paidContributionsCount >= allSlots.length) {
      const newBeneficiaryMembership = await prisma.membership.findFirst({
        where: { slots: { some: { id: newDesignatedSlot.id } } },
        include: { user: true },
      });
      if (newBeneficiaryMembership) {
        const totalApprovedSlots = allSlots.length;
        const estimatedPot = Number(session.amount) * totalApprovedSlots;
        const beneficiaryUser = newBeneficiaryMembership.user;
        const sessionLabel = session.title || TONTINE_TYPE_LABELS[session.type] || session.type;
        const beneficiaryLang = beneficiaryUser.preferredLang === "en" ? "en" : "fr";
        const firstName = beneficiaryUser.name.trim().split(/\s+/)[0] ?? beneficiaryUser.name;
        const dateLabel = nextDue.toLocaleDateString(beneficiaryLang === "fr" ? "fr-FR" : "en-GB", {
          timeZone: "Africa/Douala",
          day: "numeric",
          month: "long",
          year: "numeric",
        });

        const newDesignatedPosition = newDesignatedSlot.officialPosition ?? 1;
        const fullPayoutTurnMessage = payoutTurnMessage(
          beneficiaryLang,
          firstName,
          sessionLabel,
          estimatedPot,
          dateLabel,
          newDesignatedPosition,
        );

        if (beneficiaryUser.email) {
          const potEmailHtml = renderBrandedEmailHtml({
            title:
              beneficiaryLang === "fr"
                ? "DIVA Asso — C'est votre tour de bouffer la cagnotte ! 🎉"
                : "DIVA Asso — It's your turn to receive the payout! 🎉",
            bodyText: fullPayoutTurnMessage,
            actionUrl: `/sessions/${tontineSessionId}`,
            actionLabel:
              beneficiaryLang === "fr"
                ? "Voir ma session"
                : "View My Session",
            lang: beneficiaryLang,
          });
          await sendEmailSafe(
            beneficiaryUser.email,
            beneficiaryLang === "fr"
              ? "DIVA Asso — C'est votre tour de bouffer la cagnotte ! 🎉"
              : "DIVA Asso — It's your turn to receive the payout! 🎉",
            potEmailHtml,
          );
        }
        await scheduleInAppNotifications({
          tontineSessionId,
          type: "PAYOUT_TURN",
          recipients: [
            {
              userId: beneficiaryUser.id,
              message:
                beneficiaryLang === "fr"
                  ? `C'est votre tour de bouffer la cagnotte de ${sessionLabel} ! 🎉 Votre compte principal (Portefeuille DIVA Asso) sera rechargé automatiquement dès clôture des cotisations.`
                  : `It's your turn to receive the ${sessionLabel} payout! 🎉 Your DIVA Asso Wallet will be credited automatically as soon as contributions are complete.`,
              messageKey: "payoutTurnNotifMessage",
              messageVars: {
                cotisation: sessionLabel,
                amount: formatXAF(estimatedPot),
                date: dateLabel,
                position: String(newDesignatedPosition),
              },
              actionUrl: `/sessions/${tontineSessionId}`,
            },
          ],
        });
      }
    }
  }

  await logAudit({
    actorId: admin.user.id,
    actorRole: admin.user.role,
    action: "direct_payout_released",
    targetType: "Payout",
    targetId: payoutRecord.id,
    tontineSessionId,
    metadata: {
      channel,
      membershipSlotId,
      netPayout,
      payoutPhone: normalized,
      payoutAccountName,
      provider,
      transId: fapshiResult.transId,
    },
    request,
  });

  await enforceCycleCompletionForSession(tontineSessionId).catch(() => {});

  return NextResponse.json({
    ok: true,
    payoutId: payoutRecord.id,
    netPayout,
    transId: fapshiResult.transId,
    provider,
  });
}
