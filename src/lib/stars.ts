import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { sendEmailSafe } from "@/lib/email/resend";
import { getAppBaseUrl, renderBrandedEmailHtml } from "@/lib/email/template";
import { sendPushToUser } from "@/lib/push/send";
import { getUnreadInAppNotificationCount } from "@/lib/notifications/unread";

export const MIN_STARS_FOR_LOAN = 4;
export const MAX_STARS = 5;
export const STAR_WINDOW_MONTHS = 6;

const STAR_WINDOW_EVAL_ACTION = "user_star_window_evaluated";

/**
 * Adds `months` calendar months in UTC, clamping end-of-month dates cleanly
 * (e.g. Aug 31 + 6 months -> Feb 28/29 rather than overflowing into March).
 */
export function addCalendarMonthsUTC(date: Date, months: number): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const mins = date.getUTCMinutes();
  const secs = date.getUTCSeconds();
  const ms = date.getUTCMilliseconds();

  const targetMonthIndex = month + months;
  const targetYear = year + Math.floor(targetMonthIndex / 12);
  const normalizedMonth = ((targetMonthIndex % 12) + 12) % 12;
  const maxDayInTargetMonth = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, maxDayInTargetMonth);

  return new Date(Date.UTC(targetYear, normalizedMonth, clampedDay, hours, mins, secs, ms));
}

export interface SixMonthStarEvalResult {
  userId: string;
  windowsEvaluated: number;
  starsAdded: number;
  oldStars: number;
  newStars: number;
  rewardedWindows: Array<{
    windowStart: string;
    windowEnd: string;
    oldStars: number;
    newStars: number;
  }>;
}

/**
 * Evaluates all completed consecutive 6-month contribution periods for one user:
 * - Requires active tontine participation (at least 1 PAID contribution in the 6-month window).
 * - Requires strictly 0 fines accumulated during that 6-month window.
 * - If the first 6 months had a fine, 0 star is added and NO notification is sent, and the
 *   window moves forward so a clean second 6-month period awards +1 star + email notice.
 */
