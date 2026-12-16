import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { syncLoanPenaltiesForUser } from "@/lib/loans";
import {
  normalizeCameroonPhone,
  initiateDirectPayment,
  getPaymentStatus,
  getFapshiApiUser,
  getFapshiApiKey,
} from "@/lib/fapshi";
import { detectMobileMoneyProvider, fapshiMediumFor } from "@/lib/mobile-money-provider";
import { checkFinancialServiceAvailability } from "@/lib/financial-service-control";
import { formatXAF } from "@/lib/format-currency";
import { logAudit } from "@/lib/audit";
import { sendEmailSafe } from "@/lib/email/resend";
import { getAppBaseUrl, renderBrandedEmailHtml } from "@/lib/email/template";
import { sendPushToUser } from "@/lib/push/send";
import { getUnreadInAppNotificationCount } from "@/lib/notifications/unread";

const DIRECT_LOAN_REPAY_FEE_RATE = 0.031; // 3.1% Orange Money / MTN MoMo operator fee

const initiateSchema = z.object({
  phone: z.string().trim().min(9, "Veuillez entrer un numéro Orange Money ou MTN valide."),
  amount: z.number().int().min(1000, "Le montant minimum de remboursement partiel est de 1 000 FCFA.").optional(),
});

async function settleLoanDirectPayment(
  loanId: string,
  userId: string,
  paidAmount: number,
  feeAmount: number,
  phone: string,
  transId: string,
): Promise<{ alreadySettled: boolean; actualPaid: number; fullyRepaid: boolean; remainingAfter: number }> {
  const now = new Date();
  const txResult = await prisma.$transaction(async (tx) => {
    const duplicate = await tx.walletTransaction.findFirst({
      where: { fapshiTxRef: transId, userId, type: "LOAN_REPAYMENT" },
      select: { id: true },
    });
    const loan = await tx.loan.findUnique({ where: { id: loanId } });
    if (!loan || loan.status === "REPAID" || loan.status === "DEDUCTED_FROM_POT" || duplicate) {
      const rem = loan ? Math.max(0, Number(loan.totalDue) - Number(loan.totalPaid || 0)) : 0;
      return {
        alreadySettled: true,
        actualPaid: 0,
        fullyRepaid: loan?.status === "REPAID" || rem <= 0,
        remainingAfter: rem,
      };
    }

    const totalDue = Number(loan.totalDue);
    const currentPaid = Number(loan.totalPaid || 0);
    const remainingBefore = Math.max(0, totalDue - currentPaid);
    const actualPaid = Math.min(Math.round(paidAmount), remainingBefore);
    if (actualPaid <= 0) {
      return { alreadySettled: true, actualPaid: 0, fullyRepaid: remainingBefore <= 0, remainingAfter: remainingBefore };
    }

    const newTotalPaid = currentPaid + actualPaid;
    const fullyRepaid = newTotalPaid >= totalDue;
    const remainingAfter = Math.max(0, totalDue - newTotalPaid);

    await tx.loan.update({
      where: { id: loanId },
      data: {
        totalPaid: Math.min(totalDue, newTotalPaid),
        status: fullyRepaid ? "REPAID" : loan.status,
        repayFapshiTransId: transId,
        ...(fullyRepaid ? { repaidAt: now } : {}),
      },
    });

    await tx.walletTransaction.create({
      data: {
        userId,
        amount: actualPaid,
        fee: feeAmount,
        status: "COMPLETED",
        type: "LOAN_REPAYMENT",
        description: `Remboursement prêt direct Mobile Money (${phone}) #${loanId.slice(-6).toUpperCase()}`,
        fapshiTxRef: transId,
        metadata: { loanId, directMobileMoney: true, phone, operatorFee: feeAmount, partial: !fullyRepaid },
      },
    });

    return { alreadySettled: false, actualPaid, fullyRepaid, remainingAfter };
  });

  if (!txResult.alreadySettled) {
    const borrower = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, name: true, preferredLang: true },
    });
    const lang = borrower?.preferredLang === "en" ? "en" : "fr";
    const notifTitle = txResult.fullyRepaid
      ? lang === "en"
        ? "Emergency loan fully repaid ✅"
        : "Prêt d'urgence remboursé en totalité ✅"
      : lang === "en"
        ? "Partial loan repayment confirmed ✅"
        : "Remboursement partiel de prêt confirmé ✅";
    const notifBody = txResult.fullyRepaid
      ? lang === "en"
        ? `Your repayment of ${formatXAF(txResult.actualPaid)} via Mobile Money (${phone}) succeeded. Your loan is now completely settled (0 FCFA remaining)!`
        : `Votre remboursement de ${formatXAF(txResult.actualPaid)} par Mobile Money (${phone}) a réussi. Votre prêt est désormais intégralement soldé (0 FCFA restant) !`
      : lang === "en"
        ? `Your partial repayment of ${formatXAF(txResult.actualPaid)} via Mobile Money (${phone}) has been credited. Remaining balance on this loan: ${formatXAF(txResult.remainingAfter)}.`
        : `Votre remboursement partiel de ${formatXAF(txResult.actualPaid)} par Mobile Money (${phone}) a bien été enregistré. Reste à rembourser sur ce prêt : ${formatXAF(txResult.remainingAfter)}.`;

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
      console.error("[loans/repay-direct] notification/push error:", notifErr);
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
  }

  return txResult;
}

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

  const body = await request.json().catch(() => null);
  const parsed = initiateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Numéro invalide." },
      { status: 400 },
    );
  }

  const phone = normalizeCameroonPhone(parsed.data.phone);
  if (!phone) {
    return NextResponse.json(
      { error: "Numéro Orange Money ou MTN Mobile Money camerounais invalide." },
      { status: 400 },
    );
  }

  const provider = detectMobileMoneyProvider(phone);
  if (!provider) {
    return NextResponse.json(
      { error: "Opérateur non reconnu. Utilisez un numéro Orange Money ou MTN MoMo." },
      { status: 400 },
    );
  }

  // Enforce centralized financial availability control (Cash-In)
  const serviceCheck = await checkFinancialServiceAvailability({
    provider,
    direction: "IN",
  });
  if (!serviceCheck.allowed) {
    return NextResponse.json(
      {
        error:
          serviceCheck.message ||
          "Ce service est momentanément indisponible. Veuillez choisir un autre moyen de paiement ou réessayer ultérieurement.",
      },
      { status: 503 },
    );
  }

  await syncLoanPenaltiesForUser(userId);
  const loan = await prisma.loan.findFirst({
    where: { id, userId },
    include: { user: { select: { name: true, email: true } } },
  });

  if (!loan) {
    return NextResponse.json({ error: "Prêt introuvable." }, { status: 404 });
  }
  if (loan.status !== "ACTIVE" && loan.status !== "OVERDUE") {
    return NextResponse.json({ error: "Ce prêt n'est pas remboursable actuellement." }, { status: 400 });
  }

  const remainingDue = Math.max(0, Number(loan.totalDue) - Number(loan.totalPaid || 0));
  if (remainingDue <= 0) {
    return NextResponse.json({ error: "Ce prêt est déjà entièrement soldé." }, { status: 400 });
  }

  const requestedAmount = parsed.data.amount ? Math.min(remainingDue, parsed.data.amount) : remainingDue;
  const payAmount = Math.max(1000, requestedAmount);
  const operatorFee = Math.round(payAmount * DIRECT_LOAN_REPAY_FEE_RATE);
  const totalDebit = payAmount + operatorFee;

  const hasFapshi = Boolean(getFapshiApiUser() && getFapshiApiKey());
  if (hasFapshi) {
    try {
      const fapshiRes = await initiateDirectPayment({
        amount: totalDebit,
        phone,
        medium: fapshiMediumFor(provider),
        name: loan.user.name,
        email: loan.user.email || undefined,
        userId,
        externalId: `LOAN_REPAY_${loan.id}_${Date.now()}`,
        message: `Remboursement prêt DIVA Asso (${formatXAF(payAmount)} + frais ${formatXAF(operatorFee)})`,
      });

      await prisma.loan.update({
        where: { id: loan.id },
        data: { repayFapshiTransId: fapshiRes.transId },
      });

      await logAudit({
        actorId: userId,
        actorRole: session.user.role,
        action: "loan_direct_repay_initiated",
        targetType: "Loan",
        targetId: loan.id,
        metadata: { remainingDue, operatorFee, totalDebit, phone, provider, transId: fapshiRes.transId },
        request,
      });

      return NextResponse.json({
        ok: true,
        status: "PENDING",
        transId: fapshiRes.transId,
        payAmount,
        remainingDue,
        operatorFee,
        totalDebit,
        phone,
        message: `Veuillez confirmer le paiement de ${formatXAF(totalDebit)} sur votre téléphone (${phone}).`,
      });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Échec de l'initiation du paiement direct." },
        { status: 502 },
      );
    }
  }

  // Local dev fallback without Fapshi keys
  const localTransId = `LOCAL-REPAY-${Date.now()}`;
  const settled = await settleLoanDirectPayment(loan.id, userId, payAmount, operatorFee, phone, localTransId);
  return NextResponse.json({
    ok: true,
    status: "SUCCESSFUL",
    fullyRepaid: settled.fullyRepaid,
    paidAmount: settled.actualPaid,
    remainingAfter: settled.remainingAfter,
    transId: localTransId,
    remainingDue,
    operatorFee,
    totalDebit,
    message: settled.fullyRepaid
      ? `Prêt remboursé intégralement (${formatXAF(settled.actualPaid)} + frais ${formatXAF(operatorFee)}) !`
      : `Versement partiel de ${formatXAF(settled.actualPaid)} enregistré (+ frais ${formatXAF(operatorFee)}). Reste à payer : ${formatXAF(settled.remainingAfter)}.`,
  });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
  const userId = session.user.id;
  const { id } = await context.params;
  const url = new URL(request.url);
  const transIdParam = url.searchParams.get("transId");
  const phoneParam = url.searchParams.get("phone") || "Mobile Money";

  const loan = await prisma.loan.findFirst({ where: { id, userId } });
  if (!loan) {
    return NextResponse.json({ error: "Prêt introuvable." }, { status: 404 });
  }
  if (loan.status === "REPAID") {
    return NextResponse.json({ status: "SUCCESSFUL", fullyRepaid: true });
  }

  const transId = transIdParam || loan.repayFapshiTransId;
  if (!transId) {
    return NextResponse.json({ status: "PENDING" });
  }

  try {
    const fapshiStatus = await getPaymentStatus(transId);
    const normalizedStatus = (fapshiStatus.status || "").toUpperCase();

    if (normalizedStatus === "SUCCESSFUL") {
      const remainingDue = Math.max(0, Number(loan.totalDue) - Number(loan.totalPaid || 0));
      const amountParam = Number(url.searchParams.get("amount") || 0);
      const collectedTotal = Number(fapshiStatus.amount || 0);

      let payAmount = remainingDue;
      if (collectedTotal > 0) {
        if (
          Number.isFinite(amountParam) &&
          amountParam >= 1000 &&
          amountParam + Math.round(amountParam * DIRECT_LOAN_REPAY_FEE_RATE) === Math.round(collectedTotal)
        ) {
          payAmount = Math.min(remainingDue, Math.round(amountParam));
        } else {
          payAmount = Math.min(remainingDue, Math.round(collectedTotal / (1 + DIRECT_LOAN_REPAY_FEE_RATE)));
        }
      } else if (Number.isFinite(amountParam) && amountParam >= 1000) {
        payAmount = Math.min(remainingDue, Math.round(amountParam));
      }

      const operatorFee = Math.round(payAmount * DIRECT_LOAN_REPAY_FEE_RATE);
      const settled = await settleLoanDirectPayment(
        loan.id,
        userId,
        payAmount,
        operatorFee,
        phoneParam,
        transId,
      );
      return NextResponse.json({
        status: "SUCCESSFUL",
        fullyRepaid: settled.fullyRepaid,
        paidAmount: settled.actualPaid,
        remainingAfter: settled.remainingAfter,
      });
    }
    if (normalizedStatus === "FAILED" || normalizedStatus === "EXPIRED") {
      return NextResponse.json({ status: normalizedStatus });
    }
    return NextResponse.json({ status: "PENDING" });
  } catch {
    return NextResponse.json({ status: "PENDING" });
  }
}

