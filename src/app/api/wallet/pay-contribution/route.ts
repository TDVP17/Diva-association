import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { getContributionTotal } from "@/lib/tontine-engine";
import { resolveDueDateForSlot } from "@/lib/initiate-slot-payment";
import { debitWalletTx, InsufficientWalletBalanceError } from "@/lib/wallet-ledger";
import { creditLateBeneficiaryWithHalfFine } from "@/lib/settle-fine";
import { scheduleInAppNotifications } from "@/lib/notifications/dispatch";
import { sendEmailSafe } from "@/lib/email/resend";
import { maybeAutoCreditPayoutForCycle } from "@/lib/execute-wallet-payout";
import { renderBrandedEmailHtml } from "@/lib/email/template";
import { formatXAF } from "@/lib/format-currency";
import { logAudit } from "@/lib/audit";

const payContributionSchema = z.object({
  membershipSlotId: z.string().min(1).optional(),
  membershipSlotIds: z.array(z.string().min(1)).min(1).optional(),
  fineId: z.string().min(1).optional(),
  dueDate: z.string().optional(),
  partialAmount: z.number().int().min(100).optional(),
});

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
  const userId = session.user.id;

  const body = await request.json().catch(() => null);
  const parsed = payContributionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Paramètres de paiement invalides." }, { status: 400 });
  }

  const { membershipSlotId, membershipSlotIds, fineId, dueDate: dueDateStr, partialAmount } = parsed.data;
  const payer = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, email: true, phone: true, walletBalance: true, preferredLang: true },
  });
  if (!payer) {
    return NextResponse.json({ error: "Utilisateur introuvable" }, { status: 404 });
  }

  // Case A: Paying a Fine via DIVA Wallet (0% telecom fee) — Full or Partial
  if (fineId) {
    const fine = await prisma.fine.findUnique({
      where: { id: fineId },
      include: {
        membershipSlot: {
          include: {
            membership: {
              include: { tontineSession: true, user: true },
            },
          },
        },
      },
    });
    if (!fine) {
      return NextResponse.json({ error: "Amende introuvable." }, { status: 404 });
    }
    if (fine.status === "PAID" || fine.status === "DEDUCTED") {
      return NextResponse.json({ error: "Cette amende est déjà réglée." }, { status: 409 });
    }

    const totalFine = Number(fine.amount);
    const alreadyPaid = Number(fine.paidAmount || 0);
    const remainingDue = Math.max(0, totalFine - alreadyPaid);

    if (remainingDue <= 0) {
      return NextResponse.json({ error: "Cette amende est déjà intégralement payée." }, { status: 409 });
    }

    const effectivePayAmount = partialAmount && partialAmount < remainingDue ? partialAmount : remainingDue;
    const isFullSettlement = effectivePayAmount >= remainingDue;
    const newPaidAmount = alreadyPaid + effectivePayAmount;

    try {
      const ledger = await prisma.$transaction(async (tx) => {
        const debit = await debitWalletTx(tx, {
          userId,
          amount: effectivePayAmount,
          fee: 0,
          type: "FINE",
          description: isFullSettlement
            ? `Règlement amende (0% frais télécom) · ${fine.membershipSlot.beneficiaryName}`
            : `Paiement partiel amende (${formatXAF(effectivePayAmount)} / ${formatXAF(totalFine)}) · ${fine.membershipSlot.beneficiaryName}`,
          metadata: { fineId: fine.id, membershipSlotId: fine.membershipSlotId, isPartial: !isFullSettlement },
        });

        await tx.fine.update({
          where: { id: fine.id },
          data: {
            status: isFullSettlement ? "PAID" : "UNPAID",
            paidAmount: newPaidAmount,
            payerPhone: "DIVA_WALLET",
            failureReason: null,
            ...(isFullSettlement ? { penaltyDistributedAt: new Date() } : {}),
          },
        });

        return debit;
      });

      // Trigger 50% late beneficiary compensation in wallet based on the portion paid
      await creditLateBeneficiaryWithHalfFine({
        tontineSessionId: fine.membershipSlot.membership.tontineSessionId,
        dueDate: fine.dueDate,
        fineAmount: effectivePayAmount,
        finePayerName: payer.name,
        sessionTitle:
          fine.membershipSlot.membership.tontineSession.title ||
          fine.membershipSlot.membership.tontineSession.type,
      }).catch((err) =>
        console.error("[wallet/pay-contribution] 50% fine compensation error:", err),
      );

      await logAudit({
        actorId: userId,
        actorRole: session.user.role,
        action: isFullSettlement ? "fine_paid_via_wallet" : "fine_partial_paid_via_wallet",
        targetType: "Fine",
        targetId: fine.id,
        tontineSessionId: fine.membershipSlot.membership.tontineSessionId,
        metadata: {
          amount: effectivePayAmount,
          totalFine,
          newPaidAmount,
          remainingDue: Math.max(0, totalFine - newPaidAmount),
          reference: ledger.reference,
        },
        request,
      });

      let allFinesNowClear = false;
      if (isFullSettlement) {
        const remainingUnpaid = await prisma.fine.count({
          where: {
            membershipSlot: { membership: { userId } },
            status: { in: ["UNPAID", "FAILED"] },
          },
        });
        if (remainingUnpaid === 0) {
          allFinesNowClear = true;
          const uLang = payer.preferredLang === "en" ? "en" : "fr";
          await scheduleInAppNotifications({
            type: "ADMIN_BROADCAST",
            recipients: [
              {
                userId,
                message:
                  uLang === "en"
                    ? "All your fines are now paid! Your account is unblocked and you can join or rejoin cotisations again."
                    : "Toutes vos amendes sont désormais réglées ! Votre compte est débloqué : vous pouvez réintégrer ou rejoindre des cotisations.",
                messageKey: "allFinesSettledRejoinUnlocked",
                actionUrl: "/sessions",
              },
            ],
          }).catch(() => {});
        }
      }

      return NextResponse.json({
        ok: true,
        status: "SUCCESSFUL",
        reference: ledger.reference,
        totalPaid: effectivePayAmount,
        newBalance: ledger.balanceAfter,
        allFinesNowClear,
        message: isFullSettlement
          ? allFinesNowClear
            ? "Amende réglée instantanément via votre Portefeuille DIVA (0 % de frais opérateur) ! Toutes vos amendes sont soldées : vous pouvez désormais réintégrer ou rejoindre une cotisation."
            : "Amende réglée instantanément via votre Portefeuille DIVA (0 % de frais opérateur) !"
          : `Versement partiel de ${formatXAF(effectivePayAmount)} enregistré avec succès sur votre amende (0 % de frais portefeuille). Reste à payer : ${formatXAF(Math.max(0, totalFine - newPaidAmount))}.`,
      });
    } catch (err) {
      if (err instanceof InsufficientWalletBalanceError) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }
  }

  // Case B: Paying 1 or N Contribution slots via DIVA Wallet (0% telecom fee)
  const slotIds = membershipSlotIds ?? (membershipSlotId ? [membershipSlotId] : []);
  if (slotIds.length === 0) {
    return NextResponse.json({ error: "Aucun nom sélectionné pour la cotisation." }, { status: 400 });
  }

  const slots = await prisma.membershipSlot.findMany({
    where: { id: { in: slotIds } },
    include: {
      membership: {
        include: {
          tontineSession: true,
          user: { select: { id: true, name: true, email: true } },
        },
      },
    },
  });

  if (slots.length !== slotIds.length) {
    return NextResponse.json({ error: "Un ou plusieurs noms sélectionnés sont introuvables." }, { status: 404 });
  }

  const itemsToPay: Array<{
    slot: (typeof slots)[number];
    dueDate: Date;
    amount: number;
    fee: number;
    fineAmount: number;
    fineIds: string[];
    total: number;
  }> = [];

  for (const slot of slots) {
    const tontine = slot.membership.tontineSession;
    if (tontine.isPaused || tontine.status === "CLOSED") {
      return NextResponse.json(
        { error: `La cotisation « ${tontine.title || tontine.type} » n'accepte pas de paiements actuellement.` },
        { status: 400 },
      );
    }

    const cycleDate = await resolveDueDateForSlot(slot.id, tontine, dueDateStr);
    if (Number.isNaN(cycleDate.getTime())) {
      return NextResponse.json({ error: "Date d'échéance invalide." }, { status: 400 });
    }

    const existingPaid = await prisma.contribution.findUnique({
      where: {
        membershipSlotId_dueDate: {
          membershipSlotId: slot.id,
          dueDate: cycleDate,
        },
      },
      select: { status: true },
    });
    if (existingPaid?.status === "PAID") {
      return NextResponse.json(
        { error: `Le nom « ${slot.beneficiaryName} » est déjà coché / payé pour cette échéance.` },
        { status: 409 },
      );
    }

    const { amount, fee } = getContributionTotal({
      amount: Number(tontine.amount),
      fee: Number(tontine.fee),
    });

    // Les amendes ne sont pas obligatoires sur-le-champ lors du paiement de cotisation (cotiser seul)
    itemsToPay.push({
      slot,
      dueDate: cycleDate,
      amount,
      fee,
      fineAmount: 0,
      fineIds: [],
      total: amount + fee,
    });
  }

  const grandTotal = itemsToPay.reduce((sum, item) => sum + item.total, 0);

  try {
    const ledger = await prisma.$transaction(async (tx) => {
      const namesLabel = itemsToPay.map((i) => i.slot.beneficiaryName).join(", ");
      const debit = await debitWalletTx(tx, {
        userId,
        amount: grandTotal,
        fee: 0, // 0% Fapshi/Mobile Money telecom fee!
        type: "CONTRIBUTION",
        description: `Cotisation Portefeuille (0% frais télécom) · ${namesLabel}`,
        metadata: {
          slotIds,
          itemCount: itemsToPay.length,
        },
      });

      const now = new Date();
      for (const item of itemsToPay) {
        const isRelative = item.slot.membership.userId !== userId;
        await tx.contribution.upsert({
          where: {
            membershipSlotId_dueDate: {
              membershipSlotId: item.slot.id,
              dueDate: item.dueDate,
            },
          },
          create: {
            membershipSlotId: item.slot.id,
            dueDate: item.dueDate,
            amountPaid: item.amount,
            feePaid: item.fee,
            finePaid: item.fineAmount,
            status: "PAID",
            paidAt: now,
            payerPhone: "DIVA_WALLET",
            paidByUserId: isRelative ? userId : null,
            providerFeeAmount: 0,
            providerShareAmount: 0,
            presidentFeeShareAmount: 0,
            failureReason: null,
          },
          update: {
            amountPaid: item.amount,
            feePaid: item.fee,
            finePaid: item.fineAmount,
            status: "PAID",
            paidAt: now,
            payerPhone: "DIVA_WALLET",
            paidByUserId: isRelative ? userId : null,
            providerFeeAmount: 0,
            providerShareAmount: 0,
            presidentFeeShareAmount: 0,
            failureReason: null,
          },
        });

        if (item.fineIds.length > 0) {
          await tx.fine.updateMany({
            where: { id: { in: item.fineIds } },
            data: { status: "PAID", payerPhone: "DIVA_WALLET", failureReason: null },
          });
        }
      }

      return debit;
    });

    // Credit 50% of any paid fines to late beneficiary
    for (const item of itemsToPay) {
      if (item.fineAmount > 0) {
        await creditLateBeneficiaryWithHalfFine({
          tontineSessionId: item.slot.membership.tontineSessionId,
          dueDate: item.dueDate,
          fineAmount: item.fineAmount,
          finePayerName: payer.name,
          sessionTitle:
            item.slot.membership.tontineSession.title ||
            item.slot.membership.tontineSession.type,
        }).catch(() => {});
      }
    }

    // Immediate in-app notification & email confirmation
    const payerDisplay = payer.phone ? `${payer.name} (${payer.phone})` : payer.name;
    const namesSummary = itemsToPay.map((i) => i.slot.beneficiaryName).join(", ");
    const lang = payer.preferredLang === "en" ? "en" : "fr";

    await scheduleInAppNotifications({
      tontineSessionId: itemsToPay[0].slot.membership.tontineSessionId,
      type: "PAYMENT_SUCCESS",
      recipients: [
        {
          userId,
          message:
            lang === "fr"
              ? `Cotisation payée instantanément via votre Portefeuille DIVA (0% frais télécom) pour : ${namesSummary} — Total : ${formatXAF(grandTotal)}.`
              : `Contribution paid instantly via your DIVA Wallet (0% telecom fee) for: ${namesSummary} — Total: ${formatXAF(grandTotal)}.`,
          actionUrl: `/sessions/${itemsToPay[0].slot.membership.tontineSessionId}`,
        },
      ],
    }).catch(() => {});

    if (payer.email) {
      const html = renderBrandedEmailHtml({
        title: lang === "fr" ? "Paiement via Portefeuille confirmé ✅" : "Wallet Payment Confirmed ✅",
        bodyText:
          lang === "fr"
            ? `Salut ${payerDisplay},\n\nVotre cotisation pour ${namesSummary} d'un montant de ${formatXAF(grandTotal)} a été réglée instantanément depuis votre Portefeuille (0% de frais opérateur).\nRéférence : ${ledger.reference}\nNouveau solde portefeuille : ${formatXAF(ledger.balanceAfter)}.`
            : `Hello ${payerDisplay},\n\nYour contribution for ${namesSummary} of ${formatXAF(grandTotal)} was paid instantly from your Wallet (0% operator fee).\nReference: ${ledger.reference}\nNew wallet balance: ${formatXAF(ledger.balanceAfter)}.`,
        actionUrl: `/wallet`,
        actionLabel: lang === "fr" ? "Voir mon portefeuille" : "View My Wallet",
        lang,
      });
      await sendEmailSafe(
        payer.email,
        lang === "fr"
          ? `Cotisation Portefeuille confirmée (${formatXAF(grandTotal)})`
          : `Wallet Payment Confirmed (${formatXAF(grandTotal)})`,
        html,
      ).catch(() => {});
    }

    // Notify beneficiaries when paid by a relative via Wallet
    const relativeOwnersMap = new Map<string, { email: string | null; name: string; slots: string[]; total: number; sessionId: string }>();
    for (const item of itemsToPay) {
      const owner = item.slot.membership.user;
      if (owner.id === userId) continue;
      const entry = relativeOwnersMap.get(owner.id) ?? {
        email: owner.email,
        name: owner.name,
        slots: [],
        total: 0,
        sessionId: item.slot.membership.tontineSessionId,
      };
      entry.slots.push(item.slot.beneficiaryName);
      entry.total += item.total;
      relativeOwnersMap.set(owner.id, entry);
    }
    for (const [ownerId, info] of relativeOwnersMap.entries()) {
      const ownerNames = info.slots.join(", ");
      const ownerMsg = `${payer.name} a réglé votre cotisation (${ownerNames}) d'un montant de ${formatXAF(info.total)} via Portefeuille.`;
      await scheduleInAppNotifications({
        tontineSessionId: info.sessionId,
        type: "PAYMENT_SUCCESS",
        recipients: [{ userId: ownerId, message: ownerMsg, actionUrl: `/sessions/${info.sessionId}` }],
      }).catch(() => {});
      if (info.email) {
        const ownerHtml = renderBrandedEmailHtml({
          title: `Cotisation reçue (${formatXAF(info.total)})`,
          bodyText: `Salut ${info.name},\n\n${ownerMsg}\nRéférence : ${ledger.reference}.`,
          actionUrl: `/sessions/${info.sessionId}`,
          actionLabel: "Voir la cotisation",
          recipientName: info.name,
          lang: "fr",
        });
        await sendEmailSafe(info.email, `Paiement reçu pour ${ownerNames}`, ownerHtml).catch(() => {});
      }
    }

    // Check 100% completion per (session, dueDate) and auto-credit beneficiary wallet
    const checkedCycles = new Map<string, { sessionId: string; dueDate: Date }>();
    for (const item of itemsToPay) {
      const k = `${item.slot.membership.tontineSessionId}::${item.dueDate.toISOString()}`;
      if (!checkedCycles.has(k)) {
        checkedCycles.set(k, {
          sessionId: item.slot.membership.tontineSessionId,
          dueDate: item.dueDate,
        });
      }
    }
    for (const { sessionId: sId, dueDate: dDate } of checkedCycles.values()) {
      await maybeAutoCreditPayoutForCycle(sId, dDate).catch(() => {});
    }

    await logAudit({
      actorId: userId,
      actorRole: session.user.role,
      action: "contribution_paid_via_wallet",
      targetType: "Contribution",
      targetId: slotIds[0],
      tontineSessionId: itemsToPay[0].slot.membership.tontineSessionId,
      metadata: {
        slotIds,
        grandTotal,
        reference: ledger.reference,
        balanceAfter: ledger.balanceAfter,
      },
      request,
    });

    return NextResponse.json({
      ok: true,
      status: "SUCCESSFUL",
      reference: ledger.reference,
      totalPaid: grandTotal,
      newBalance: ledger.balanceAfter,
      message: "Cotisation payée instantanément via votre Portefeuille DIVA (0 % frais télécom) !",
    });
  } catch (err) {
    if (err instanceof InsufficientWalletBalanceError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("[api/wallet/pay-contribution] error:", err);
    return NextResponse.json({ error: "Erreur lors du paiement par portefeuille." }, { status: 500 });
  }
}
