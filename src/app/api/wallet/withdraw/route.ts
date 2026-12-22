import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import {
  AUTO_WITHDRAWAL_LIMIT_XAF,
  verifyWalletPin,
  getWithdrawalLockStatus,
} from "@/lib/wallet-pin";
import {
  debitWalletTx,
  creditWalletTx,
  InsufficientWalletBalanceError,
} from "@/lib/wallet-ledger";
import { sendPayout, FapshiPayoutError } from "@/lib/fapshi-payout";
import {
  reconcilePendingFapshiWithdrawals,
  settleOrRefundFapshiWithdrawal,
} from "@/lib/wallet-withdrawal-reconcile";
import { fapshiMediumFor } from "@/lib/mobile-money-provider";
import { scheduleInAppNotifications } from "@/lib/notifications/dispatch";
import { sendEmailSafe } from "@/lib/email/resend";
import { renderBrandedEmailHtml } from "@/lib/email/template";
import { formatXAF } from "@/lib/format-currency";
import { logAudit } from "@/lib/audit";
import { getEffectiveWithdrawalLimits } from "@/lib/withdrawal-limits";
import { checkFinancialServiceAvailability } from "@/lib/financial-service-control";
import { isUserWalletWithdrawalBlocked } from "@/lib/wallet-withdrawal-blocks";

