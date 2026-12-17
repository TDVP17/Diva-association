import { prisma } from "@/lib/prisma";
import { getCycleDateForRound, isSessionCycleFinished, toDueDateKey } from "@/lib/tontine-engine";
import { formatXAF } from "@/lib/format-currency";
import { sendEmailSafe } from "@/lib/email/resend";
import { renderBrandedEmailHtml } from "@/lib/email/template";
import { sendPushToUser } from "@/lib/push/send";
import { getUnreadInAppNotificationCount } from "@/lib/notifications/unread";
import { logAudit } from "@/lib/audit";
import type { NotificationEventType } from "@/generated/prisma/enums";
import type { Lang } from "@/lib/i18n/translations";

export const AUTO_REMOVED_UNPAID_FINES_MARKER = "AUTO_REMOVED_UNPAID_FINES";

export function isAutoRemovedForUnpaidFines(reason?: string | null): boolean {
  if (!reason) return false;
  return (
    reason.includes(AUTO_REMOVED_UNPAID_FINES_MARKER) ||
    reason.toLowerCase().includes("amendes impayées")
  );
}

interface CycleNoticePayload {
  userId: string;
  userEmail: string | null;
  userName: string;
  lang: Lang;
  tontineSessionId: string;
  type: NotificationEventType;
  messageKey: string;
  messageVars: Record<string, string>;
  title: string;
  message: string;
  actionUrl: string;
  actionLabel: string;
  cycleWindowStart: Date;
}

/**
 * Idempotently dispatches IN_APP + Web Push + Email once per user/session/cycleWindowStart.
 */
async function sendCycleNoticeOnce(payload: CycleNoticePayload): Promise<boolean> {
  const alreadySent = await prisma.notification.findFirst({
    where: {
      userId: payload.userId,
      tontineSessionId: payload.tontineSessionId,
      channel: "IN_APP",
      messageKey: payload.messageKey,
      createdAt: { gte: payload.cycleWindowStart },
    },
    select: { id: true },
  });

  if (alreadySent) {
    return false;
  }

  const now = new Date();

  await prisma.notification.create({
    data: {
      userId: payload.userId,
      tontineSessionId: payload.tontineSessionId,
      channel: "IN_APP",
      type: payload.type,
      message: payload.message,
      messageKey: payload.messageKey,
      messageVars: payload.messageVars,
      status: "SENT",
      sentAt: now,
      actionUrl: payload.actionUrl,
    },
  });

  try {
    const badgeCount = (await getUnreadInAppNotificationCount(payload.userId)) || 1;
    await sendPushToUser(payload.userId, {
      title: payload.title,
      body: payload.message,
      url: payload.actionUrl,
      badgeCount,
    });
  } catch (err) {
    console.error("[cycle-fines-lifecycle] Push send failed:", err);
  }

  if (payload.userEmail) {
    try {
      const emailHtml = renderBrandedEmailHtml({
        title: payload.title,
        bodyText: payload.message,
        actionUrl: payload.actionUrl,
        actionLabel: payload.actionLabel,
        recipientName: payload.userName,
        lang: payload.lang,
      });
      await sendEmailSafe(payload.userEmail, payload.title, emailHtml);
      await prisma.notification.create({
        data: {
          userId: payload.userId,
          tontineSessionId: payload.tontineSessionId,
          channel: "EMAIL",
          type: payload.type,
          message: payload.message,
          messageKey: payload.messageKey,
          messageVars: payload.messageVars,
          status: "SENT",
          sentAt: now,
          actionUrl: payload.actionUrl,
        },
      });
    } catch (err) {
      console.error("[cycle-fines-lifecycle] Email send failed:", err);
    }
  }

  return true;
}

/**
 * Computes whether a session's draw/ranking is complete and its final cycle due date.
 */
function getSessionCycleBoundaries(session: {
  type: Parameters<typeof getCycleDateForRound>[0];
  startDate: Date | null;
  isPrivate: boolean;
  memberships: Array<{
    slots: Array<{ officialPosition: number | null; ballDrawn: number | null }>;
  }>;
}) {
  const allSlots = session.memberships.flatMap((m) => m.slots);
  if (allSlots.length === 0 || !session.startDate) {
    return { isDrawCompleted: false, maxPosition: 0, lastCycleDate: null };
  }

  const allHavePositions = allSlots.every((s) => s.officialPosition !== null && s.officialPosition > 0);
  const allHaveBalls = session.isPrivate || allSlots.every((s) => s.ballDrawn !== null);
  const isDrawCompleted = allHavePositions && allHaveBalls;
  const maxPosition = isDrawCompleted
    ? Math.max(0, ...allSlots.map((s) => s.officialPosition ?? 0))
    : 0;

  if (!isDrawCompleted || maxPosition <= 0) {
    return { isDrawCompleted: false, maxPosition: 0, lastCycleDate: null };
  }

  const lastCycleDate = getCycleDateForRound(session.type, session.startDate, maxPosition);
  return { isDrawCompleted: true, maxPosition, lastCycleDate };
}

