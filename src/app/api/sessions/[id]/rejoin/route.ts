import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { assertJoinable, sumRegisteredSlots } from "@/lib/session-joinability";
import { checkUserFinesForJoining } from "@/lib/unsettled-fines-gate";
import { isAutoRemovedForUnpaidFines } from "@/lib/cycle-fines-lifecycle";
import { scheduleInAppNotifications } from "@/lib/notifications/dispatch";
import { logAudit } from "@/lib/audit";

/**
 * Allows a member who was automatically removed at cycle end due to unpaid fines
 * to directly rejoin the cotisation once all their fines are settled and the
 * cotisation is open in DRAFT for a new cycle (provided KYC was already verified
 * or it is an approved private cotisation).
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const userId = session.user.id;
  const { id: tontineSessionId } = await params;

  const tontineSession = await prisma.tontineSession.findUnique({
    where: { id: tontineSessionId },
    include: {
      memberships: {
        select: { status: true, slotCount: true, slots: { select: { id: true } } },
      },
    },
  });

  if (!tontineSession || tontineSession.softDeletedAt !== null) {
    return NextResponse.json({ error: "Cotisation introuvable." }, { status: 404 });
  }

  const joinCheck = assertJoinable(
    {
      ...tontineSession,
      maxSlots: tontineSession.maxSlots ? Number(tontineSession.maxSlots) : null,
    },
    sumRegisteredSlots(tontineSession.memberships),
  );
  if (!joinCheck.ok) {
    return NextResponse.json({ error: joinCheck.error }, { status: joinCheck.status });
  }

  const finesCheck = await checkUserFinesForJoining(userId, tontineSessionId);
  if (!finesCheck.canJoin) {
    return NextResponse.json(
      {
        error: finesCheck.error,
        errorKey: "unsettledFinesBlockJoin",
        totalUnpaid: finesCheck.totalUnpaidAmount,
      },
      { status: 403 },
    );
  }

  const membership = await prisma.membership.findUnique({
    where: { userId_tontineSessionId: { userId, tontineSessionId } },
    include: {
      slots: { orderBy: { createdAt: "asc" } },
      kycVerification: { select: { status: true } },
    },
  });

  if (!membership) {
    return NextResponse.json({ error: "Adhésion introuvable." }, { status: 404 });
  }

  if (membership.status === "BANNED") {
    return NextResponse.json({ error: "Vous êtes banni de cette cotisation." }, { status: 403 });
  }

  if (membership.status === "APPROVED") {
    return NextResponse.json({ ok: true, alreadyApproved: true });
  }

  if (
    membership.status !== "REJECTED" ||
    !isAutoRemovedForUnpaidFines(membership.rejectionReason)
  ) {
    return NextResponse.json(
      {
        error:
          "Veuillez soumettre une demande d'adhésion classique pour réintégrer cette cotisation.",
      },
      { status: 400 },
    );
  }

  const hasVerifiedKyc =
    tontineSession.isPrivate || membership.kycVerification?.status === "VERIFIED";
  if (!hasVerifiedKyc) {
    return NextResponse.json(
      { error: "Votre vérification KYC est requise pour réintégrer cette cotisation." },
      { status: 403 },
    );
  }

  await prisma.$transaction(async (tx) => {
    if (membership.slots.length > 0) {
      await tx.membershipSlot.updateMany({
        where: { membershipId: membership.id },
        data: { officialPosition: null, ballDrawn: null },
      });
    }

    await tx.membership.update({
      where: { id: membership.id },
      data: {
        status: "APPROVED",
        rejectionReason: null,
        hiddenByMemberAt: null,
        slotCount: membership.slots.length > 0 ? membership.slots.length : null,
      },
    });

    await tx.tontineSession.update({
      where: { id: tontineSessionId },
      data: { validatedMembersCount: { increment: 1 } },
    });
  });

  const sessionTitle = tontineSession.title || tontineSession.type;
  await scheduleInAppNotifications({
    tontineSessionId,
    type: "MEMBER_APPROVED",
    recipients: [
      {
        userId,
        message: `Vos amendes étant réglées, vous avez réintégré la cotisation « ${sessionTitle} » avec succès !`,
        actionUrl: `/sessions/${tontineSessionId}`,
      },
    ],
  }).catch(() => {});

  await logAudit({
    actorId: userId,
    actorRole: session.user.role,
    action: "member_rejoined_after_paying_fines",
    targetType: "Membership",
    targetId: membership.id,
    tontineSessionId,
    request,
  });

  return NextResponse.json({
    ok: true,
    message: `Vous avez réintégré « ${sessionTitle} » avec succès !`,
  });
}
