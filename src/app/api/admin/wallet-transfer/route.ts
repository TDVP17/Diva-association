import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/require-admin";
import {
  creditWalletTx,
  debitWalletTx,
  InsufficientWalletBalanceError,
} from "@/lib/wallet-ledger";
import { scheduleInAppNotifications } from "@/lib/notifications/dispatch";
import { sendEmailSafe } from "@/lib/email/resend";
import { renderBrandedEmailHtml } from "@/lib/email/template";
import { formatXAF } from "@/lib/format-currency";
import { logAudit } from "@/lib/audit";
import { getWalletFlexibleUsageNote } from "@/lib/wallet-credit-notice";

const adminTransferSchema = z.object({
  fromUserId: z.string().min(1, "Veuillez sélectionner le membre source."),
  toUserId: z.string().min(1, "Veuillez sélectionner le membre destinataire."),
  amount: z
    .number()
    .int("Le montant doit être un nombre entier.")
    .min(100, "Le montant minimum d'un transfert est de 100 FCFA.")
    .max(50_000_000, "Montant de transfert trop élevé."),
  reason: z.string().trim().max(250).optional(),
});

/** Lists members + current wallet balances for the Admin Transfer modal. */
export async function GET() {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const users = await prisma.user.findMany({
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      memberCode: true,
      walletBalance: true,
    },
    orderBy: [{ name: "asc" }],
  });

  return NextResponse.json({
    users: users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      phone: u.phone,
      memberCode: u.memberCode,
      walletBalance: Number(u.walletBalance ?? 0),
    })),
  });
}