/**
 * Step 1 of cycle-end fines rule:
 * On the LAST contribution day of a cycle, notify every member who still has unpaid fines
 * that they must settle them immediately — otherwise when the cycle ends they will be
 * automatically removed and blocked from continuing or joining another cotisation.
 */
export async function notifyLastDayUnpaidFinesForSession(
  sessionId: string,
  now: Date = new Date(),
): Promise<{ warnedCount: number }> {
  const session = await prisma.tontineSession.findUnique({
    where: { id: sessionId },
    include: {
      memberships: {
        where: { status: "APPROVED" },
        include: {
          user: {
            select: { id: true, name: true, email: true, preferredLang: true, isBanned: true },
          },
          slots: {
            include: {
              fines: {
                where: { status: { in: ["UNPAID", "FAILED"] } },
              },
            },
          },
        },
      },
    },
  });

  if (
    !session ||
    session.status !== "ACTIVE" ||
    session.softDeletedAt !== null ||
    (session.isPrivate && session.privateApprovalStatus !== "APPROVED")
  ) {
    return { warnedCount: 0 };
  }

  const { isDrawCompleted, lastCycleDate } = getSessionCycleBoundaries(session);
  if (!isDrawCompleted || !lastCycleDate) {
    return { warnedCount: 0 };
  }

  const todayKey = toDueDateKey(now).getTime();
  const lastDayKey = toDueDateKey(lastCycleDate).getTime();
  if (todayKey !== lastDayKey) {
    return { warnedCount: 0 };
  }

  const sessionTitle = session.title || session.type;
  const cycleWindowStart = toDueDateKey(lastCycleDate);
  let warnedCount = 0;

  for (const m of session.memberships) {
    if (m.user.isBanned) continue;

    const totalUnpaid = m.slots.reduce(
      (sum, slot) =>
        sum +
        slot.fines.reduce(
          (fSum, f) => fSum + Math.max(0, Number(f.amount) - Number(f.paidAmount ?? 0)),
          0,
        ),
      0,
    );

    if (totalUnpaid <= 0) continue;

    const lang: Lang = m.user.preferredLang === "en" ? "en" : "fr";
    const firstName = m.user.name.trim().split(/\s+/)[0] || m.user.name;
    const formattedAmount = formatXAF(totalUnpaid);

    const title =
      lang === "en"
        ? `Last day of cycle: settle your fines ⚠️`
        : `Dernier jour du cycle : régularisez vos amendes ⚠️`;

    const body =
      lang === "en"
        ? `Hello, ${firstName} 👋\n\nToday is the final contribution day of the cycle for "${sessionTitle}". You still have ${formattedAmount} in unpaid fines.\n\n⚠️ You must pay your fines now. Otherwise, when this cycle ends you will be automatically removed from this cotisation and blocked from continuing or joining any other cotisation until your fines are settled.`
        : `Salut, ${firstName} 👋\n\nAujourd'hui est le dernier jour de cotisation du cycle pour « ${sessionTitle} ». Il vous reste ${formattedAmount} d'amendes impayées.\n\n⚠️ Vous devez impérativement rembourser vos amendes maintenant. Dans le cas contraire, à la fin du cycle vous serez automatiquement retiré(e) de cette cotisation et ne pourrez ni la continuer ni intégrer une autre cotisation tant que vos amendes ne seront pas payées.`;

    const sent = await sendCycleNoticeOnce({
      userId: m.userId,
      userEmail: m.user.email,
      userName: m.user.name,
      lang,
      tontineSessionId: session.id,
      type: "FINE_REMINDER",
      messageKey: "lastDayUnpaidFinesWarning",
      messageVars: {
        session: sessionTitle,
        amount: formattedAmount,
      },
      title,
      message: body,
      actionUrl: "/fines",
      actionLabel: lang === "en" ? "Pay My Fines Now" : "Régulariser mes amendes",
      cycleWindowStart,
    });

    if (sent) warnedCount++;
  }

  return { warnedCount };
}

/**
 * Step 2 of cycle-end fines rule:
 * When a session's cycle finishes (`isSessionCycleFinished === true` or `CLOSED`),
 * - Members WITH unpaid fines in this session are AUTOMATICALLY REMOVED from this cotisation
 *   (`Membership.status = "REJECTED"`, unpaid `Fine` rows preserved intact so they still owe them
 *   and stay blocked by `checkUserFinesForJoining` until paid) and notified.
 * - Members WITHOUT unpaid fines remain `APPROVED` and are notified that they stay enrolled,
 *   with the option to stay or freely leave the cotisation.
 */
