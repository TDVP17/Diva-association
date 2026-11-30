import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { hashWalletPin, verifyWalletPin, isValidWalletPin } from "@/lib/wallet-pin";
import { logAudit } from "@/lib/audit";
import { scheduleInAppNotifications } from "@/lib/notifications/dispatch";
import { sendEmailSafe } from "@/lib/email/resend";
import { renderBrandedEmailHtml } from "@/lib/email/template";

const postPinSchema = z.object({
  action: z.enum(["set_pin", "request_reset"]).default("set_pin"),
  pin: z.string().regex(/^\d{4}$/, "Le code PIN doit contenir exactement 4 chiffres.").optional(),
  currentPin: z.string().optional(),
});

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      walletPinHash: true,
      walletPinSetAt: true,
      walletPinResetStatus: true,
      walletPinResetRequestedAt: true,
      walletPinResetApprovedAt: true,
    },
  });

  return NextResponse.json({
    hasPin: Boolean(user?.walletPinHash),
    setAt: user?.walletPinSetAt?.toISOString() ?? null,
    resetStatus: user?.walletPinResetStatus ?? "NONE",
    resetRequestedAt: user?.walletPinResetRequestedAt?.toISOString() ?? null,
    resetApprovedAt: user?.walletPinResetApprovedAt?.toISOString() ?? null,
  });
}

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = postPinSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Paramètres invalides." },
      { status: 400 },
    );
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      preferredLang: true,
      walletPinHash: true,
      walletPinResetStatus: true,
    },
  });
  if (!user) {
    return NextResponse.json({ error: "Utilisateur introuvable" }, { status: 404 });
  }

  const lang = user.preferredLang === "en" ? "en" : "fr";

  // Action 1: User forgot their PIN and requests reset authorization from Admin
  if (parsed.data.action === "request_reset") {
    if (!user.walletPinHash) {
      return NextResponse.json(
        { error: lang === "fr" ? "Vous n'avez pas encore défini de code PIN." : "You do not have a PIN yet." },
        { status: 400 },
      );
    }

    if (user.walletPinResetStatus === "REQUESTED") {
      return NextResponse.json({
        ok: true,
        resetStatus: "REQUESTED",
        message:
          lang === "fr"
            ? "Votre demande de réinitialisation est déjà en cours d'examen par l'administrateur."
            : "Your PIN reset request is already pending administrator review.",
      });
    }

    const now = new Date();
    await prisma.user.update({
      where: { id: user.id },
      data: {
        walletPinResetStatus: "REQUESTED",
        walletPinResetRequestedAt: now,
      },
    });

    // Notify admins
    const admins = await prisma.user.findMany({
      where: { role: { in: ["ADMIN", "PRESIDENT"] }, isBanned: false },
      select: { id: true },
    });
    if (admins.length > 0) {
      await scheduleInAppNotifications({
        type: "ADMIN_BROADCAST",
        recipients: admins.map((a) => ({
          userId: a.id,
          message: `Demande de réinitialisation de code PIN reçue de ${user.name} (${user.phone || user.email || "Utilisateur"}). Validation requise.`,
          actionUrl: "/admin/wallet-pin-resets",
        })),
      }).catch(() => {});
    }

    await logAudit({
      actorId: user.id,
      actorRole: session.user.role,
      action: "wallet_pin_reset_requested",
      targetType: "User",
      targetId: user.id,
      request,
    });

    return NextResponse.json({
      ok: true,
      resetStatus: "REQUESTED",
      message:
        lang === "fr"
          ? "Votre demande de réinitialisation a été envoyée à l'administrateur. Dès qu'elle sera validée, vous pourrez enregistrer votre nouveau code PIN."
          : "Your PIN reset request has been sent to the administrator. Once approved, you will be able to set a new PIN.",
    });
  }

  // Action 2: Set or change PIN
  const pin = parsed.data.pin;
  if (!pin || !isValidWalletPin(pin)) {
    return NextResponse.json(
      { error: "Le code PIN doit contenir exactement 4 chiffres." },
      { status: 400 },
    );
  }

  const isResetApproved = user.walletPinResetStatus === "APPROVED";

  // If user already has a PIN and reset was NOT approved by admin, currentPin is strictly mandatory
  if (user.walletPinHash && !isResetApproved) {
    const currentPin = parsed.data.currentPin;
    if (!currentPin || !verifyWalletPin(currentPin, user.walletPinHash)) {
      return NextResponse.json(
        {
          error:
            lang === "fr"
              ? "Votre code PIN actuel est incorrect. Si vous l'avez oublié, demandez une réinitialisation à l'administrateur."
              : "Incorrect current PIN. If forgotten, please request an admin reset.",
          requiresResetRequest: true,
        },
        { status: 403 },
      );
    }
  }

  const pinHash = hashWalletPin(pin);
  const now = new Date();

  await prisma.user.update({
    where: { id: user.id },
    data: {
      walletPinHash: pinHash,
      walletPinSetAt: now,
      walletPinFailedAttempts: 0,
      walletPinLockedUntil: null,
      walletPinResetStatus: "NONE",
      walletPinResetRequestedAt: null,
      walletPinResetApprovedAt: null,
    },
  });

  await logAudit({
    actorId: user.id,
    actorRole: session.user.role,
    action: isResetApproved
      ? "wallet_pin_reset_completed"
      : user.walletPinHash
      ? "wallet_pin_changed"
      : "wallet_pin_created",
    targetType: "User",
    targetId: user.id,
    metadata: { viaAdminApproval: isResetApproved },
    request,
  });

  return NextResponse.json({
    ok: true,
    hasPin: true,
    setAt: now.toISOString(),
    resetStatus: "NONE",
    message: isResetApproved
      ? (lang === "fr" ? "Votre nouveau code PIN a été enregistré avec succès suite à la validation administrative." : "Your new PIN was successfully saved after admin approval.")
      : user.walletPinHash
      ? (lang === "fr" ? "Votre code PIN de retrait a été mis à jour avec succès." : "Your withdrawal PIN was updated.")
      : (lang === "fr" ? "Votre code PIN de retrait à 4 chiffres a été activé !" : "Your 4-digit withdrawal PIN is active!"),
  });
}
