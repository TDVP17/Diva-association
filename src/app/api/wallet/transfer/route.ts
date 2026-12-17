import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { verifyWalletPin } from "@/lib/wallet-pin";
import {
  debitWalletTx,
  creditWalletTx,
  InsufficientWalletBalanceError,
} from "@/lib/wallet-ledger";
import { scheduleInAppNotifications } from "@/lib/notifications/dispatch";
import { sendEmailSafe } from "@/lib/email/resend";
import { renderBrandedEmailHtml } from "@/lib/email/template";
import { formatXAF } from "@/lib/format-currency";
import { logAudit } from "@/lib/audit";
import { getWalletFlexibleUsageNote } from "@/lib/wallet-credit-notice";

const transferSchema = z.object({
  recipientCode: z.string().min(3, "Veuillez saisir le code personnel du destinataire.").max(64),
  amount: z
    .number()
    .int("Le montant doit être un nombre entier.")
    .min(100, "Le montant minimum d'un transfert est de 100 FCFA.")
    .max(50_000_000, "Montant de transfert trop élevé."),
  pin: z.string().optional(),
  note: z.string().trim().max(120).optional(),
});

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
  const userId = session.user.id;

  const body = await request.json().catch(() => null);
  const parsed = transferSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Données de transfert invalides." },
      { status: 400 },
    );
  }

  const normalizedCode = parsed.data.recipientCode.trim().toUpperCase();
  const { amount, pin, note } = parsed.data;

  const sender = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      memberCode: true,
      isBanned: true,
      preferredLang: true,
      walletBalance: true,
      walletPinHash: true,
      walletPinFailedAttempts: true,
      walletPinLockedUntil: true,
    },
  });

  if (!sender || sender.isBanned) {
    return NextResponse.json(
      { error: "Votre compte n'est pas autorisé à effectuer un transfert." },
      { status: 403 },
    );
  }

  // Verify PIN if user has configured one
  if (sender.walletPinHash) {
    if (!pin || !/^\d{4}$/.test(pin)) {
      return NextResponse.json(
        { error: "Veuillez saisir votre code PIN à 4 chiffres pour valider le transfert." },
        { status: 400 },
      );
    }

    if (sender.walletPinLockedUntil && sender.walletPinLockedUntil.getTime() > Date.now()) {
      const minsLeft = Math.ceil((sender.walletPinLockedUntil.getTime() - Date.now()) / 60000);
      return NextResponse.json(
        {
          error: `Trop de tentatives de code PIN incorrectes. Transferts verrouillés pendant encore ${minsLeft} minute(s).`,
        },
        { status: 429 },
      );
    }

    if (!verifyWalletPin(pin, sender.walletPinHash)) {
      const nextAttempts = (sender.walletPinFailedAttempts ?? 0) + 1;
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

    if ((sender.walletPinFailedAttempts ?? 0) > 0 || sender.walletPinLockedUntil) {
      await prisma.user.update({
        where: { id: userId },
        data: { walletPinFailedAttempts: 0, walletPinLockedUntil: null },
      });
    }
  }

  const recipient = await prisma.user.findFirst({
    where: {
      memberCode: { equals: normalizedCode, mode: "insensitive" },
    },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      memberCode: true,
      isBanned: true,
      preferredLang: true,
    },
  });

  if (!recipient) {
    return NextResponse.json(
      { error: `Aucun membre trouvé avec le code « ${normalizedCode} ».` },
      { status: 404 },
    );
  }

  if (recipient.isBanned) {
    return NextResponse.json(
      { error: "Le compte destinataire n'est pas actif." },
      { status: 400 },
    );
  }

  if (recipient.id === sender.id) {
    return NextResponse.json(
      { error: "Vous ne pouvez pas effectuer un transfert vers votre propre portefeuille." },
      { status: 400 },
    );
  }

  if (Number(sender.walletBalance) < amount) {
    return NextResponse.json(
      {
        error: `Solde insuffisant (${formatXAF(Number(sender.walletBalance))}) pour transférer ${formatXAF(amount)}.`,
      },
      { status: 400 },
    );
  }

  let result: {
    debit: Awaited<ReturnType<typeof debitWalletTx>>;
    credit: Awaited<ReturnType<typeof creditWalletTx>>;
  };

  try {
    result = await prisma.$transaction(async (tx) => {
      const cleanNote = note?.trim() ? note.trim() : null;
      const outDesc = `Transfert envoyé à ${recipient.name} (${recipient.memberCode})${cleanNote ? ` — ${cleanNote}` : ""}`;
      const debit = await debitWalletTx(tx, {
        userId: sender.id,
        amount,
        fee: 0,
        type: "TRANSFER_OUT",
        description: outDesc,
        metadata: {
          recipientId: recipient.id,
          recipientName: recipient.name,
          recipientCode: recipient.memberCode,
          recipientPhone: recipient.phone || null,
          phone: recipient.phone || null,
          note: cleanNote,
        },
      });

      const inDesc = `Transfert reçu de ${sender.name} (${sender.memberCode})${cleanNote ? ` — ${cleanNote}` : ""}`;
      const credit = await creditWalletTx(tx, {
        userId: recipient.id,
        amount,
        fee: 0,
        type: "TRANSFER_IN",
        description: inDesc,
        metadata: {
          senderId: sender.id,
          senderName: sender.name,
          senderCode: sender.memberCode,
          senderPhone: sender.phone || null,
          phone: sender.phone || null,
          outReference: debit.reference,
          note: cleanNote,
        },
      });

      return { debit, credit };
    });
  } catch (err) {
    if (err instanceof InsufficientWalletBalanceError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("[api/wallet/transfer POST] transaction error:", err);
    return NextResponse.json(
      { error: "Erreur lors de l'exécution du transfert." },
      { status: 500 },
    );
  }

  const senderLang = sender.preferredLang === "en" ? "en" : "fr";
  const recipientLang = recipient.preferredLang === "en" ? "en" : "fr";

  const senderNotifMsg =
    senderLang === "en"
      ? `Transfer of ${formatXAF(amount)} sent to ${recipient.name} (${recipient.memberCode}). New balance: ${formatXAF(result.debit.balanceAfter)}.`
      : `Transfert de ${formatXAF(amount)} effectué vers ${recipient.name} (${recipient.memberCode}). Nouveau solde : ${formatXAF(result.debit.balanceAfter)}.`;

  const recipientHint = getWalletFlexibleUsageNote(recipientLang);
  const recipientNotifMsg =
    recipientLang === "en"
      ? `You received a wallet transfer of ${formatXAF(amount)} from ${sender.name} (${sender.memberCode}). New balance: ${formatXAF(result.credit.balanceAfter)}. ${recipientHint}`
      : `Vous avez reçu un transfert d'argent de ${formatXAF(amount)} de la part de ${sender.name} (${sender.memberCode}). Nouveau solde : ${formatXAF(result.credit.balanceAfter)}. ${recipientHint}`;

  await scheduleInAppNotifications({
    type: "PAYMENT_SUCCESS",
    recipients: [
      { userId: sender.id, message: senderNotifMsg, actionUrl: "/wallet" },
      { userId: recipient.id, message: recipientNotifMsg, actionUrl: "/wallet" },
    ],
  }).catch(() => {});

  if (sender.email) {
    const title =
      senderLang === "en"
        ? `Wallet transfer sent (${formatXAF(amount)})`
        : `Transfert effectué (${formatXAF(amount)})`;
    const bodyText =
      senderLang === "en"
        ? `Hello, ${sender.name} 👋\n\nYou sent a transfer of ${formatXAF(amount)} to ${recipient.name} (${recipient.memberCode}).\nReference: ${result.debit.reference}\nYour new wallet balance is: ${formatXAF(result.debit.balanceAfter)}.`
        : `Salut, ${sender.name} 👋\n\nVous avez effectué un transfert de ${formatXAF(amount)} à ${recipient.name} (${recipient.memberCode}).\nRéférence : ${result.debit.reference}\nVotre nouveau solde est de : ${formatXAF(result.debit.balanceAfter)}.`;
    const html = renderBrandedEmailHtml({
      title,
      bodyText,
      actionUrl: "/wallet",
      actionLabel: senderLang === "en" ? "View my wallet" : "Voir mon portefeuille",
      recipientName: sender.name,
      lang: senderLang,
    });
    await sendEmailSafe(sender.email, title, html).catch(() => {});
  }

  if (recipient.email) {
    const title =
      recipientLang === "en"
        ? `Wallet transfer received (+${formatXAF(amount)})`
        : `Transfert reçu (+${formatXAF(amount)})`;
    const bodyText =
      recipientLang === "en"
        ? `Hello, ${recipient.name} 👋\n\nYou received a transfer of ${formatXAF(amount)} from ${sender.name} (${sender.memberCode}).\nReference: ${result.credit.reference}\nYour new wallet balance is: ${formatXAF(result.credit.balanceAfter)}.\n\n${recipientHint}`
        : `Salut, ${recipient.name} 👋\n\nVous avez reçu un transfert d'argent de ${formatXAF(amount)} de la part de ${sender.name} (${sender.memberCode}).\nRéférence : ${result.credit.reference}\nVotre nouveau solde est de : ${formatXAF(result.credit.balanceAfter)}.\n\n${recipientHint}`;
    const html = renderBrandedEmailHtml({
      title,
      bodyText,
      actionUrl: "/wallet",
      actionLabel: recipientLang === "en" ? "View my wallet" : "Voir mon portefeuille",
      recipientName: recipient.name,
      lang: recipientLang,
    });
    await sendEmailSafe(recipient.email, title, html).catch(() => {});
  }

  await logAudit({
    actorId: sender.id,
    actorRole: session.user.role,
    action: "wallet_transfer",
    targetType: "WalletTransaction",
    targetId: result.debit.transactionId,
    metadata: {
      amount,
      recipientId: recipient.id,
      recipientCode: recipient.memberCode,
      outReference: result.debit.reference,
      inReference: result.credit.reference,
      senderBalanceAfter: result.debit.balanceAfter,
      recipientBalanceAfter: result.credit.balanceAfter,
    },
    request,
  }).catch(() => {});

  return NextResponse.json({
    ok: true,
    reference: result.debit.reference,
    amount,
    newBalance: result.debit.balanceAfter,
    recipient: {
      id: recipient.id,
      name: recipient.name,
      memberCode: recipient.memberCode,
      phone: recipient.phone || null,
    },
    message: `Transfert de ${formatXAF(amount)} envoyé à ${recipient.name} avec succès !`,
  });
}