export async function enforceCycleCompletionForSession(
  sessionId: string,
  now: Date = new Date(),
): Promise<{
  isFinished: boolean;
  removedCount: number;
  retainedNotifiedCount: number;
}> {
  const session = await prisma.tontineSession.findUnique({
    where: { id: sessionId },
    include: {
      payouts: {
        select: { membershipSlotId: true, status: true },
      },
      memberships: {
        where: { status: "APPROVED" },
        include: {
          user: {
            select: { id: true, name: true, email: true, preferredLang: true, isBanned: true },
          },
          slots: {
            include: {
              fines: {
                where: { status: { in: ["UNPAID", "FAILED"] } },
              },
            },
          },
        },
      },
    },
  });

  if (
    !session ||
    session.softDeletedAt !== null ||
    session.status === "DRAFT" ||
    (session.isPrivate && session.privateApprovalStatus !== "APPROVED")
  ) {
    return { isFinished: false, removedCount: 0, retainedNotifiedCount: 0 };
  }

  const allSlots = session.memberships.flatMap((m) => m.slots);
  const { maxPosition } = getSessionCycleBoundaries(session);
  const isFinished = isSessionCycleFinished({
    status: session.status,
    type: session.type,
    startDate: session.startDate,
    officialPositions: allSlots.map((s) => s.officialPosition),
    maxPosition,
    approvedSlotIds: allSlots.map((s) => s.id),
    payouts: Array.isArray(session.payouts) ? session.payouts : undefined,
    now,
  });

  if (!isFinished) {
    return { isFinished: false, removedCount: 0, retainedNotifiedCount: 0 };
  }

  const sessionTitle = session.title || session.type;
  // Use session startDate minus 7 days as per-cycle deduplication boundary so a future relaunch notifies cleanly
  const cycleWindowStart = session.startDate
    ? new Date(session.startDate.getTime() - 7 * 24 * 60 * 60 * 1000)
    : new Date(0);

  let removedCount = 0;
  let retainedNotifiedCount = 0;

  for (const m of session.memberships) {
    const totalUnpaid = m.slots.reduce(
      (sum, slot) =>
        sum +
        slot.fines.reduce(
          (fSum, f) => fSum + Math.max(0, Number(f.amount) - Number(f.paidAmount ?? 0)),
          0,
        ),
      0,
    );

    const lang: Lang = m.user.preferredLang === "en" ? "en" : "fr";
    const firstName = m.user.name.trim().split(/\s+/)[0] || m.user.name;

    if (totalUnpaid > 0) {
      const formattedAmount = formatXAF(totalUnpaid);
      const reason = `${AUTO_REMOVED_UNPAID_FINES_MARKER}: Retiré automatiquement en fin de cycle pour amendes impayées (${formattedAmount}). Régularisez vos amendes pour pouvoir réintégrer.`;

      await prisma.$transaction(async (tx) => {
        await tx.positionSwapRequest.deleteMany({
          where: {
            tontineSessionId: session.id,
            OR: [{ requesterId: m.userId }, { targetId: m.userId }],
          },
        });

        await tx.membership.update({
          where: { id: m.id },
          data: {
            status: "REJECTED",
            rejectionReason: reason,
          },
        });

        // Do NOT delete MembershipSlot or unpaid Fine rows: the unpaid debt stays active until settled!
        await tx.tontineSession.updateMany({
          where: { id: session.id, validatedMembersCount: { gt: 0 } },
          data: { validatedMembersCount: { decrement: 1 } },
        });
      });

      await logAudit({
        actorId: m.userId,
        actorRole: "MEMBER",
        action: "member_auto_removed_unpaid_fines",
        targetType: "Membership",
        targetId: m.id,
        tontineSessionId: session.id,
        metadata: { totalUnpaid, sessionTitle },
      }).catch(() => {});

      const title =
        lang === "en"
          ? `Cycle ended: automatic removal for unpaid fines ⚠️`
          : `Fin de cycle : retrait automatique (amendes impayées) ⚠️`;

      const body =
        lang === "en"
          ? `Hello, ${firstName} 👋\n\nThe cycle for "${sessionTitle}" has ended. Because you still have ${formattedAmount} in unpaid fines, you have been automatically removed from this cotisation.\n\nYou cannot continue this cotisation or join any other cotisation until your fines are settled. Once you pay your fines, you will be able to rejoin.`
          : `Salut, ${firstName} 👋\n\nLe cycle de la cotisation « ${sessionTitle} » est terminé. Comme il vous reste ${formattedAmount} d'amendes impayées, vous avez été automatiquement retiré(e) de cette cotisation.\n\nVous ne pouvez ni continuer cette cotisation ni intégrer une autre cotisation tant que vos amendes ne sont pas réglées. Dès que vous aurez payé vos amendes, vous pourrez réintégrer la cotisation.`;

      await sendCycleNoticeOnce({
        userId: m.userId,
        userEmail: m.user.email,
        userName: m.user.name,
        lang,
        tontineSessionId: session.id,
        type: "FINE_REMINDER",
        messageKey: "cycleEndRemovedUnpaidFines",
        messageVars: {
          session: sessionTitle,
          amount: formattedAmount,
        },
        title,
        message: body,
        actionUrl: "/fines",
        actionLabel: lang === "en" ? "Pay My Fines" : "Payer mes amendes",
        cycleWindowStart,
      });

      removedCount++;
    } else if (!m.user.isBanned) {
      // No unpaid fines -> Member remains APPROVED and is notified they stay with choice to stay or leave
      const isPrivateOwner = session.isPrivate && session.creatorId === m.userId;
      const title =
        lang === "en"
          ? `Cotisation finished: "${sessionTitle}" cycle complete! 🎉`
          : `Cotisation terminée : « ${sessionTitle} » 🎉`;

      const body =
        lang === "en"
          ? isPrivateOwner
            ? `Hello, ${firstName} 👋\n\nThe cycle for "${sessionTitle}" is completely finished: the last beneficiary has received their full payout! You have no unpaid fines and remain enrolled for the next cycle.`
            : `Hello, ${firstName} 👋\n\nThe "${sessionTitle}" cotisation is completely finished: the full cycle has ended and the last beneficiary has received 100% of their payout! 🎉\n\nSince you have no unpaid fines, you remain enrolled for the next cycle. Open "My Registered Names" in the cotisation if you want to leave the cotisation, add names, edit names, or delete names before the next cycle starts.`
          : isPrivateOwner
            ? `Salut, ${firstName} 👋\n\nTout le cycle de « ${sessionTitle} » est terminé et le dernier bénéficiaire a reçu la totalité de son argent ! Vous n'avez aucune amende impayée et restez maintenu(e) pour le prochain cycle.`
            : `Salut, ${firstName} 👋\n\nTout le cycle de la cotisation « ${sessionTitle} » est terminé : le dernier bénéficiaire a reçu la totalité de son argent ! 🎉\n\nComme vous n'avez aucune amende impayée, vous restez maintenu(e) pour la suite. Pour quitter la cotisation, ajouter des noms, modifier vos noms ou supprimer des noms avant le prochain cycle, ouvrez simplement « Mes noms enregistrés » dans la cotisation.`;

      const sent = await sendCycleNoticeOnce({
        userId: m.userId,
        userEmail: m.user.email,
        userName: m.user.name,
        lang,
        tontineSessionId: session.id,
        type: "ADMIN_BROADCAST",
        messageKey: "cycleEndStayOrLeave",
        messageVars: {
          session: sessionTitle,
        },
        title,
        message: body,
        actionUrl: `/sessions/${session.id}`,
        actionLabel: lang === "en" ? "Manage Stay or Leave" : "Rester ou quitter",
        cycleWindowStart,
      });

      if (sent) retainedNotifiedCount++;
    }
  }

  return { isFinished: true, removedCount, retainedNotifiedCount };
}