/** Atomically transfers funds from User A's wallet to User B's wallet (Admin-initiated). */
export async function POST(request: Request) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = await request.json().catch(() => null);
  const parsed = adminTransferSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Données de transfert invalides." },
      { status: 400 },
    );
  }

  const { fromUserId, toUserId, amount, reason } = parsed.data;
  if (fromUserId === toUserId) {
    return NextResponse.json(
      { error: "Le membre source et le destinataire doivent être différents." },
      { status: 400 },
    );
  }

  const [fromUser, toUser] = await Promise.all([
    prisma.user.findUnique({
      where: { id: fromUserId },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        memberCode: true,
        preferredLang: true,
      },
    }),
    prisma.user.findUnique({
      where: { id: toUserId },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        memberCode: true,
        preferredLang: true,
      },
    }),
  ]);

  if (!fromUser || !toUser) {
    return NextResponse.json(
      { error: "Membre source ou destinataire introuvable." },
      { status: 404 },
    );
  }

  const cleanReason = reason?.trim() || null;

  let result: {
    debit: Awaited<ReturnType<typeof debitWalletTx>>;
    credit: Awaited<ReturnType<typeof creditWalletTx>>;
  };

  try {
    result = await prisma.$transaction(async (tx) => {
      const debit = await debitWalletTx(tx, {
        userId: fromUser.id,
        amount,
        fee: 0,
        type: "TRANSFER_OUT",
        description: `Transfert administrateur vers ${toUser.name}${toUser.memberCode ? ` (${toUser.memberCode})` : ""}${cleanReason ? ` · ${cleanReason}` : ""}`,
        metadata: {
          adminTransfer: true,
          adminId: admin.user.id,
          recipientId: toUser.id,
          recipientName: toUser.name,
          recipientCode: toUser.memberCode,
          recipientPhone: toUser.phone,
          reason: cleanReason,
        },
      });

      const credit = await creditWalletTx(tx, {
        userId: toUser.id,
        amount,
        fee: 0,
        type: "TRANSFER_IN",
        description: `Transfert administrateur reçu de ${fromUser.name}${fromUser.memberCode ? ` (${fromUser.memberCode})` : ""}${cleanReason ? ` · ${cleanReason}` : ""}`,
        metadata: {
          adminTransfer: true,
          adminId: admin.user.id,
          senderId: fromUser.id,
          senderName: fromUser.name,
          senderCode: fromUser.memberCode,
          senderPhone: fromUser.phone,
          reason: cleanReason,
        },
      });

      return { debit, credit };
    });
  } catch (err) {
    if (err instanceof InsufficientWalletBalanceError) {
      return NextResponse.json(
        { error: err.message },
        { status: 400 },
      );
    }
    console.error("[admin/wallet-transfer POST] error:", err);
    return NextResponse.json(
      { error: "Erreur lors du transfert administrateur." },
      { status: 500 },
    );
  }

  await logAudit({
    actorId: admin.user.id,
    actorRole: admin.user.role,
    action: "admin_wallet_user_to_user_transfer",
    targetType: "User",
    targetId: fromUser.id,
    metadata: {
      fromUserId: fromUser.id,
      toUserId: toUser.id,
      amount,
      reason: cleanReason,
      debitRef: result.debit.reference,
      creditRef: result.credit.reference,
      fromBalanceAfter: result.debit.balanceAfter,
      toBalanceAfter: result.credit.balanceAfter,
    },
    request,
  });

  const fromLang = fromUser.preferredLang === "en" ? "en" : "fr";
  const toLang = toUser.preferredLang === "en" ? "en" : "fr";
  const toHint = getWalletFlexibleUsageNote(toLang);

  const fromMsg =
    fromLang === "en"
      ? `An administrator transferred ${formatXAF(amount)} from your Wallet to ${toUser.name}${cleanReason ? ` (${cleanReason})` : ""}. New balance: ${formatXAF(result.debit.balanceAfter)}.`
      : `L'administrateur a transféré ${formatXAF(amount)} de votre Portefeuille vers ${toUser.name}${cleanReason ? ` (${cleanReason})` : ""}. Nouveau solde : ${formatXAF(result.debit.balanceAfter)}.`;

  const toMsg =
    toLang === "en"
      ? `You received ${formatXAF(amount)} in your Wallet via an administrator transfer from ${fromUser.name}${cleanReason ? ` (${cleanReason})` : ""}. New balance: ${formatXAF(result.credit.balanceAfter)}. ${toHint}`
      : `Vous avez reçu ${formatXAF(amount)} sur votre Portefeuille suite à un transfert administrateur depuis ${fromUser.name}${cleanReason ? ` (${cleanReason})` : ""}. Nouveau solde : ${formatXAF(result.credit.balanceAfter)}. ${toHint}`;

  await scheduleInAppNotifications({
    type: "PAYMENT_SUCCESS",
    recipients: [
      { userId: fromUser.id, message: fromMsg, actionUrl: "/wallet" },
      { userId: toUser.id, message: toMsg, actionUrl: "/wallet" },
    ],
  }).catch(() => {});

  if (fromUser.email) {
    const title =
      fromLang === "en"
        ? `Wallet transfer executed (-${formatXAF(amount)})`
        : `Transfert administrateur effectué (-${formatXAF(amount)})`;
    const bodyText =
      fromLang === "en"
        ? `Hello, ${fromUser.name} 👋\n\nAn administrator executed a transfer of ${formatXAF(amount)} from your DIVA Asso Wallet to ${toUser.name}.\nReference: ${result.debit.reference}${cleanReason ? `\nReason: ${cleanReason}` : ""}\nNew wallet balance: ${formatXAF(result.debit.balanceAfter)}.`
        : `Salut, ${fromUser.name} 👋\n\nL'administrateur DIVA Asso a effectué un transfert de ${formatXAF(amount)} depuis votre Portefeuille vers ${toUser.name}.\nRéférence : ${result.debit.reference}${cleanReason ? `\nMotif : ${cleanReason}` : ""}\nVotre nouveau solde est de : ${formatXAF(result.debit.balanceAfter)}.`;
    const html = renderBrandedEmailHtml({
      title,
      bodyText,
      actionUrl: "/wallet",
      actionLabel: fromLang === "en" ? "View my Wallet" : "Voir mon Portefeuille",
      recipientName: fromUser.name,
      lang: fromLang,
    });
    await sendEmailSafe(fromUser.email, title, html).catch(() => {});
  }

  if (toUser.email) {
    const title =
      toLang === "en"
        ? `Wallet credited (+${formatXAF(amount)})`
        : `Transfert reçu sur votre Portefeuille (+${formatXAF(amount)})`;
    const bodyText =
      toLang === "en"
        ? `Hello, ${toUser.name} 👋\n\nYou received ${formatXAF(amount)} in your DIVA Asso Wallet via an administrator transfer from ${fromUser.name}.\nReference: ${result.credit.reference}${cleanReason ? `\nReason: ${cleanReason}` : ""}\nNew wallet balance: ${formatXAF(result.credit.balanceAfter)}.\n\n${toHint}`
        : `Salut, ${toUser.name} 👋\n\nVous avez reçu ${formatXAF(amount)} dans votre Portefeuille DIVA Asso suite à un transfert administrateur depuis le compte de ${fromUser.name}.\nRéférence : ${result.credit.reference}${cleanReason ? `\nMotif : ${cleanReason}` : ""}\nVotre nouveau solde est de : ${formatXAF(result.credit.balanceAfter)}.\n\n${toHint}`;
    const html = renderBrandedEmailHtml({
      title,
      bodyText,
      actionUrl: "/wallet",
      actionLabel: toLang === "en" ? "View my Wallet" : "Voir mon Portefeuille",
      recipientName: toUser.name,
      lang: toLang,
    });
    await sendEmailSafe(toUser.email, title, html).catch(() => {});
  }

  return NextResponse.json({
    ok: true,
    amount,
    fromUserBalanceAfter: result.debit.balanceAfter,
    toUserBalanceAfter: result.credit.balanceAfter,
    debitReference: result.debit.reference,
    creditReference: result.credit.reference,
  });
}