export async function evaluateSixMonthStarsForUser(
  userId: string,
  now: Date = new Date(),
  adminUser?: { id: string; role: Role },
  request?: Request,
): Promise<SixMonthStarEvalResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      preferredLang: true,
      stars: true,
      isBanned: true,
      createdAt: true,
    },
  });

  if (!user || user.isBanned) {
    return {
      userId,
      windowsEvaluated: 0,
      starsAdded: 0,
      oldStars: user?.stars ?? 0,
      newStars: user?.stars ?? 0,
      rewardedWindows: [],
    };
  }

  const initialStars = user.stars ?? 0;
  let currentStars = initialStars;

  if (currentStars >= MAX_STARS) {
    return {
      userId,
      windowsEvaluated: 0,
      starsAdded: 0,
      oldStars: initialStars,
      newStars: initialStars,
      rewardedWindows: [],
    };
  }

  // Load previously evaluated 6-month window checkpoints for this user
  const existingEvalLogs = prisma.auditLog?.findMany
    ? await prisma.auditLog.findMany({
        where: {
          targetType: "User",
          targetId: userId,
          action: STAR_WINDOW_EVAL_ACTION,
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, metadata: true, createdAt: true },
        take: 40,
      })
    : [];

  const evaluatedStartKeys = new Set<string>();
  let latestWindowEnd: Date | null = null;

  for (const row of existingEvalLogs) {
    const meta = row.metadata as { windowStart?: string; windowEnd?: string } | null;
    if (meta?.windowStart) evaluatedStartKeys.add(meta.windowStart);
    if (meta?.windowEnd) {
      const parsedEnd = new Date(meta.windowEnd);
      if (!Number.isNaN(parsedEnd.getTime())) {
        if (!latestWindowEnd || parsedEnd.getTime() > latestWindowEnd.getTime()) {
          latestWindowEnd = parsedEnd;
        }
      }
    }
  }

  let windowStart: Date | null = latestWindowEnd;

  if (!windowStart) {
    const [earliestPaidContrib, earliestMembership, priorStarLog] = await Promise.all([
      prisma.contribution?.findFirst
        ? prisma.contribution.findFirst({
            where: {
              status: "PAID",
              membershipSlot: { membership: { userId } },
            },
            orderBy: { paidAt: "asc" },
            select: { paidAt: true, dueDate: true },
          })
        : Promise.resolve(null),
      prisma.membership?.findFirst
        ? prisma.membership.findFirst({
            where: { userId, status: "APPROVED" },
            orderBy: { joinedAt: "asc" },
            select: { joinedAt: true },
          })
        : Promise.resolve(null),
      prisma.auditLog?.findFirst
        ? prisma.auditLog.findFirst({
            where: {
              targetType: "User",
              targetId: userId,
              action: {
                in: [
                  "user_stars_awarded_cycle_completed",
                  "user_stars_manually_updated",
                  "user_stars_awarded_six_months",
                ],
              },
            },
            orderBy: { createdAt: "desc" },
            select: { createdAt: true },
          })
        : Promise.resolve(null),
    ]);

    if (!earliestPaidContrib && !earliestMembership) {
      return {
        userId,
        windowsEvaluated: 0,
        starsAdded: 0,
        oldStars: initialStars,
        newStars: initialStars,
        rewardedWindows: [],
      };
    }

    if (initialStars > 0) {
      // Member already has stars from legacy cycle awards or admin adjustment:
      // start their 6-month clean window from their last star event (or now if none recorded).
      windowStart = priorStarLog?.createdAt ?? now;
    } else {
      const paidAnchor = earliestPaidContrib?.paidAt ?? earliestPaidContrib?.dueDate ?? null;
      const joinedAnchor = earliestMembership?.joinedAt ?? null;
      if (paidAnchor && joinedAnchor) {
        windowStart = paidAnchor.getTime() <= joinedAnchor.getTime() ? paidAnchor : joinedAnchor;
      } else {
        windowStart = paidAnchor ?? joinedAnchor;
      }
    }
  }

  if (!windowStart) {
    return {
      userId,
      windowsEvaluated: 0,
      starsAdded: 0,
      oldStars: initialStars,
      newStars: initialStars,
      rewardedWindows: [],
    };
  }

  let windowsEvaluated = 0;
  let starsAdded = 0;
  const rewardedWindows: SixMonthStarEvalResult["rewardedWindows"] = [];

  for (let iter = 0; iter < 20 && currentStars < MAX_STARS; iter++) {
    const windowEnd = addCalendarMonthsUTC(windowStart, STAR_WINDOW_MONTHS);
    if (windowEnd.getTime() > now.getTime()) {
      break;
    }

    const windowStartIso = windowStart.toISOString();
    const windowEndIso = windowEnd.toISOString();

    if (evaluatedStartKeys.has(windowStartIso)) {
      windowStart = windowEnd;
      continue;
    }

    const [paidCount, finesCount] = await Promise.all([
      prisma.contribution.count({
        where: {
          status: "PAID",
          membershipSlot: { membership: { userId } },
          OR: [
            { paidAt: { gte: windowStart, lt: windowEnd } },
            { paidAt: null, dueDate: { gte: windowStart, lt: windowEnd } },
          ],
        },
      }),
      prisma.fine.count({
        where: {
          membershipSlot: { membership: { userId } },
          OR: [
            { dueDate: { gte: windowStart, lt: windowEnd } },
            { createdAt: { gte: windowStart, lt: windowEnd } },
          ],
        },
      }),
    ]);

    windowsEvaluated += 1;
    evaluatedStartKeys.add(windowStartIso);

    if (paidCount > 0 && finesCount === 0) {
      const oldStars = currentStars;
      const nextStars = Math.min(MAX_STARS, oldStars + 1);

      await prisma.user.update({
        where: { id: userId },
        data: { stars: nextStars },
      });

      currentStars = nextStars;
      starsAdded += 1;
      rewardedWindows.push({
        windowStart: windowStartIso,
        windowEnd: windowEndIso,
        oldStars,
        newStars: nextStars,
      });

      await logAudit({
        actorId: adminUser?.id ?? userId,
        actorRole: adminUser?.role ?? Role.MEMBER,
        action: STAR_WINDOW_EVAL_ACTION,
        targetType: "User",
        targetId: userId,
        metadata: {
          windowStart: windowStartIso,
          windowEnd: windowEndIso,
          awarded: true,
          paidCount,
          finesCount: 0,
          oldStars,
          newStars: nextStars,
        },
        request,
      });

      const unlockedLoan = nextStars >= MIN_STARS_FOR_LOAN && oldStars < MIN_STARS_FOR_LOAN;
      const lang = user.preferredLang === "en" ? "en" : "fr";
      const firstName = user.name?.trim().split(/\s+/)[0] || user.name || "";
      const actionUrl = unlockedLoan || nextStars >= MIN_STARS_FOR_LOAN ? "/loans" : "/wallet";

      const notifTitle =
        lang === "en"
          ? `⭐ Congratulations! +1 star for 6 fine-free months 🎉`
          : `⭐ Bravo ! +1 étoile pour 6 mois sans amendes 🎉`;

      const bodyText =
        lang === "en"
          ? [
              `Bravo ${firstName}! 🎉 You have completed 6 months of tontine contributions without ever having any fines. DIVA Asso is adding +1 star to your account (${oldStars}/5 ➜ ${nextStars}/5 ⭐).`,
              unlockedLoan
                ? `🚀 You have reached 4 stars and unlocked access to Guaranteed Emergency Loans!`
                : `Thank you for using DIVA Asso! 🌿`,
            ].join("\n\n")
          : [
              `Bravo ${firstName} ! 🎉 Vous avez fait 6 mois de cotisation sans jamais avoir d'amendes. Pour cela, DIVA Asso vous ajoute une étoile (${oldStars}/5 ➜ ${nextStars}/5 ⭐).`,
              unlockedLoan
                ? `🚀 Vous atteignez 4 étoiles et débloquez l'accès aux Prêts d'Urgence Garantis !`
                : `Merci d'utiliser DIVA Asso ! 🌿`,
            ].join("\n\n");

      try {
        await prisma.notification.create({
          data: {
            userId,
            channel: "IN_APP",
            type: "ADMIN_BROADCAST",
            message: bodyText,
            status: "SENT",
            sentAt: new Date(),
            actionUrl,
          },
        });
        const badgeCount = (await getUnreadInAppNotificationCount(userId)) || 1;
        await sendPushToUser(userId, {
          title: notifTitle,
          body: bodyText,
          url: actionUrl,
          badgeCount,
        });
      } catch (notifErr) {
        console.error("[stars] In-app/push notification error:", notifErr);
      }

      if (user.email) {
        const emailHtml = renderBrandedEmailHtml({
          title: notifTitle,
          recipientName: user.name,
          bodyText,
          actionLabel:
            unlockedLoan || nextStars >= MIN_STARS_FOR_LOAN
              ? lang === "en"
                ? "Discover emergency loans"
                : "Découvrir mes prêts disponibles"
              : lang === "en"
                ? "View my wallet"
                : "Voir mon portefeuille",
          actionUrl,
          lang,
          baseUrl: getAppBaseUrl(),
        });
        await sendEmailSafe(user.email, notifTitle, emailHtml).catch(() => {});
      }
    } else {
      // Had fines or no active contributions in this 6-month window:
      // 0 star added and NO notification sent, advance window forward.
      await logAudit({
        actorId: adminUser?.id ?? userId,
        actorRole: adminUser?.role ?? Role.MEMBER,
        action: STAR_WINDOW_EVAL_ACTION,
        targetType: "User",
        targetId: userId,
        metadata: {
          windowStart: windowStartIso,
          windowEnd: windowEndIso,
          awarded: false,
          paidCount,
          finesCount,
          reason: finesCount > 0 ? "had_fines_in_window" : "no_paid_contributions_in_window",
        },
        request,
      });
    }

    windowStart = windowEnd;
  }

  return {
    userId,
    windowsEvaluated,
    starsAdded,
    oldStars: initialStars,
    newStars: currentStars,
    rewardedWindows,
  };
}

