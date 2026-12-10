import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/require-admin";
import { logAudit } from "@/lib/audit";
import { enforceCycleCompletionForSession } from "@/lib/cycle-fines-lifecycle";

const relaunchSchema = z.object({
  startDate: z.coerce.date(),
  drawDate: z.coerce.date().nullable().optional(),
  amount: z.coerce.number().positive().optional(),
  fee: z.coerce.number().nonnegative().optional(),
  maxSlots: z.coerce.number().positive().nullable().optional(),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const parsed = relaunchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const { id } = await params;

  try {
    // Enforce cycle completion rules BEFORE relaunching:
    // members with unpaid fines are automatically removed while preserving their unpaid Fine rows,
    // so only fine-free APPROVED members carry forward into the new cycle.
    await enforceCycleCompletionForSession(id).catch((err) => {
      console.error("[admin/sessions relaunch] enforceCycleCompletion error:", err);
    });

    const existingSession = await prisma.tontineSession.findUnique({
      where: { id },
      include: {
        memberships: {
          where: { status: "APPROVED" },
          include: { slots: true },
        },
      },
    });

    if (!existingSession) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const { startDate, drawDate, amount, fee, maxSlots } = parsed.data;

    await prisma.$transaction(async (tx) => {
      const allSlotIds = existingSession.memberships.flatMap((m) => m.slots.map((s) => s.id));

      if (allSlotIds.length > 0) {
        // Collect contribution & fine IDs to clean up payment attempts and bulk payments
        const contributions = await tx.contribution.findMany({
          where: { membershipSlotId: { in: allSlotIds } },
          select: { id: true, bulkPaymentId: true },
        });
        const contributionIds = contributions.map((c) => c.id);
        const bulkPaymentIds = [
          ...new Set(contributions.map((c) => c.bulkPaymentId).filter((b): b is string => Boolean(b))),
        ];

        const fines = await tx.fine.findMany({
          where: { membershipSlotId: { in: allSlotIds } },
          select: { id: true },
        });
        const fineIds = fines.map((f) => f.id);

        if (contributionIds.length > 0 || fineIds.length > 0 || bulkPaymentIds.length > 0) {
          await tx.paymentAttempt.deleteMany({
            where: {
              OR: [
                ...(contributionIds.length > 0 ? [{ contributionId: { in: contributionIds } }] : []),
                ...(fineIds.length > 0 ? [{ fineId: { in: fineIds } }] : []),
                ...(bulkPaymentIds.length > 0 ? [{ bulkPaymentId: { in: bulkPaymentIds } }] : []),
              ],
            },
          });
        }

        // Clear prior cycle transactions for this session's slots
        await tx.contribution.deleteMany({ where: { membershipSlotId: { in: allSlotIds } } });

        if (bulkPaymentIds.length > 0) {
          await tx.bulkPayment.deleteMany({ where: { id: { in: bulkPaymentIds } } });
        }

        await tx.fine.deleteMany({ where: { membershipSlotId: { in: allSlotIds } } });
        await tx.foodTurnLog.deleteMany({ where: { membershipSlotId: { in: allSlotIds } } });
        await tx.turnReminderLog.deleteMany({ where: { membershipSlotId: { in: allSlotIds } } });

        // Reset positions and ball drawn on slots for the new cycle
        await tx.membershipSlot.updateMany({
          where: { id: { in: allSlotIds } },
          data: { officialPosition: null, ballDrawn: null },
        });
      }

      // Clean old cycle notifications/reminder logs while preserving unpaid-fine removal notices
      await tx.notificationLog.deleteMany({ where: { tontineSessionId: id } });
      await tx.notification.deleteMany({
        where: {
          AND: [
            {
              OR: [
                { tontineSessionId: id },
                ...(allSlotIds.length > 0 ? [{ membershipSlotId: { in: allSlotIds } }] : []),
              ],
            },
            {
              NOT: { messageKey: "cycleEndRemovedUnpaidFines" },
            },
          ],
        },
      });

      await tx.payout.deleteMany({ where: { tontineSessionId: id } });
      await tx.positionSwapRequest.deleteMany({ where: { tontineSessionId: id } });

      // Unhide memberships for any member who hid the closed session
      await tx.membership.updateMany({
        where: { tontineSessionId: id, status: "APPROVED" },
        data: { hiddenByMemberAt: null },
      });

      // Reset the session back to DRAFT for the new cycle
      await tx.tontineSession.update({
        where: { id },
        data: {
          status: "DRAFT",
          startDate,
          drawDate: drawDate ?? null,
          isPaused: false,
          lockedAt: null,
          ...(amount ? { amount } : {}),
          ...(fee !== undefined ? { fee } : {}),
          ...(maxSlots !== undefined ? { maxSlots } : {}),
        },
      });

      // Notify existing approved members that the session has relaunched
      const sessionTitle = existingSession.title || existingSession.type;
      for (const m of existingSession.memberships) {
        await tx.notification.create({
          data: {
            userId: m.userId,
            tontineSessionId: id,
            channel: "IN_APP",
            type: "ADMIN_BROADCAST",
            message: `La cotisation "${sessionTitle}" a été relancée pour un nouveau cycle ! Vous pouvez confirmer, ajuster vos noms ou quitter la cotisation si vous le souhaitez.`,
            messageKey: "sessionRelaunchedNotification",
            messageVars: { session: sessionTitle },
            status: "SENT",
            readAt: null,
            actionUrl: `/sessions/${id}`,
          },
        });
      }
    });

    await logAudit({
      actorId: admin.user.id,
      actorRole: admin.user.role,
      action: "cotisation_relaunched",
      targetType: "TontineSession",
      targetId: id,
      tontineSessionId: id,
      metadata: { newStartDate: startDate.toISOString() },
      request,
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[admin/sessions relaunch] error:", err);
    return NextResponse.json({ error: "Could not relaunch the cotisation" }, { status: 500 });
  }
}
