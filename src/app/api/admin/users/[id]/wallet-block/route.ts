import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/require-admin";
import { logAudit } from "@/lib/audit";
import { setUserWalletWithdrawalBlock } from "@/lib/wallet-withdrawal-blocks";
import { scheduleInAppNotifications } from "@/lib/notifications/dispatch";
import { sendEmailSafe } from "@/lib/email/resend";
import { renderBrandedEmailHtml } from "@/lib/email/template";

const schema = z.object({
  blocked: z.boolean(),
  reason: z.string().trim().max(300).nullable().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { id } = await context.params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Paramètres invalides." }, { status: 400 });
  }

  const user = await prisma.user.findUnique({
    where: { id },
    select: { id: true, name: true, email: true, preferredLang: true, role: true },
  });
  if (!user) {
    return NextResponse.json({ error: "Utilisateur introuvable." }, { status: 404 });
  }

  const { blocked, reason } = parsed.data;
  const cleanReason = reason?.trim() || null;

  await setUserWalletWithdrawalBlock({
    userId: id,
    blocked,
    reason: cleanReason,
    adminId: admin.user.id,
  });

  await logAudit({
    actorId: admin.user.id,
    actorRole: admin.user.role,
    action: blocked ? "user_wallet_withdrawals_blocked" : "user_wallet_withdrawals_unblocked",
    targetType: "User",
    targetId: id,
    metadata: { reason: cleanReason },
    request,
  });

  const lang = user.preferredLang === "en" ? "en" : "fr";
  const notifTitle = blocked
    ? lang === "en"
      ? "Wallet withdrawals suspended 🔒"
      : "Retraits portefeuille temporairement bloqués 🔒"
    : lang === "en"
      ? "Wallet withdrawals unlocked ✅"
      : "Retraits portefeuille débloqués ✅";

  const notifBody = blocked
    ? lang === "en"
      ? `Your DIVA Asso Wallet withdrawals have been blocked by the administrator.${cleanReason ? ` Reason: ${cleanReason}` : ""} Please contact customer support for assistance.`
      : `Les retraits de votre Portefeuille DIVA Asso ont été temporairement bloqués par l'administrateur.${cleanReason ? ` Motif : ${cleanReason}` : ""} Veuillez contacter le support client pour plus d'informations.`
    : lang === "en"
      ? `Good news! Your DIVA Asso Wallet withdrawals have been unlocked by the administrator. You can withdraw your funds at any time.`
      : `Bonne nouvelle ! Les retraits de votre Portefeuille DIVA Asso ont été débloqués par l'administrateur. Vous pouvez à nouveau retirer votre argent à tout moment.`;

  await scheduleInAppNotifications({
    type: "ADMIN_BROADCAST",
    recipients: [{ userId: id, message: `${notifTitle}\n\n${notifBody}`, actionUrl: "/wallet" }],
  }).catch(() => {});

  if (user.email) {
    const html = renderBrandedEmailHtml({
      title: notifTitle,
      bodyText: notifBody,
      actionUrl: "/wallet",
      actionLabel: lang === "en" ? "View my Wallet" : "Voir mon Portefeuille",
      recipientName: user.name,
      lang,
    });
    await sendEmailSafe(user.email, `DIVA Asso — ${notifTitle}`, html).catch(() => {});
  }

  return NextResponse.json({
    ok: true,
    walletWithdrawalsBlocked: blocked,
    walletBlockReason: blocked ? cleanReason : null,
  });
}
