import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/require-admin";
import { logAudit } from "@/lib/audit";
import { sendEmailSafe } from "@/lib/email/resend";
import { getAppBaseUrl, renderBrandedEmailHtml } from "@/lib/email/template";
import { sendPushToUser } from "@/lib/push/send";
import { getUnreadInAppNotificationCount } from "@/lib/notifications/unread";

const starsSchema = z.object({
  stars: z.number().int().min(0).max(5),
});

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { id } = await params;
  const body = await request.json().catch(() => null);
  const parsed = starsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Nombre d'étoiles invalide (doit être entre 0 et 5)." }, { status: 400 });
  }

  const user = await prisma.user.findUnique({
    where: { id },
    select: { id: true, name: true, email: true, stars: true, preferredLang: true },
  });

  if (!user) {
    return NextResponse.json({ error: "Utilisateur non trouvé" }, { status: 404 });
  }

  const oldStars = user.stars ?? 0;
  const newStars = parsed.data.stars;

  const updated = await prisma.user.update({
    where: { id },
    data: { stars: newStars },
    select: { id: true, name: true, stars: true },
  });

  await logAudit({
    actorId: admin.user.id,
    actorRole: admin.user.role,
    action: "user_stars_manually_updated",
    targetType: "User",
    targetId: id,
    metadata: {
      userName: user.name,
      userEmail: user.email,
      oldStars,
      newStars,
    },
    request,
  });

  if (newStars > oldStars) {
    const gained = newStars - oldStars;
    const lang = user.preferredLang === "en" ? "en" : "fr";
    const unlockedLoan = newStars >= 4 && oldStars < 4;
    const actionUrl = unlockedLoan || newStars >= 4 ? "/loans" : "/profile";
    const firstName = user.name?.trim().split(/\s+/)[0] || "";
    const title =
      lang === "en"
        ? `You earned ${gained === 1 ? "1 new star" : `${gained} new stars`} ⭐`
        : `Vous avez gagné ${gained === 1 ? "1 nouvelle étoile" : `${gained} nouvelles étoiles`} ⭐`;
    const bodyText =
      lang === "en"
        ? `Congratulations${firstName ? ` ${firstName}` : ""}! Your rating increased from ${oldStars}/5 to ${newStars}/5 stars ⭐.${unlockedLoan ? "\n\n🎉 With 4 stars or more, you have unlocked access to Guaranteed Emergency Loans!" : ""}`
        : `Félicitations${firstName ? ` ${firstName}` : ""} ! Vous venez de gagner ${gained === 1 ? "1 étoile" : `${gained} étoiles`} et passez de ${oldStars}/5 à ${newStars}/5 étoiles ⭐.${unlockedLoan ? "\n\n🎉 Avec 4 étoiles ou plus, vous êtes désormais éligible aux Prêts d'Urgence Garantis !" : ""}`;

    try {
      await prisma.notification.create({
        data: {
          userId: id,
          channel: "IN_APP",
          type: "ADMIN_BROADCAST",
          message: bodyText,
          status: "SENT",
          sentAt: new Date(),
          actionUrl,
        },
      });
      const badgeCount = (await getUnreadInAppNotificationCount(id)) || 1;
      await sendPushToUser(id, {
        title,
        body: bodyText,
        url: actionUrl,
        badgeCount,
      });
    } catch (notifErr) {
      console.error("[admin/stars] Notification/push error:", notifErr);
    }

    if (user.email) {
      const emailHtml = renderBrandedEmailHtml({
        title,
        bodyText,
        actionUrl,
        actionLabel:
          unlockedLoan || newStars >= 4
            ? lang === "en"
              ? "View emergency loans"
              : "Voir les prêts d'urgence"
            : lang === "en"
              ? "View my profile"
              : "Voir mon profil",
        lang,
        baseUrl: getAppBaseUrl(),
        recipientName: user.name,
      });
      await sendEmailSafe(user.email, title, emailHtml);
    }
  }

  return NextResponse.json({
    ok: true,
    user: updated,
    message: `Note de ${user.name} mise à jour à ${newStars}/5 étoiles.`,
  });
}