/**
 * Daily/cron sweep across all active non-banned members with < 5 stars.
 */
export async function evaluateSixMonthStarsSweep(now: Date = new Date()) {
  const candidates = await prisma.user.findMany({
    where: {
      isBanned: false,
      stars: { lt: MAX_STARS },
      memberships: { some: { status: "APPROVED" } },
    },
    select: { id: true, name: true },
  });

  let updatedCount = 0;
  const rewardedUsers: Array<{ id: string; name: string; oldStars: number; newStars: number }> = [];

  for (const u of candidates) {
    const res = await evaluateSixMonthStarsForUser(u.id, now).catch((err) => {
      console.error("[evaluateSixMonthStarsSweep] user error:", u.id, err);
      return null;
    });
    if (res && res.starsAdded > 0) {
      updatedCount += 1;
      rewardedUsers.push({
        id: u.id,
        name: u.name,
        oldStars: res.oldStars,
        newStars: res.newStars,
      });
    }
  }

  return {
    checkedUsers: candidates.length,
    updatedCount,
    rewardedUsers,
  };
}

/**
 * Legacy entry-point called when a session is marked CLOSED:
 * Stars are now strictly awarded every 6 consecutive fine-free months (not merely on cycle end),
 * so closing a session evaluates eligible 6-month windows for its approved members.
 */
export async function awardStarsForCompletedSession(
  sessionId: string,
  adminUser?: { id: string; role: Role },
  request?: Request,
) {
  const session = await prisma.tontineSession.findUnique({
    where: { id: sessionId },
    include: {
      memberships: {
        where: { status: "APPROVED" },
        select: {
          userId: true,
          user: { select: { id: true, name: true } },
        },
      },
    },
  });

  if (!session) return { updatedCount: 0, rewardedUsers: [] };

  const rewardedUsers: Array<{ id: string; name: string; oldStars: number; newStars: number }> = [];
  const seenUserIds = new Set<string>();
  const now = new Date();

  for (const m of session.memberships) {
    if (seenUserIds.has(m.userId)) continue;
    seenUserIds.add(m.userId);

    const res = await evaluateSixMonthStarsForUser(m.userId, now, adminUser, request);
    if (res.starsAdded > 0) {
      rewardedUsers.push({
        id: m.userId,
        name: m.user.name,
        oldStars: res.oldStars,
        newStars: res.newStars,
      });
    }
  }

  return { updatedCount: rewardedUsers.length, rewardedUsers };
}
