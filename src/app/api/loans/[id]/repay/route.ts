import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { repayLoanFromWallet } from "@/lib/loans";
import { InsufficientWalletBalanceError } from "@/lib/wallet-ledger";
import { formatXAF } from "@/lib/format-currency";
import { logAudit } from "@/lib/audit";
import { sendEmailSafe } from "@/lib/email/resend";
import { getAppBaseUrl, renderBrandedEmailHtml } from "@/lib/email/template";
import { sendPushToUser } from "@/lib/push/send";
import { getUnreadInAppNotificationCount } from "@/lib/notifications/unread";

const repaySchema = z.object({
  amount: z.number().int().min(500).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
  const userId = session.user.id;
  const { id } = await context.params;

  const body = await request.json().catch(() => ({}));
  const parsed = repaySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Montant invalide." }, { status: 400 });
  }

  try {
    const result = await repayLoanFromWallet(userId, id, parsed.data.amount);

    const borrower = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, name: true, preferredLang: true },
    });
    const lang = borrower?.preferredLang === "en" ? "en" : "fr";
    const remainingAfter = Math.max(
      0,
      Number(result.updatedLoan.totalDue) - Number(result.updatedLoan.totalPaid),
    );
    const notifTitle = result.fullyRepaid
      ? lang === "en"
        ? "Emergency loan fully repaid ✅"
        : "Prêt d'urgence remboursé en totalité ✅"
      : lang === "en"
        ? "Partial loan repayment confirmed ✅"
        : "Remboursement partiel de prêt confirmé ✅";
    const notifBody = result.fullyRepaid
      ? lang === "en"
        ? `Your repayment of ${formatXAF(result.paidAmount)} via your Wallet has been processed. Your emergency loan is now completely settled (0 FCFA remaining). Your 4-star trust status is preserved!`
        : `Votre remboursement de ${formatXAF(result.paidAmount)} via votre Portefeuille a bien été effectué. Votre prêt d'urgence est désormais intégralement soldé (0 FCFA restant). Vos étoiles de confiance sont conservées !`
      : lang === "en"
        ? `Your partial repayment of ${formatXAF(result.paidAmount)} via your Wallet has been credited. Remaining balance on this loan: ${formatXAF(remainingAfter)}.`
        : `Votre remboursement partiel de ${formatXAF(result.paidAmount)} via votre Portefeuille a bien été enregistré. Reste à rembourser sur ce prêt : ${formatXAF(remainingAfter)}.`;

    try {
      await prisma.notification.create({
        data: {
          userId,
          channel: "IN_APP",
          type: "LOAN_REPAID",
          message: notifBody,
          status: "SENT",
          sentAt: new Date(),
          actionUrl: "/loans",
        },
      });
      const badgeCount = (await getUnreadInAppNotificationCount(userId)) || 1;
      await sendPushToUser(userId, {
        title: notifTitle,
        body: notifBody,
        url: "/loans",
        badgeCount,
      });
    } catch (notifErr) {
      console.error("[loans/repay] notification/push error:", notifErr);
    }

    if (borrower?.email) {
      const emailHtml = renderBrandedEmailHtml({
        title: notifTitle,
        bodyText: notifBody,
        actionUrl: "/loans",
        actionLabel: lang === "en" ? "View my loans" : "Voir mes prêts",
        lang,
        baseUrl: getAppBaseUrl(),
        recipientName: borrower.name,
      });
      await sendEmailSafe(borrower.email, notifTitle, emailHtml);
    }

    await logAudit({
      actorId: userId,
      actorRole: session.user.role,
      action: result.fullyRepaid ? "loan_repaid_full" : "loan_repaid_partial",
      targetType: "Loan",
      targetId: id,
      metadata: {
        paidAmount: result.paidAmount,
        fullyRepaid: result.fullyRepaid,
        reference: result.reference,
      },
      request,
    });

    return NextResponse.json({
      ok: true,
      paidAmount: result.paidAmount,
      fullyRepaid: result.fullyRepaid,
      newBalance: result.newBalance,
      reference: result.reference,
      message: result.fullyRepaid
        ? "Félicitations ! Prêt entièrement remboursé. Votre badge 4 étoiles est conservé !"
        : `Versement de ${formatXAF(result.paidAmount)} enregistré sur votre prêt.`,
    });
  } catch (err) {
    if (err instanceof InsufficientWalletBalanceError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Erreur lors du remboursement." },
      { status: 400 },
    );
  }
}
