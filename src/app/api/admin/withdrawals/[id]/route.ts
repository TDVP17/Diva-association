import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/require-admin";
import { creditWalletTx } from "@/lib/wallet-ledger";
import { sendPayout, FapshiPayoutError } from "@/lib/fapshi-payout";
import { settleOrRefundFapshiWithdrawal } from "@/lib/wallet-withdrawal-reconcile";
import { checkFinancialServiceAvailability } from "@/lib/financial-service-control";
import { fapshiMediumFor } from "@/lib/mobile-money-provider";
import { scheduleInAppNotifications } from "@/lib/notifications/dispatch";
import { sendEmailSafe } from "@/lib/email/resend";
import { renderBrandedEmailHtml } from "@/lib/email/template";
import { formatXAF } from "@/lib/format-currency";
import { logAudit } from "@/lib/audit";

const decideSchema = z.object({
  decision: z.enum(["APPROVE", "REJECT", "REVERSE"]),
  channel: z.enum(["FAPSHI", "DIRECT"]).default("FAPSHI"),
  reason: z.string().max(300).optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = decideSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Paramètres invalides" }, { status: 400 });
  }

  const withdrawal = await prisma.walletWithdrawal.findUnique({
    where: { id },
    include: {
      user: { select: { id: true, name: true, email: true, preferredLang: true } },
    },
  });
  if (!withdrawal) {
    return NextResponse.json({ error: "Demande de retrait introuvable" }, { status: 404 });
  }
  const amount = Number(withdrawal.amount);
  const lang = withdrawal.user.preferredLang === "en" ? "en" : "fr";

  // Safe Administrative Reversal (Section 7):
  // Never erases completed financial records — creates a compensating REFUND transaction & full audit trail.
  if (parsed.data.decision === "REVERSE") {
    const reason = parsed.data.reason?.trim();
    if (!reason || reason.length < 3) {
      return NextResponse.json(
        { error: "Un motif d'annulation (au moins 3 caractères) est obligatoire pour annuler une opération." },
        { status: 400 },
      );
    }
    if (withdrawal.reversedAt) {
      return NextResponse.json(
        { error: "Cette opération a déjà été annulée précédemment (double annulation bloquée)." },
        { status: 409 },
      );
    }
    if (withdrawal.status !== "APPROVED" && withdrawal.status !== "COMPLETED") {
      return NextResponse.json(
        { error: "Seule une opération approuvée/validée peut être annulée." },
        { status: 409 },
      );
    }
    const isExternalFapshi =
      Boolean(withdrawal.fapshiTransId) &&
      !withdrawal.fapshiTransId!.startsWith("ADMIN-DIRECT-") &&
      !withdrawal.fapshiTransId!.startsWith("AUTO-LOCAL-");
    if (isExternalFapshi) {
      return NextResponse.json(
        {
          error:
            "Ce virement a déjà été exécuté sur le réseau externe Fapshi/Mobile Money et ne peut pas être annulé automatiquement. Procédez à une réconciliation manuelle.",
        },
        { status: 409 },
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.walletWithdrawal.update({
        where: { id: withdrawal.id },
        data: {
          status: "REJECTED",
          reversedAt: new Date(),
          reversedByAdminId: admin.user.id,
          reversalReason: reason,
          rejectionReason: `Annulé par l'admin : ${reason}`,
        },
      });

      await creditWalletTx(tx, {
        userId: withdrawal.userId,
        amount,
        type: "REFUND",
        description: `Annulation administrative du retrait #${withdrawal.id.slice(-6).toUpperCase()} — ${reason}`,
        metadata: {
          originalWithdrawalId: withdrawal.id,
          reversedByAdminId: admin.user.id,
          reversalReason: reason,
        },
      });
    });

    await scheduleInAppNotifications({
      type: "WITHDRAWAL_REJECTED",
      recipients: [
        {
          userId: withdrawal.userId,
          message: `Votre retrait de ${formatXAF(amount)} a été annulé par l'administration DIVA Asso (${reason}). Le montant a été recrédité dans votre Portefeuille DIVA Asso.`,
          actionUrl: "/wallet",
        },
      ],
    }).catch(() => {});

    await logAudit({
      actorId: admin.user.id,
      actorRole: admin.user.role,
      action: "wallet_withdrawal_reversed",
      targetType: "WalletWithdrawal",
      targetId: withdrawal.id,
      metadata: {
        originalAmount: amount,
        approvedByAdminId: withdrawal.approvedByAdminId,
        reversedByAdminId: admin.user.id,
        reversalReason: reason,
      },
      request,
    });

    return NextResponse.json({
      ok: true,
      status: "REJECTED",
      reversed: true,
      message: `Opération annulée et ${formatXAF(amount)} recrédités sur le portefeuille du membre (journal d'audit conservé).`,
    });
  }

  if (withdrawal.status !== "PENDING_ADMIN") {
    return NextResponse.json({ error: "Cette demande de retrait a déjà été traitée." }, { status: 409 });
  }

  if (parsed.data.decision === "REJECT") {
    const reason = parsed.data.reason?.trim() || "Refusé par l'administrateur DIVA Asso.";

    await prisma.$transaction(async (tx) => {
      await tx.walletWithdrawal.update({
        where: { id: withdrawal.id },
        data: {
          status: "REJECTED",
          rejectionReason: reason,
          approvedByAdminId: admin.user.id,
          approvedAt: new Date(),
        },
      });

      // Atomically refund the reserved balance back into the member's wallet
      await creditWalletTx(tx, {
        userId: withdrawal.userId,
        amount,
        type: "REFUND",
        description: `Remboursement retrait refusé (${withdrawal.phone}) — ${reason}`,
        metadata: { withdrawalId: withdrawal.id, reason },
      });
    });

    await scheduleInAppNotifications({
      type: "WITHDRAWAL_REJECTED",
      recipients: [
        {
          userId: withdrawal.userId,
          message:
            lang === "fr"
              ? `Votre demande de retrait de ${formatXAF(amount)} vers ${withdrawal.phone} a été refusée (${reason}). Votre solde portefeuille a été recrédité.`
              : `Your withdrawal of ${formatXAF(amount)} to ${withdrawal.phone} was declined (${reason}). Your wallet balance has been refunded.`,
          actionUrl: "/wallet",
        },
      ],
    }).catch(() => {});

    await logAudit({
      actorId: admin.user.id,
      actorRole: admin.user.role,
      action: "wallet_withdrawal_rejected",
      targetType: "WalletWithdrawal",
      targetId: withdrawal.id,
      metadata: { amount, reason },
      request,
    });

    return NextResponse.json({ ok: true, status: "REJECTED" });
  }

  // APPROVE
  let fapshiTransId: string;
  const usesFapshi =
    parsed.data.channel === "FAPSHI" &&
    Boolean(process.env.FAPSHI_PAYOUT_API_USER && process.env.FAPSHI_PAYOUT_API_KEY);
  if (usesFapshi) {
    const serviceCheck = await checkFinancialServiceAvailability({
      provider: withdrawal.provider,
      direction: "OUT",
    });
    if (!serviceCheck.allowed) {
      return NextResponse.json(
        {
          error:
            serviceCheck.message ||
            "Les retraits via cet opérateur sont momentanément indisponibles.",
        },
        { status: 503 },
      );
    }

    try {
      const res = await sendPayout({
        amount: Math.round(amount),
        phone: withdrawal.phone,
        medium: fapshiMediumFor(withdrawal.provider),
        name: withdrawal.accountName,
        externalId: `wdr-adm-${withdrawal.id}`,
        message: `Retrait validé DIVA Asso - ${withdrawal.accountName}`,
      });
      fapshiTransId = res.transId;
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof FapshiPayoutError
              ? `${err.message}. Vous pouvez utiliser le mode 'Virement Direct (Manuel)' si votre solde Fapshi Payout est vide.`
              : "Échec de l'envoi Fapshi Payout.",
        },
        { status: 502 },
      );
    }
  } else {
    fapshiTransId = `ADMIN-DIRECT-${withdrawal.id.slice(-8).toUpperCase()}`;
  }

  if (usesFapshi) {
    await prisma.walletWithdrawal.update({
      where: { id: withdrawal.id },
      data: {
        status: "APPROVED",
        fapshiTransId,
        approvedByAdminId: admin.user.id,
        approvedAt: new Date(),
      },
    });
    const wWindowStart = new Date(withdrawal.createdAt.getTime() - 10_000);
    const wWindowEnd = new Date(withdrawal.createdAt.getTime() + 10_000);
    await prisma.walletTransaction.updateMany({
      where: {
        userId: withdrawal.userId,
        type: "WITHDRAWAL",
        amount: withdrawal.amount,
        createdAt: { gte: wWindowStart, lte: wWindowEnd },
      },
      data: { status: "PENDING", fapshiTxRef: fapshiTransId },
    });

    await new Promise((r) => setTimeout(r, 1500));
    const liveRes = await settleOrRefundFapshiWithdrawal({
      withdrawalId: withdrawal.id,
      transId: fapshiTransId,
    });
    if (liveRes.status === "FAILED" || liveRes.status === "EXPIRED") {
      return NextResponse.json(
        {
          error: `Le virement Fapshi a échoué (${liveRes.reason || "échec opérateur"}). Le solde du membre a été recrédité automatiquement.`,
          refunded: true,
        },
        { status: 502 },
      );
    }

    await logAudit({
      actorId: admin.user.id,
      actorRole: admin.user.role,
      action: "wallet_withdrawal_approved",
      targetType: "WalletWithdrawal",
      targetId: withdrawal.id,
      metadata: { amount, channel: parsed.data.channel, fapshiTransId, finalStatus: liveRes.status },
      request,
    });

    return NextResponse.json({
      ok: true,
      status: liveRes.status === "COMPLETED" ? "COMPLETED" : "APPROVED",
      fapshiTransId,
    });
  }

  await prisma.walletWithdrawal.update({
    where: { id: withdrawal.id },
    data: {
      status: "COMPLETED",
      fapshiTransId,
      approvedByAdminId: admin.user.id,
      approvedAt: new Date(),
    },
  });

  await scheduleInAppNotifications({
    type: "WITHDRAWAL_APPROVED",
    recipients: [
      {
        userId: withdrawal.userId,
        message:
          lang === "fr"
            ? `Votre retrait de ${formatXAF(amount)} vers ${withdrawal.provider} ${withdrawal.phone} a été validé et viré par DIVA Asso !`
            : `Your withdrawal of ${formatXAF(amount)} to ${withdrawal.provider} ${withdrawal.phone} has been approved and disbursed!`,
        actionUrl: "/wallet",
      },
    ],
  }).catch(() => {});

  if (withdrawal.user.email) {
    const html = renderBrandedEmailHtml({
      title: lang === "fr" ? "💰 Retrait validé et viré avec succès ! ✨" : "💰 Withdrawal Approved & Disbursed! ✨",
      bodyText:
        lang === "fr"
          ? `Salut, ${withdrawal.user.name} 👋,\n\n🎉 Votre demande de retrait de ${formatXAF(amount)} vers votre numéro ${withdrawal.provider} ${withdrawal.phone} (${withdrawal.accountName}) a été approuvée et transférée avec 0% de frais 💸 !\n\n🛡️ Référence officielle : ${fapshiTransId}.`
          : `Hello, ${withdrawal.user.name} 👋,\n\n🎉 Your withdrawal request of ${formatXAF(amount)} to your ${withdrawal.provider} number ${withdrawal.phone} (${withdrawal.accountName}) has been approved and sent with 0% fees 💸!\n\n🛡️ Official Reference: ${fapshiTransId}.`,
      actionUrl: "/wallet",
      actionLabel: lang === "fr" ? "Voir mon portefeuille" : "View My Wallet",
      recipientName: withdrawal.user.name,
      lang,
    });
    await sendEmailSafe(
      withdrawal.user.email,
      lang === "fr"
        ? `💰 Retrait de ${formatXAF(amount)} viré ! ✨`
        : `💰 Withdrawal of ${formatXAF(amount)} Sent! ✨`,
      html,
    ).catch(() => {});
  }

  await logAudit({
    actorId: admin.user.id,
    actorRole: admin.user.role,
    action: "wallet_withdrawal_approved",
    targetType: "WalletWithdrawal",
    targetId: withdrawal.id,
    metadata: { amount, channel: parsed.data.channel, fapshiTransId },
    request,
  });

  return NextResponse.json({ ok: true, status: "COMPLETED", fapshiTransId });
}
