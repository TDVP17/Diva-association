import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  addCalendarMonthsUTC,
  awardStarsForCompletedSession,
  evaluateSixMonthStarsForUser,
  MIN_STARS_FOR_LOAN,
} from "@/lib/stars";
import { prisma } from "@/lib/prisma";
import { sendEmailSafe } from "@/lib/email/resend";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    tontineSession: {
      findUnique: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    auditLog: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
    contribution: {
      findFirst: vi.fn(),
      count: vi.fn(),
    },
    membership: {
      findFirst: vi.fn(),
    },
    fine: {
      count: vi.fn(),
    },
    notification: {
      create: vi.fn(),
    },
  },
}));

vi.mock("@/lib/audit", () => ({
  logAudit: vi.fn(),
}));

vi.mock("@/lib/push/send", () => ({
  sendPushToUser: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/notifications/unread", () => ({
  getUnreadInAppNotificationCount: vi.fn().mockResolvedValue(1),
}));

vi.mock("@/lib/email/resend", () => ({
  sendEmailSafe: vi.fn().mockResolvedValue(undefined),
}));

describe("6-Month Clean-Record Stars System & Loan Eligibility Rules", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.auditLog.findMany).mockResolvedValue([]);
    vi.mocked(prisma.auditLog.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.notification.create).mockResolvedValue({ id: "notif-1" } as any);
  });

  it("strictly enforces MIN_STARS_FOR_LOAN = 4", () => {
    expect(MIN_STARS_FOR_LOAN).toBe(4);
  });

  it("does NOT award stars before 6 full months of tontine participation", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      id: "u-early",
      name: "Alice",
      email: "alice@example.com",
      preferredLang: "fr",
      stars: 0,
      isBanned: false,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    } as any);
    vi.mocked(prisma.contribution.findFirst).mockResolvedValueOnce({
      paidAt: new Date("2026-08-01T10:00:00Z"),
      dueDate: new Date("2026-08-01T00:00:00Z"),
    } as any);
    vi.mocked(prisma.membership.findFirst).mockResolvedValueOnce({
      joinedAt: new Date("2026-07-25T10:00:00Z"),
    } as any);

    const res = await evaluateSixMonthStarsForUser("u-early", new Date("2026-12-01T00:00:00Z"));
    expect(res.starsAdded).toBe(0);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(sendEmailSafe).not.toHaveBeenCalled();
  });

  it("gives 0 star & NO email for first 6 months if user had a fine, then awards +1 star & email for clean second 6 months", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      id: "u-second-window",
      name: "Valentine",
      email: "valentine@example.com",
      preferredLang: "fr",
      stars: 0,
      isBanned: false,
      createdAt: new Date("2025-12-01T00:00:00Z"),
    } as any);
    vi.mocked(prisma.contribution.findFirst).mockResolvedValueOnce({
      paidAt: new Date("2026-01-01T10:00:00Z"),
      dueDate: new Date("2026-01-01T00:00:00Z"),
    } as any);
    vi.mocked(prisma.membership.findFirst).mockResolvedValueOnce({
      joinedAt: new Date("2026-01-01T10:00:00Z"),
    } as any);

    // Window 1 [Jan 1 -> Jul 1]: active contributions, BUT 1 fine -> NO star
    // Window 2 [Jul 1 -> Jan 1 2027]: active contributions, 0 fines -> +1 star & email!
    vi.mocked(prisma.contribution.count)
      .mockResolvedValueOnce(12) // Window 1
      .mockResolvedValueOnce(12); // Window 2
    vi.mocked(prisma.fine.count)
      .mockResolvedValueOnce(1) // Window 1 had fine!
      .mockResolvedValueOnce(0); // Window 2 clean!

    const res = await evaluateSixMonthStarsForUser("u-second-window", new Date("2027-01-05T10:00:00Z"));
    expect(res.windowsEvaluated).toBe(2);
    expect(res.starsAdded).toBe(1);
    expect(res.oldStars).toBe(0);
    expect(res.newStars).toBe(1);
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "u-second-window" },
      data: { stars: 1 },
    });
    expect(sendEmailSafe).toHaveBeenCalledTimes(1);
  });

  it("caps stars at 5 max", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      id: "u-max",
      name: "User 5",
      email: "max@example.com",
      preferredLang: "fr",
      stars: 5,
      isBanned: false,
      createdAt: new Date("2025-01-01T00:00:00Z"),
    } as any);

    const res = await evaluateSixMonthStarsForUser("u-max", new Date("2026-12-16T00:00:00Z"));
    expect(res.starsAdded).toBe(0);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("does NOT blindly award a star on short cycle close if 6 fine-free months are not completed", async () => {
    vi.mocked(prisma.tontineSession.findUnique).mockResolvedValueOnce({
      id: "sess-short",
      title: "Short Cycle",
      memberships: [
        { userId: "u-short", user: { id: "u-short", name: "Short Member" } },
      ],
    } as any);
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      id: "u-short",
      name: "Short Member",
      email: "short@example.com",
      preferredLang: "fr",
      stars: 0,
      isBanned: false,
      createdAt: addCalendarMonthsUTC(new Date(), -1),
    } as any);
    vi.mocked(prisma.contribution.findFirst).mockResolvedValueOnce({
      paidAt: addCalendarMonthsUTC(new Date(), -1),
      dueDate: addCalendarMonthsUTC(new Date(), -1),
    } as any);
    vi.mocked(prisma.membership.findFirst).mockResolvedValueOnce({
      joinedAt: addCalendarMonthsUTC(new Date(), -1),
    } as any);

    const res = await awardStarsForCompletedSession("sess-short");
    expect(res.updatedCount).toBe(0);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});