const withdrawSchema = z.object({
  amount: z.number().int().min(100, "Montant de retrait invalide.").max(50_000_000),
  paymentMethodId: z.string().min(1, "Veuillez choisir un numéro de retrait validé."),
  pin: z.string().regex(/^\d{4}$/, "Veuillez saisir votre code PIN à 4 chiffres."),
});

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  const url = new URL(request.url);
  const checkWithdrawalId = url.searchParams.get("withdrawalId")?.trim();
  const checkTransId = url.searchParams.get("transId")?.trim();

  if (checkWithdrawalId || checkTransId) {
    await settleOrRefundFapshiWithdrawal({
      withdrawalId: checkWithdrawalId || undefined,
      transId: checkTransId || undefined,
    }).catch(() => {});
  } else {
    await reconcilePendingFapshiWithdrawals({ userId: session.user.id }).catch(() => {});
  }

  const [userRow, withdrawals] = await Promise.all([
    prisma.user.findUnique({
      where: { id: session.user.id },
      select: { walletBalance: true },
    }),
    prisma.walletWithdrawal.findMany({
      where: { userId: session.user.id },
      orderBy: { createdAt: "desc" },
      take: 30,
    }),
  ]);

  return NextResponse.json({
    walletBalance: Number(userRow?.walletBalance || 0),
    withdrawals: withdrawals.map((w) => ({
      id: w.id,
      amount: Number(w.amount),
      phone: w.phone,
      provider: w.provider,
      accountName: w.accountName,
      status: w.status,
      requiresAdminApproval: w.requiresAdminApproval,
      fapshiTransId: w.fapshiTransId,
      rejectionReason: w.rejectionReason,
      createdAt: w.createdAt.toISOString(),
    })),
  });
}

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
  const userId = session.user.id;

  const body = await request.json().catch(() => null);
  const parsed = withdrawSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Données de retrait invalides." },
      { status: 400 },
    );
  }
  const { amount, paymentMethodId, pin } = parsed.data;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      isBanned: true,
      walletBalance: true,
      walletPinHash: true,
      walletPinFailedAttempts: true,
      walletPinLockedUntil: true,
      phoneChangedAt: true,
    },
  });

  if (!user || user.isBanned) {
    return NextResponse.json({ error: "Votre compte n'est pas autorisé à effectuer un retrait." }, { status: 403 });
  }

  const walletBlock = await isUserWalletWithdrawalBlocked(userId);
  if (walletBlock) {
    return NextResponse.json(
      {
        error: `Les retraits de votre portefeuille sont temporairement bloqués par l'administrateur DIVA Asso${walletBlock.reason ? ` : ${walletBlock.reason}` : "."}`,
      },
      { status: 403 },
    );
  }

  // 1. Check 4-digit PIN (2FA Anti-piratage + brute-force lockout after 5 wrong attempts)
  if (!user.walletPinHash) {
    return NextResponse.json(
      { error: "Veuillez d'abord configurer votre code PIN de retrait à 4 chiffres." },
      { status: 403 },
    );
  }
  if (user.walletPinLockedUntil && user.walletPinLockedUntil.getTime() > Date.now()) {
    const minsLeft = Math.ceil((user.walletPinLockedUntil.getTime() - Date.now()) / 60000);
    return NextResponse.json(
      {
        error: `Trop de tentatives de code PIN incorrectes. Par sécurité, les retraits sont verrouillés pendant encore ${minsLeft} minute(s).`,
      },
      { status: 429 },
    );
  }
  if (!verifyWalletPin(pin, user.walletPinHash)) {
    const nextAttempts = (user.walletPinFailedAttempts ?? 0) + 1;
    const shouldLock = nextAttempts >= 5;
    await prisma.user.update({
      where: { id: userId },
      data: {
        walletPinFailedAttempts: shouldLock ? 0 : nextAttempts,
        walletPinLockedUntil: shouldLock ? new Date(Date.now() + 30 * 60 * 1000) : null,
      },
    });
    return NextResponse.json(
      {
        error: shouldLock
          ? "Code PIN incorrect (5 tentatives). Par sécurité, votre PIN est verrouillé pendant 30 minutes."
          : `Code PIN incorrect (${nextAttempts}/5 tentatives). Veuillez réessayer.`,
      },
      { status: 403 },
    );
  }
  if ((user.walletPinFailedAttempts ?? 0) > 0 || user.walletPinLockedUntil) {
    await prisma.user.update({
      where: { id: userId },
      data: { walletPinFailedAttempts: 0, walletPinLockedUntil: null },
    });
  }

  // 2. Check 48-hour withdrawal lock after phone change
  const lockStatus = getWithdrawalLockStatus(user.phoneChangedAt);
  if (lockStatus.isLocked) {
    return NextResponse.json(
      {
        error: `Sécurité anti-piratage : les retraits sont verrouillés pendant encore ${lockStatus.remainingHours} heure(s) suite à un changement récent de numéro de téléphone.`,
      },
      { status: 423 },
    );
  }

  // 3. Verify KYC / Whitelist: withdrawal method MUST be APPROVED by DIVA Asso
  const method = await prisma.savedPaymentMethod.findFirst({
    where: { id: paymentMethodId, userId },
  });
  if (!method) {
    return NextResponse.json({ error: "Numéro de retrait introuvable." }, { status: 404 });
  }
  if (method.status !== "APPROVED" || !method.accountName?.trim()) {
    return NextResponse.json(
      {
        error:
          "Ce numéro de retrait n'a pas encore été enregistré avec un nom et validé par DIVA Asso. Aucun retrait n'est possible tant qu'il n'est pas validé.",
      },
      { status: 403 },
    );
  }

  // 3B. Enforce Centralized Financial Service Availability Control (Cash-Out)
  const serviceCheck = await checkFinancialServiceAvailability({
    provider: method.provider,
    direction: "OUT",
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

  // 3C. Enforce Global Min / Per-User Max withdrawal limits + strict positive wallet balance
  const limits = await getEffectiveWithdrawalLimits(userId);
  if (amount < limits.minAmount) {
    return NextResponse.json(
      { error: `Le montant minimum de retrait est de ${formatXAF(limits.minAmount)}.` },
      { status: 400 },
    );
  }
  if (amount > limits.maxAmount) {
    return NextResponse.json(
      { error: `Le montant maximum autorisé pour vos retraits est de ${formatXAF(limits.maxAmount)}.` },
      { status: 400 },
    );
  }

  const currentWalletBal = Number(user.walletBalance || 0);
  if (currentWalletBal <= 0 || amount > currentWalletBal) {
    return NextResponse.json(
      {
        error: `Solde insuffisant dans votre Portefeuille DIVA Asso (${formatXAF(currentWalletBal)} disponible). Vous ne pouvez retirer que l'argent réellement disponible dans votre portefeuille.`,
      },
      { status: 400 },
    );
  }

  const accountName = (method.accountName || user.name).trim();
  const threshold = limits.withdrawalApprovalThreshold ?? 50_000;
  const requiresAdminApproval = amount >= threshold;
  const hasFapshiPayout = Boolean(
    process.env.FAPSHI_PAYOUT_API_USER && process.env.FAPSHI_PAYOUT_API_KEY,
  );

  // 4. Atomic debit + create WalletWithdrawal
  let withdrawal;
  let balanceAfter = 0;
  let debitTransactionId = "";

  try {
    const result = await prisma.$transaction(async (tx) => {
      const debit = await debitWalletTx(tx, {
        userId,
        amount,
        fee: 0, // 0% fees for the member per Cahier des Charges
        status: !requiresAdminApproval && hasFapshiPayout ? "PENDING" : "COMPLETED",
        type: "WITHDRAWAL",
        description: requiresAdminApproval
          ? `Demande de retrait vers ${method.provider} ${method.phone} (en attente validation Admin)`
          : `Retrait automatique vers ${method.provider} ${method.phone} (0% frais)`,
        metadata: {
          phone: method.phone,
          provider: method.provider,
          accountName,
          requiresAdminApproval,
        },
      });

      const created = await tx.walletWithdrawal.create({
        data: {
          userId,
          amount,
          phone: method.phone,
          provider: method.provider,
          accountName,
          status: requiresAdminApproval ? "PENDING_ADMIN" : "AUTO_PROCESSED",
          requiresAdminApproval,
        },
      });

      return { created, balanceAfter: debit.balanceAfter, debitTransactionId: debit.transactionId };
    });

    withdrawal = result.created;
    balanceAfter = result.balanceAfter;
    debitTransactionId = result.debitTransactionId;
  } catch (err) {
    if (err instanceof InsufficientWalletBalanceError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("[api/wallet/withdraw POST] debit error:", err);
    return NextResponse.json({ error: "Erreur lors de l'initiation du retrait." }, { status: 500 });
  }

  // 5A. >= 50,000 FCFA -> Notify admins for manual approval
  if (requiresAdminApproval) {
    const admins = await prisma.user.findMany({
      where: { role: { in: ["ADMIN", "PRESIDENT"] }, isBanned: false },
      select: { id: true },
    });
    if (admins.length > 0) {
      await scheduleInAppNotifications({
        type: "WITHDRAWAL_PENDING_ADMIN",
        recipients: admins.map((a) => ({
          userId: a.id,
          message: `Demande de retrait importante : ${user.name} demande ${formatXAF(amount)} vers ${method.provider} ${method.phone} (${accountName}). Validation requise.`,
          actionUrl: "/admin/withdrawals",
        })),
      }).catch(() => {});
    }

    // Notify the member that their withdrawal request was submitted
    const userLang = (user as { preferredLang?: string }).preferredLang || "fr";
    const userPendingMsg =
      userLang === "en"
        ? `Your withdrawal request of ${formatXAF(amount)} to ${method.provider} ${method.phone} has been submitted to DIVA Asso admin for validation.`
        : `Votre demande de retrait de ${formatXAF(amount)} vers ${method.provider} ${method.phone} a bien été enregistrée et est en attente de validation par l'administration.`;

    await scheduleInAppNotifications({
      type: "ADMIN_BROADCAST",
      recipients: [
        {
          userId,
          message: userPendingMsg,
          actionUrl: "/wallet",
        },
      ],
    }).catch(() => {});

    if (user.email) {
      const pendingTitle =
        userLang === "en"
          ? `Withdrawal request submitted (${formatXAF(amount)})`
          : `Demande de retrait enregistrée (${formatXAF(amount)})`;
      const pendingEmailBody =
        userLang === "en"
          ? `Hello, ${user.name} 👋\n\nYour withdrawal request of ${formatXAF(amount)} to your ${method.provider} account ${method.phone} has been submitted and is awaiting administrator validation.\nNew wallet balance: ${formatXAF(balanceAfter)}.`
          : `Salut, ${user.name} 👋\n\nVotre demande de retrait de ${formatXAF(amount)} vers votre compte ${method.provider} ${method.phone} a bien été enregistrée et est en attente de validation.\nNouveau solde : ${formatXAF(balanceAfter)}.`;
      const pendingHtml = renderBrandedEmailHtml({
        title: pendingTitle,
        bodyText: pendingEmailBody,
        actionUrl: "/wallet",
        actionLabel: userLang === "en" ? "View my wallet" : "Voir mon portefeuille",
        recipientName: user.name,
        lang: userLang === "en" ? "en" : "fr",
      });
      await sendEmailSafe(user.email, pendingTitle, pendingHtml).catch(() => {});
    }

    await logAudit({
      actorId: userId,
      actorRole: session.user.role,
      action: "wallet_withdrawal_pending_admin",
      targetType: "WalletWithdrawal",
      targetId: withdrawal.id,
      metadata: { amount, phone: method.phone, provider: method.provider },
      request,
    });

    return NextResponse.json({
      ok: true,
      withdrawalId: withdrawal.id,
      status: "PENDING_ADMIN",
      requiresAdminApproval: true,
      newBalance: balanceAfter,
      message: `Votre demande de retrait de ${formatXAF(amount)} (≥ ${formatXAF(threshold)}) a été transmise à l'administrateur DIVA Asso pour validation sécurisée.`,
    });
  }

  // 5B. < 50,000 FCFA -> Instant automated Fapshi payout
  let fapshiTransId: string;
  if (hasFapshiPayout) {
    try {
      const payoutRes = await sendPayout({
        amount: Math.round(amount),
        phone: method.phone,
        medium: fapshiMediumFor(method.provider),
        name: accountName,
        externalId: `wdr-${withdrawal.id}`,
        message: `Retrait Portefeuille DIVA Asso - ${accountName}`,
      });
      fapshiTransId = payoutRes.transId;
    } catch (err) {
      // Automatic rollback/refund so user NEVER loses funds on Fapshi failure
      await prisma.$transaction(async (tx) => {
        await tx.walletWithdrawal.update({
          where: { id: withdrawal.id },
          data: {
            status: "FAILED",
            reversedAt: new Date(),
            rejectionReason:
              err instanceof FapshiPayoutError
                ? err.message
                : "Échec du transfert Fapshi Payout",
          },
        });
        if (debitTransactionId) {
          await tx.walletTransaction.update({
            where: { id: debitTransactionId },
            data: { status: "FAILED" },
          });
        }
        await creditWalletTx(tx, {
          userId,
          amount,
          type: "REFUND",
          reference: `REF-WDR-${withdrawal.id.slice(-12).toUpperCase()}`,
          description: `Remboursement automatique suite à l'échec du retrait ${method.phone}`,
          metadata: { withdrawalId: withdrawal.id },
        });
      });

      return NextResponse.json(
        {
          error:
            err instanceof FapshiPayoutError
              ? `Virement impossible (${err.message}). Votre solde portefeuille a été recrédité instantanément.`
              : "Le transfert opérateur a échoué. Votre solde portefeuille a été intégralement restitué.",
        },
        { status: 502 },
      );
    }

    await prisma.$transaction([
      prisma.walletWithdrawal.update({
        where: { id: withdrawal.id },
        data: {
          status: "AUTO_PROCESSED",
          fapshiTransId,
        },
      }),
      ...(debitTransactionId
        ? [
            prisma.walletTransaction.update({
              where: { id: debitTransactionId },
              data: { fapshiTxRef: fapshiTransId },
            }),
          ]
        : []),
    ]);

    // Fapshi /payout responds synchronously before MTN/Orange settles (usually 1-2 mins later).
    // Pause briefly and check live status: if Fapshi already failed, refund immediately!
    await new Promise((r) => setTimeout(r, 1500));
    const liveRes = await settleOrRefundFapshiWithdrawal({
      withdrawalId: withdrawal.id,
      transId: fapshiTransId,
    });

    if (liveRes.status === "FAILED" || liveRes.status === "EXPIRED") {
      return NextResponse.json(
        {
          error: `Le virement opérateur a échoué (${liveRes.reason || "Fapshi"}). Les ${formatXAF(amount)} ont été automatiquement recrédités sur votre Portefeuille.`,
          refunded: true,
          newBalance: liveRes.newBalance ?? balanceAfter + amount,
        },
        { status: 502 },
      );
    }

    if (liveRes.status === "COMPLETED") {
      return NextResponse.json({
        ok: true,
        withdrawalId: withdrawal.id,
        status: "COMPLETED",
        requiresAdminApproval: false,
        fapshiTransId,
        newBalance: balanceAfter,
        message: `Retrait automatique de ${formatXAF(amount)} effectué avec succès vers ${method.provider} ${method.phone} (0 % de frais) !`,
      });
    }

    await logAudit({
      actorId: userId,
      actorRole: session.user.role,
      action: "wallet_withdrawal_auto_initiated",
      targetType: "WalletWithdrawal",
      targetId: withdrawal.id,
      metadata: { amount, phone: method.phone, provider: method.provider, fapshiTransId },
      request,
    });

    return NextResponse.json({
      ok: true,
      withdrawalId: withdrawal.id,
      status: "AUTO_PROCESSED",
      pendingConfirmation: true,
      requiresAdminApproval: false,
      fapshiTransId,
      newBalance: balanceAfter,
      message: `Transfert de ${formatXAF(amount)} envoyé vers ${method.provider} ${method.phone}. Confirmation opérateur en cours (remboursement automatique en cas d'échec)...`,
    });
  } else {
    fapshiTransId = `AUTO-LOCAL-${withdrawal.id.slice(-8).toUpperCase()}`;
  }

  await prisma.walletWithdrawal.update({
    where: { id: withdrawal.id },
    data: {
      status: "COMPLETED",
      fapshiTransId,
    },
  });

  // Notify member that their automated withdrawal was completed
  const userLang = (user as { preferredLang?: string }).preferredLang || "fr";
  const userCompletedMsg =
    userLang === "en"
      ? `Your withdrawal of ${formatXAF(amount)} has been sent successfully to your ${method.provider} account ${method.phone} (0% fees). New wallet balance: ${formatXAF(balanceAfter)}.`
      : `Votre retrait de ${formatXAF(amount)} a été transféré avec succès vers votre compte ${method.provider} ${method.phone} (0 % de frais). Nouveau solde : ${formatXAF(balanceAfter)}.`;

  await scheduleInAppNotifications({
    type: "ADMIN_BROADCAST",
    recipients: [
      {
        userId,
        message: userCompletedMsg,
        actionUrl: "/wallet",
      },
    ],
  }).catch(() => {});

  if (user.email) {
    const emailTitle =
      userLang === "en"
        ? `Withdrawal completed (${formatXAF(amount)})`
        : `Retrait effectué avec succès (${formatXAF(amount)})`;
    const html = renderBrandedEmailHtml({
      title: emailTitle,
      bodyText: userCompletedMsg,
      actionUrl: "/wallet",
      actionLabel: userLang === "en" ? "View my wallet" : "Voir mon portefeuille",
      recipientName: user.name,
      lang: userLang === "en" ? "en" : "fr",
    });
    await sendEmailSafe(user.email, emailTitle, html).catch(() => {});
  }

  await logAudit({
    actorId: userId,
    actorRole: session.user.role,
    action: "wallet_withdrawal_auto_completed",
    targetType: "WalletWithdrawal",
    targetId: withdrawal.id,
    metadata: { amount, phone: method.phone, provider: method.provider, fapshiTransId },
    request,
  });

  return NextResponse.json({
    ok: true,
    withdrawalId: withdrawal.id,
    status: "COMPLETED",
    requiresAdminApproval: false,
    fapshiTransId,
    newBalance: balanceAfter,
    message: `Retrait automatique de ${formatXAF(amount)} effectué avec succès vers ${method.provider} ${method.phone} (0 % de frais) !`,
  });
}
