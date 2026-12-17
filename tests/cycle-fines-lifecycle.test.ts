import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    fine: { findMany: vi.fn() },
    tontineSession: {
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findMany: vi.fn(),
    },
    membership: { update: vi.fn() },
    positionSwapRequest: { deleteMany: vi.fn() },
    notification: { findFirst: vi.fn(), create: vi.fn() },
    auditLog: { create: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/email/resend", () => ({
  sendEmailSafe: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/email/template", () => ({
  renderBrandedEmailHtml: vi.fn().mockReturnValue("<html></html>"),
}));
vi.mock("@/lib/push/send", () => ({
  sendPushToUser: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/notifications/unread", () => ({
  getUnreadInAppNotificationCount: vi.fn().mockResolvedValue(1),
}));
vi.mock("@/lib/audit", () => ({
  logAudit: vi.fn().mockResolvedValue(undefined),
}));

import { checkUserFinesForJoining } from "@/lib/unsettled-fines-gate";
import {
  notifyLastDayUnpaidFinesForSession,
  enforceCycleCompletionForSession,
  isAutoRemovedForUnpaidFines,
} from "@/lib/cycle-fines-lifecycle";
import { sendEmailSafe } from "@/lib/email/resend";

describe("Cycle-end fines lifecycle & joining gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$transaction.mockImplementation(async (cb: (tx: typeof prismaMock) => unknown) =>
      cb(prismaMock),
    );
    prismaMock.notification.findFirst.mockResolvedValue(null);
    prismaMock.notification.create.mockResolvedValue({ id: "notif-1" });
    prismaMock.membership.update.mockResolvedValue({});
    prismaMock.positionSwapRequest.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.tontineSession.updateMany.mockResolvedValue({ count: 1 });
  });

  it("blocks rejoining EVEN the same session when removed for unpaid fines, and unblocks when paid", async () => {
    // Removed member still has 500 FCFA unpaid fine on sess-1
    prismaMock.fine.findMany.mockResolvedValue([
      {
        id: "fine-1",
        amount: 500,
        paidAmount: 0,
        status: "UNPAID",
        membershipSlot: {
          membership: {
            status: "REJECTED",
            tontineSession: {
              id: "sess-1",
              title: "Chaque dimanche",
              type: "HEBDO_SUNDAY",
              status: "DRAFT", // Relaunched to DRAFT!
              startDate: new Date("2026-12-20T12:00:00Z"),
              memberships: [],
            },
          },
        },
      },
    ]);

    const blocked = await checkUserFinesForJoining("user-1", "sess-1", "fr");
    expect(blocked.canJoin).toBe(false);
    expect(blocked.totalUnpaidAmount).toBe(500);

    // Also blocks joining a DIFFERENT session sess-2
    const blockedOther = await checkUserFinesForJoining("user-1", "sess-2", "fr");
    expect(blockedOther.canJoin).toBe(false);

    // Once fine is paid (0 unpaid fines left), user is unblocked to rejoin or join another
    prismaMock.fine.findMany.mockResolvedValue([]);
    const unblocked = await checkUserFinesForJoining("user-1", "sess-1", "fr");
    expect(unblocked.canJoin).toBe(true);
    expect(unblocked.totalUnpaidAmount).toBe(0);
  });

  it("notifies only members with unpaid fines on the LAST contribution day of the cycle", async () => {
    // Two weekly Sunday rounds starting Sunday 2026-12-06:
    // Round 1 = 2026-12-06, Round 2 (LAST DAY) = 2026-12-13
    const startDate = new Date("2026-12-06T00:00:00.000Z");

    prismaMock.tontineSession.findUnique.mockResolvedValue({
      id: "sess-lastday",
      title: "Tontine Dimanche",
      type: "HEBDO_SUNDAY",
      status: "ACTIVE",
      startDate,
      isPrivate: false,
      privateApprovalStatus: "APPROVED",
      softDeletedAt: null,
      memberships: [
        {
          id: "mem-unpaid",
          userId: "u-unpaid",
          status: "APPROVED",
          user: { id: "u-unpaid", name: "Eve", email: "eve@test.com", preferredLang: "fr", isBanned: false },
          slots: [
            {
              id: "slot-1",
              officialPosition: 1,
              ballDrawn: 1,
              fines: [{ id: "f-1", amount: 500, paidAmount: 0, status: "UNPAID" }],
            },
          ],
        },
        {
          id: "mem-clean",
          userId: "u-clean",
          status: "APPROVED",
          user: { id: "u-clean", name: "Bob", email: "bob@test.com", preferredLang: "fr", isBanned: false },
          slots: [
            {
              id: "slot-2",
              officialPosition: 2,
              ballDrawn: 2,
              fines: [],
            },
          ],
        },
      ],
    });

    // Not on last day (2026-12-06 = round 1) -> 0 warnings
    const day1Res = await notifyLastDayUnpaidFinesForSession(
      "sess-lastday",
      new Date("2026-12-06T09:00:00.000Z"),
    );
    expect(day1Res.warnedCount).toBe(0);

    // On last day (Sunday 2026-12-13) -> warns u-unpaid ONLY, not u-clean
    const lastDayRes = await notifyLastDayUnpaidFinesForSession(
      "sess-lastday",
      new Date("2026-12-13T09:00:00.000Z"),
    );
    expect(lastDayRes.warnedCount).toBe(1);
    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "u-unpaid",
          messageKey: "lastDayUnpaidFinesWarning",
          actionUrl: "/fines",
        }),
      }),
    );
    expect(sendEmailSafe).toHaveBeenCalledTimes(1);
  });

  it("removes unpaid-fine members at cycle completion while keeping & notifying fine-free members", async () => {
    const startDate = new Date("2026-12-06T00:00:00.000Z");

    prismaMock.tontineSession.findUnique.mockResolvedValue({
      id: "sess-end",
      title: "Tontine Dimanche",
      type: "HEBDO_SUNDAY",
      status: "ACTIVE",
      startDate,
      isPrivate: false,
      privateApprovalStatus: "APPROVED",
      softDeletedAt: null,
      creatorId: null,
      memberships: [
        {
          id: "mem-unpaid",
          userId: "u-unpaid",
          status: "APPROVED",
          user: { id: "u-unpaid", name: "Eve", email: "eve@test.com", preferredLang: "fr", isBanned: false },
          slots: [
            {
              id: "slot-1",
              officialPosition: 1,
              ballDrawn: 1,
              fines: [{ id: "f-1", amount: 1000, paidAmount: 0, status: "UNPAID" }],
            },
          ],
        },
        {
          id: "mem-clean",
          userId: "u-clean",
          status: "APPROVED",
          user: { id: "u-clean", name: "Bob", email: "bob@test.com", preferredLang: "fr", isBanned: false },
          slots: [
            {
              id: "slot-2",
              officialPosition: 2,
              ballDrawn: 2,
              fines: [{ id: "f-2", amount: 500, paidAmount: 500, status: "PAID" }],
            },
          ],
        },
      ],
    });

    // Monday 2026-12-14 -> cycle has finished (last round was Sunday 2026-12-13)
    const result = await enforceCycleCompletionForSession(
      "sess-end",
      new Date("2026-12-14T08:00:00.000Z"),
    );

    expect(result.isFinished).toBe(true);
    expect(result.removedCount).toBe(1);
    expect(result.retainedNotifiedCount).toBe(1);

    // Unpaid-fine member is set to REJECTED with auto-removal marker
    expect(prismaMock.membership.update).toHaveBeenCalledTimes(1);
    expect(prismaMock.membership.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "mem-unpaid" },
        data: expect.objectContaining({
          status: "REJECTED",
          rejectionReason: expect.stringContaining("AUTO_REMOVED_UNPAID_FINES"),
        }),
      }),
    );

    // Fine-free member stays APPROVED and gets cycleEndStayOrLeave notification
    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "u-clean",
          messageKey: "cycleEndStayOrLeave",
          actionUrl: "/sessions/sess-end",
        }),
      }),
    );

    expect(
      isAutoRemovedForUnpaidFines("AUTO_REMOVED_UNPAID_FINES: Retiré automatiquement..."),
    ).toBe(true);
  });

  it("waits until the last person has received a CONFIRMED full payout before marking cycle finished", async () => {
    const startDate = new Date("2026-12-06T00:00:00.000Z");

    const baseSession = {
      id: "sess-partial",
      title: "Tontine Complète",
      type: "HEBDO_SUNDAY",
      status: "ACTIVE",
      startDate,
      isPrivate: false,
      privateApprovalStatus: "APPROVED",
      softDeletedAt: null,
      creatorId: null,
      memberships: [
        {
          id: "mem-1",
          userId: "u-1",
          status: "APPROVED",
          user: { id: "u-1", name: "Alice", email: "alice@test.com", preferredLang: "fr", isBanned: false },
          slots: [{ id: "slot-1", officialPosition: 1, ballDrawn: 1, fines: [] }],
        },
        {
          id: "mem-2",
          userId: "u-2",
          status: "APPROVED",
          user: { id: "u-2", name: "Bob", email: "bob@test.com", preferredLang: "fr", isBanned: false },
          slots: [{ id: "slot-2", officialPosition: 2, ballDrawn: 2, fines: [] }],
        },
      ],
    };

    // Even after last date (Monday Dec 14), if slot-2 only has RELEASED (partial payout), NOT finished yet
    prismaMock.tontineSession.findUnique.mockResolvedValue({
      ...baseSession,
      payouts: [
        { membershipSlotId: "slot-1", status: "CONFIRMED" },
        { membershipSlotId: "slot-2", status: "RELEASED" },
      ],
    });

    const partialRes = await enforceCycleCompletionForSession(
      "sess-partial",
      new Date("2026-12-14T08:00:00.000Z"),
    );
    expect(partialRes.isFinished).toBe(false);
    expect(partialRes.retainedNotifiedCount).toBe(0);

    // Once slot-2 becomes CONFIRMED (100% eaten), cycle finishes immediately & notifies members
    prismaMock.tontineSession.findUnique.mockResolvedValue({
      ...baseSession,
      payouts: [
        { membershipSlotId: "slot-1", status: "CONFIRMED" },
        { membershipSlotId: "slot-2", status: "CONFIRMED" },
      ],
    });

    const completedRes = await enforceCycleCompletionForSession(
      "sess-partial",
      new Date("2026-12-13T19:00:00.000Z"),
    );
    expect(completedRes.isFinished).toBe(true);
    expect(completedRes.retainedNotifiedCount).toBe(2);
  });
});