/**
 * Full daily/scheduled lifecycle sweep across all active & recently closed sessions:
 * 1. Sends last-day-of-cycle unpaid-fines warnings.
 * 2. Enforces cycle completion (auto-removes unpaid-fine members, notifies fine-free members).
 */
export async function runCycleFinesLifecycleSweep(options?: { now?: Date }) {
  const now = options?.now ?? new Date();

  const candidateSessions = await prisma.tontineSession.findMany({
    where: {
      softDeletedAt: null,
      status: { in: ["ACTIVE", "CLOSED"] },
    },
    select: { id: true, status: true },
  });

  let warnedLastDay = 0;
  let removedAtCycleEnd = 0;
  let retainedNotified = 0;

  for (const s of candidateSessions) {
    if (s.status === "ACTIVE") {
      const warnRes = await notifyLastDayUnpaidFinesForSession(s.id, now).catch(() => ({
        warnedCount: 0,
      }));
      warnedLastDay += warnRes.warnedCount;
    }

    const endRes = await enforceCycleCompletionForSession(s.id, now).catch(() => ({
      isFinished: false,
      removedCount: 0,
      retainedNotifiedCount: 0,
    }));
    removedAtCycleEnd += endRes.removedCount;
    retainedNotified += endRes.retainedNotifiedCount;
  }

  return {
    checkedSessions: candidateSessions.length,
    warnedLastDay,
    removedAtCycleEnd,
    retainedNotified,
  };
}
