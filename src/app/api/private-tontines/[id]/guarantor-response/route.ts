import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { scheduleInAppNotifications } from "@/lib/notifications/dispatch";
import { sendEmailSafe } from "@/lib/email/resend";
import { renderBrandedEmailHtml } from "@/lib/email/template";
import { logAudit } from "@/lib/audit";

const responseSchema = z.object({
  decision: z.enum(["ACCEPT", "REJECT"]),
  acceptedTerms: z.boolean().optional(),
  rejectionReason: z.string().trim().max(300).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
  const guarantorUserId = session.user.id;
  const { id } = await context.params;

  const body = await request.json().catch(() => null);
  const parsed = responseSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Décision invalide" }, { status: 400 });
  }
  const { decision, acceptedTerms, rejectionReason } = parsed.data;
  if (decision === "ACCEPT" && acceptedTerms !== true) {
    return NextResponse.json(
      { error: "Veuillez lire et cocher l'acceptation des engagements de garant avant de valider." },
      { status: 400 },
    );
  }

  const tontine = await prisma.tontineSession.findUnique({
    where: { id },
    include: {
      creator: { select: { id: true, name: true, email: true, preferredLang: true } },
    },
  });

  if (!tontine || !tontine.isPrivate) {
    return NextResponse.json({ error: "Cotisation privée introuvable." }, { status: 404 });
  }

  const config = (tontine.privateConfig as Record<string, unknown> | null) ?? {};
  if (config.guarantorId !== guarantorUserId) {
    return NextResponse.json(
      { error: "Vous n'êtes pas le garant désigné pour cette cotisation privée." },
      { status: 403 },
    );
  }

  const guarantorUser = await prisma.user.findUnique({
    where: { id: guarantorUserId },
    select: { name: true, email: true, phone: true },
  });

  const updatedConfig = {
    ...config,
    guarantorStatus: decision === "ACCEPT" ? "ACCEPTED" : "REJECTED",
    guarantorRespondedAt: new Date().toISOString(),
    ...(decision === "REJECT" && rejectionReason ? { guarantorRejectionReason: rejectionReason } : {}),
  };

  const isRejected = decision === "REJECT";
  await prisma.tontineSession.update({
    where: { id },
    data: {
      privateConfig: updatedConfig,
      ...(isRejected
        ? {
            status: "CLOSED",
            softDeletedAt: new Date(),
            privateApprovalStatus: "REJECTED",
            privateRejectionReason: `Demande annulée automatiquement : le garant désigné (${guarantorUser?.name || "Garant"}) a refusé la prise en charge${rejectionReason ? ` (${rejectionReason})` : ""}.`,
          }
        : {}),
    },
  });

  // Notify creator
  if (tontine.creator) {
    const creatorLang = tontine.creator.preferredLang === "en" ? "en" : "fr";
    const creatorMessage =
      decision === "ACCEPT"
        ? (creatorLang === "fr"
            ? `🤝 ${guarantorUser?.name || "Votre garant"} a accepté de vous cautionner pour « ${tontine.title} » 🎉 ! Votre dossier est désormais transmis à l'administration DIVA Asso pour validation finale 🛡️.`
            : `🤝 ${guarantorUser?.name || "Your guarantor"} accepted to guarantee you for "${tontine.title}" 🎉! Your application is now with DIVA Asso admin for final validation 🛡️.`)
        : (creatorLang === "fr"
            ? `⚠️ Votre demande de création de la cotisation privée « ${tontine.title} » a été automatiquement annulée car ${guarantorUser?.name || "votre garant désigné"} a refusé d'en être le garant.`
            : `⚠️ Your private tontine request "${tontine.title}" was automatically cancelled because ${guarantorUser?.name || "your designated guarantor"} declined to guarantee it.`);

    await scheduleInAppNotifications({
      tontineSessionId: tontine.id,
      type: "ADMIN_BROADCAST",
      recipients: [
        {
          userId: tontine.creator.id,
          message: creatorMessage,
          actionUrl: "/private-tontines",
        },
      ],
    }).catch(() => {});

    if (tontine.creator.email) {
      const emailTitle =
        decision === "ACCEPT"
          ? (creatorLang === "fr" ? "🤝 Cautionnement validé par votre garant ! 🎉" : "🤝 Guarantee confirmed by your guarantor! 🎉")
          : (creatorLang === "fr" ? "⚠️ Cotisation privée annulée — Refus du garant" : "⚠️ Private tontine cancelled — Guarantor declined");

      const emailHtml = renderBrandedEmailHtml({
        title: emailTitle,
        bodyText: creatorMessage,
        actionUrl: "/private-tontines",
        actionLabel: creatorLang === "fr" ? "Voir ma cotisation privée" : "View my private tontine",
        recipientName: tontine.creator.name,
        lang: creatorLang,
      });
      await sendEmailSafe(tontine.creator.email, emailTitle, emailHtml).catch(() => {});
    }
  }

  // If accepted, notify admins
  if (decision === "ACCEPT") {
    const admins = await prisma.user.findMany({
      where: { role: { in: ["ADMIN", "PRESIDENT"] }, isBanned: false },
      select: { id: true },
    });
    if (admins.length > 0) {
      await scheduleInAppNotifications({
        tontineSessionId: tontine.id,
        type: "ADMIN_BROADCAST",
        recipients: admins.map((a) => ({
          userId: a.id,
          message: `Le garant ${guarantorUser?.name} a accepté de cautionner la cotisation privée « ${tontine.title} » de ${tontine.creator?.name}. Le dossier est prêt pour votre validation finale.`,
          actionUrl: "/admin/private-tontines",
        })),
      }).catch(() => {});
    }
  }

  await logAudit({
    actorId: guarantorUserId,
    actorRole: session.user.role,
    action: decision === "ACCEPT" ? "private_guarantor_accepted" : "private_guarantor_rejected",
    targetType: "TontineSession",
    targetId: tontine.id,
    metadata: { decision, rejectionReason, tontineTitle: tontine.title },
    request,
  });

  return NextResponse.json({
    ok: true,
    decision,
    message:
      decision === "ACCEPT"
        ? "Merci ! Vous avez accepté d'être le garant de cette cotisation privée."
        : "Vous avez décliné la demande de cautionnement.",
  });
}

