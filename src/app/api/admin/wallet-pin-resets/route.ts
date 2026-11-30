import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/require-admin";
import { scheduleInAppNotifications } from "@/lib/notifications/dispatch";
import { sendEmailSafe } from "@/lib/email/resend";
import { renderBrandedEmailHtml } from "@/lib/email/template";
import { logAudit } from "@/lib/audit";

const decisionSchema = z.object({
  userId: z.string().min(1),
  decision: z.enum(["APPROVE", "REJECT"]),
  rejectionReason: z.string().trim().max(300).optional(),
});

export async function GET() {
  const admin = await requireAdmin();
  if (!admin) {
    return NextResponse.json({ error: "Accès refusé" }, { status: 403 });
  }

  const requests = await prisma.user.findMany({
    where: {
      walletPinResetStatus: { in: ["REQUESTED", "APPROVED"] },
    },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      memberCode: true,
      walletBalance: true,
      walletPinResetStatus: true,
      walletPinResetRequestedAt: true,
      walletPinResetApprovedAt: true,
    },
    orderBy: { walletPinResetRequestedAt: "desc" },
  });

  return NextResponse.json({ requests });
}

export async function POST(request: Request) {
  const admin = await requireAdmin();
  if (!admin) {
    return NextResponse.json({ error: "Accès refusé" }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const parsed = decisionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Données invalides." }, { status: 400 });
  }

  const { userId, decision, rejectionReason } = parsed.data;

  const targetUser = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      preferredLang: true,
      walletPinResetStatus: true,
    },
  });

  if (!targetUser) {
    return NextResponse.json({ error: "Utilisateur introuvable" }, { status: 404 });
  }

  const now = new Date();
  const lang = targetUser.preferredLang === "en" ? "en" : "fr";

  if (decision === "APPROVE") {
    await prisma.user.update({
      where: { id: userId },
      data: {
        walletPinResetStatus: "APPROVED",
        walletPinResetApprovedAt: now,
      },
    });

    const userMessage =
      lang === "fr"
        ? `Votre demande de réinitialisation de code PIN portefeuille a été validée par l'administrateur ! Vous pouvez désormais définir votre nouveau code PIN dans votre portefeuille.`
        : `Your wallet PIN reset request was approved by the administrator! You can now set a new PIN in your wallet.`;

    await scheduleInAppNotifications({
      type: "ADMIN_BROADCAST",
      recipients: [
        {
          userId: targetUser.id,
          message: userMessage,
          actionUrl: "/wallet",
        },
      ],
    }).catch(() => {});

    if (targetUser.email) {
      const emailSubject =
        lang === "fr"
          ? "DIVA Asso — Réinitialisation de code PIN validée"
          : "DIVA Asso — PIN Reset Approved";
      const emailHtml = renderBrandedEmailHtml({
        title: emailSubject,
        bodyText:
          lang === "fr"
            ? `Salut ${targetUser.name},\n\nVotre demande de réinitialisation de code PIN pour votre Portefeuille DIVA Asso a été validée par l'administrateur.\n\nVous pouvez désormais accéder à votre portefeuille et définir un nouveau code PIN à 4 chiffres sans avoir à saisir l'ancien code.`
            : `Hello ${targetUser.name},\n\nYour wallet PIN reset request was approved by the administrator.\n\nYou can now access your wallet to set a new 4-digit PIN without needing your old PIN.`,
        actionUrl: "/wallet",
        actionLabel: lang === "fr" ? "Définir mon code PIN" : "Set New PIN",
        recipientName: targetUser.name,
        lang,
      });
      await sendEmailSafe(targetUser.email, emailSubject, emailHtml).catch(() => {});
    }

    await logAudit({
      actorId: admin.user.id,
      actorRole: admin.user.role,
      action: "wallet_pin_reset_approved_by_admin",
      targetType: "User",
      targetId: targetUser.id,
      request,
    });

    return NextResponse.json({
      ok: true,
      decision: "APPROVE",
      message: `La demande de réinitialisation de code PIN de ${targetUser.name} a été approuvée.`,
    });
  } else {
    await prisma.user.update({
      where: { id: userId },
      data: {
        walletPinResetStatus: "REJECTED",
      },
    });

    const userMessage =
      lang === "fr"
        ? `Votre demande de réinitialisation de code PIN a été refusée par l'administrateur${rejectionReason ? ` (Motif : ${rejectionReason})` : ""}.`
        : `Your wallet PIN reset request was declined by the administrator${rejectionReason ? ` (Reason: ${rejectionReason})` : ""}.`;

    await scheduleInAppNotifications({
      type: "ADMIN_BROADCAST",
      recipients: [
        {
          userId: targetUser.id,
          message: userMessage,
          actionUrl: "/wallet",
        },
      ],
    }).catch(() => {});

    await logAudit({
      actorId: admin.user.id,
      actorRole: admin.user.role,
      action: "wallet_pin_reset_rejected_by_admin",
      targetType: "User",
      targetId: targetUser.id,
      metadata: { rejectionReason },
      request,
    });

    return NextResponse.json({
      ok: true,
      decision: "REJECT",
      message: `La demande de réinitialisation de code PIN de ${targetUser.name} a été refusée.`,
    });
  }
}

