import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockFindUniqueSession,
  mockFindManySlots,
  mockFindFirstPayout,
  mockFindManyContributions,
  mockAggregateContributions,
  mockFindManyFines,
  mockTransaction,
  mockCreditWalletTx,
  mockDeductLoansTx,
  mockScheduleInApp,
  mockSendEmailSafe,
  mockEnforceCycleEnd,
} = vi.hoisted(() => ({
  mockFindUniqueSession: vi.fn(),
  mockFindManySlots: vi.fn(),
  mockFindFirstPayout: vi.fn(),
  mockFindManyContributions: vi.fn(),
  mockAggregateContributions: vi.fn(),
  mockFindManyFines: vi.fn(),
  mockTransaction: vi.fn(),
  mockCreditWalletTx: vi.fn(),
  mockDeductLoansTx: vi.fn(),
  mockScheduleInApp: vi.fn().mockResolvedValue(undefined),
  mockSendEmailSafe: vi.fn().mockResolvedValue(undefined),
  mockEnforceCycleEnd: vi.fn().mockResolvedValue({ isFinished: false }),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    tontineSession: { findUnique: mockFindUniqueSession },
    membershipSlot: {
      findMany: mockFindManySlots,
      findUnique: vi.fn(),
    },
    payout: {
      findFirst: mockFindFirstPayout,
    },
    contribution: {
      findMany: mockFindManyContributions,
      aggregate: mockAggregateContributions,
    },
    fine: {
      findMany: mockFindManyFines,
    },
    $transaction: mockTransaction,
  },
}));

vi.mock("@/lib/wallet-ledger", () => ({
  creditWalletTx: mockCreditWalletTx,
}));

vi.mock("@/lib/loans", () => ({
  deductActiveLoansFromPayoutTx: mockDeductLoansTx,
}));

vi.mock("@/lib/notifications/dispatch", () => ({
  scheduleInAppNotifications: mockScheduleInApp,
}));

vi.mock("@/lib/email/resend", () => ({
  sendEmailSafe: mockSendEmailSafe,
}));

vi.mock("@/lib/email/template", () => ({
  renderBrandedEmailHtml: vi.fn(({ title, bodyText }) => `${title}\n${bodyText}`),
}));

vi.mock("@/lib/cycle-fines-lifecycle", () => ({
  enforceCycleCompletionForSession: mockEnforceCycleEnd,
}));

import { prisma } from "@/lib/prisma";
import { maybeAutoCreditPayoutForCycle } from "@/lib/execute-wallet-payout";
import { getSessionActiveRoundAndDueDate, getSlotNextUnpaidDueDate } from "@/lib/tontine-engine";
import { getBeneficiaryFeeShareRatio } from "@/lib/private-tontine-finance";

describe("Wallet auto-payout lifecycle (public & private, before & after 18:31)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDeductLoansTx.mockImplementation(async (_tx, opts) => ({
      remainingNetPayout: opts.availableNetPayout,
      totalLoanDeducted: 0,
    }));
    mockCreditWalletTx.mockResolvedValue({ balanceAfter: 10000 });
    mockFindManyFines.mockResolvedValue([]);
  });

  it("uses 25% fee share for public sessions and configured pct for private sessions", () => {
    expect(getBeneficiaryFeeShareRatio({ isPrivate: false, privateAdditionalFeePayoutPct: 80 })).toBe(0.25);
    expect(getBeneficiaryFeeShareRatio({ isPrivate: true, privateAdditionalFeePayoutPct: null })).toBe(1);
    expect(getBeneficiaryFeeShareRatio({ isPrivate: true, privateAdditionalFeePayoutPct: 60 })).toBe(0.6);
  });

  it("credits 100% immediately BEFORE 18:31 in a private session even when ballDrawn is null, splitting creator fees", async () => {
    const dueDate = new Date("2026-12-20T00:00:00.000Z");
    const beforeCutoff = new Date("2026-12-20T10:00:00.000Z"); // 11:00 WAT (< 18:31)

    const sessionObj = {
      id: "sess-priv",
      title: "Privée Famille",
      type: "HEBDO_SUNDAY",
      status: "ACTIVE",
      amount: 10000,
      fee: 100,
      startDate: new Date("2026-12-20T12:00:00.000Z"),
      isPrivate: true,
      privateApprovalStatus: "APPROVED",
      privateAdditionalFeePayoutPct: 60,
      creatorId: "creator-1",
    };

    mockFindUniqueSession.mockResolvedValue(sessionObj);

    const slot1 = {
      id: "slot-1",
      beneficiaryName: "Alice",
      officialPosition: 1,
      ballDrawn: null,
      payouts: [],
      membershipId: "mem-1",
      membership: {
        id: "mem-1",
        tontineSessionId: "sess-priv",
        userId: "user-1",
        user: { id: "user-1", name: "Alice", email: "alice@test.cm", preferredLang: "fr" },
        tontineSession: sessionObj,
      },
    };
    const slot2 = { id: "slot-2", officialPosition: 2, ballDrawn: null, payouts: [] };

    mockFindManySlots
      .mockResolvedValueOnce([slot1, slot2]) // approvedSlots in maybeAutoCredit
      .mockResolvedValueOnce([slot1, slot2]) // approvedSlots in findDesignatedSlotForCycleDate
      .mockResolvedValueOnce([{ id: "slot-1" }, { id: "slot-2" }]) // approvedSlots in executeWalletPayoutForSlot
      .mockResolvedValueOnce([{ id: "slot-1", beneficiaryName: "Alice", contributions: [{ id: "c1" }] }]); // computePayoutPreview memberSlots

    vi.mocked(prisma.membershipSlot.findUnique).mockResolvedValue(slot1 as never);
    mockFindFirstPayout.mockResolvedValue(null);
    mockFindManyContributions
      .mockResolvedValueOnce([{ membershipSlotId: "slot-1" }, { membershipSlotId: "slot-2" }])
      .mockResolvedValueOnce([
        { membershipSlotId: "slot-1", amountPaid: 10000, feePaid: 100 },
        { membershipSlotId: "slot-2", amountPaid: 10000, feePaid: 100 },
      ]);
    mockAggregateContributions.mockResolvedValue({
      _sum: { amountPaid: 20000, feePaid: 200 },
    });

    const createdPayout = { id: "payout-priv-1", status: "CONFIRMED", netPayout: 20120, pot: 20120 };
    mockTransaction.mockImplementation(async (cb) => {
      const tx = {
        payout: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockResolvedValue(createdPayout),
          update: vi.fn(),
        },
        contribution: { upsert: vi.fn() },
        walletTransaction: { findMany: vi.fn().mockResolvedValue([]) },
      };
      return cb(tx);
    });

    const res = await maybeAutoCreditPayoutForCycle("sess-priv", dueDate, beforeCutoff);

    expect(res.triggered).toBe(true);
    expect(res.isPartial).toBe(false);
    // 2 * 10 000 + 60% of 200 = 20 120 FCFA to beneficiary; 40% of 200 = 80 FCFA to creator
    expect(res.netPayout).toBe(20120);
    expect(mockCreditWalletTx).toHaveBeenCalledTimes(2);
    expect(mockCreditWalletTx).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({ userId: "user-1", amount: 20120, type: "PAYOUT" }),
    );
    expect(mockCreditWalletTx).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({ userId: "creator-1", amount: 80, type: "PAYOUT" }),
    );
  });

  it("credits Stage-1 partial pot at 18:31 and credits Stage-2 supplement when latecomer finishes", async () => {
    const dueDate = new Date("2026-12-20T00:00:00.000Z");
    const afterCutoff = new Date("2026-12-20T17:35:00.000Z"); // 18:35 WAT (>= 18:31)

    const sessionObj = {
      id: "sess-pub",
      title: "Hebdo Dimanche",
      type: "HEBDO_SUNDAY",
      status: "ACTIVE",
      amount: 2500,
      fee: 100,
      startDate: new Date("2026-12-20T12:00:00.000Z"),
      isPrivate: false,
      privateApprovalStatus: null,
      privateAdditionalFeePayoutPct: 100,
      creatorId: null,
    };

    const slot1 = {
      id: "slot-1",
      beneficiaryName: "Evelyne",
      officialPosition: 1,
      ballDrawn: 1,
      payouts: [],
      membershipId: "mem-1",
      membership: {
        id: "mem-1",
        tontineSessionId: "sess-pub",
        userId: "user-1",
        user: { id: "user-1", name: "Evelyne", email: "eve@test.cm", preferredLang: "fr" },
        tontineSession: sessionObj,
      },
    };
    const slot2 = { id: "slot-2", officialPosition: 2, ballDrawn: 2, payouts: [] };
    const slot3 = { id: "slot-3", officialPosition: 3, ballDrawn: 3, payouts: [] };

    mockFindUniqueSession.mockResolvedValue(sessionObj);
    vi.mocked(prisma.membershipSlot.findUnique).mockResolvedValue(slot1 as never);

    // Stage 1: 2 of 3 paid at 18:35 -> RELEASED for 5050 FCFA (expected 7575, remaining 2525)
    mockFindFirstPayout.mockResolvedValue(null);
    mockFindManySlots
      .mockResolvedValueOnce([slot1, slot2, slot3])
      .mockResolvedValueOnce([slot1, slot2, slot3])
      .mockResolvedValueOnce([{ id: "slot-1" }, { id: "slot-2" }, { id: "slot-3" }]);
    mockFindManyContributions
      .mockResolvedValueOnce([{ membershipSlotId: "slot-1" }, { membershipSlotId: "slot-2" }])
      .mockResolvedValueOnce([
        { membershipSlotId: "slot-1", amountPaid: 2500, feePaid: 100 },
        { membershipSlotId: "slot-2", amountPaid: 2500, feePaid: 100 },
      ]);

    const stage1Payout = { id: "payout-pub-1", status: "RELEASED", pot: 5050, netPayout: 5050 };
    mockTransaction.mockImplementationOnce(async (cb) => {
      const tx = {
        payout: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockResolvedValue(stage1Payout),
        },
        contribution: { upsert: vi.fn() },
      };
      return cb(tx);
    });

    const stage1Res = await maybeAutoCreditPayoutForCycle("sess-pub", dueDate, afterCutoff);
    expect(stage1Res.triggered).toBe(true);
    expect(stage1Res.isPartial).toBe(true);
    expect(stage1Res.netPayout).toBe(5050);
    expect(stage1Res.remainingExpected).toBe(2525);

    // Stage 2: Latecomer (slot-3) pays -> RELEASED -> CONFIRMED, credits 2525 FCFA supplement
    const existingReleased = {
      id: "payout-pub-1",
      status: "RELEASED",
      membershipSlotId: "slot-1",
      pot: 5050,
      netPayout: 5050,
      deducted: 0,
      createdAt: afterCutoff,
    };
    mockFindFirstPayout.mockResolvedValue(existingReleased);
    mockFindManySlots
      .mockResolvedValueOnce([slot1, slot2, slot3])
      .mockResolvedValueOnce([{ id: "slot-1" }, { id: "slot-2" }, { id: "slot-3" }]);
    mockFindManyContributions
      .mockResolvedValueOnce([
        { membershipSlotId: "slot-1" },
        { membershipSlotId: "slot-2" },
        { membershipSlotId: "slot-3" },
      ])
      .mockResolvedValueOnce([
        { membershipSlotId: "slot-1", amountPaid: 2500, feePaid: 100 },
        { membershipSlotId: "slot-2", amountPaid: 2500, feePaid: 100 },
        { membershipSlotId: "slot-3", amountPaid: 2500, feePaid: 100 },
      ]);

    const txUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const txUpdate = vi.fn().mockResolvedValue({ ...existingReleased, status: "CONFIRMED", pot: 7575, netPayout: 7575 });
    mockTransaction.mockImplementationOnce(async (cb) => {
      const tx = {
        payout: {
          updateMany: txUpdateMany,
          findUnique: vi.fn().mockResolvedValue(existingReleased),
          update: txUpdate,
        },
      };
      return cb(tx);
    });

    const stage2Res = await maybeAutoCreditPayoutForCycle(
      "sess-pub",
      dueDate,
      new Date("2026-12-21T10:00:00.000Z"),
    );

    expect(stage2Res.triggered).toBe(true);
    expect(stage2Res.isPartial).toBe(false);
    expect(stage2Res.remainingExpected).toBe(0);
    expect(stage2Res.netPayout).toBe(2525);
    expect(mockCreditWalletTx).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: "user-1", amount: 2525, type: "PAYOUT" }),
    );
  });

  it("advances session active round past 18:31 for on-time members while pinning latecomers on the missed date", () => {
    const startDate = new Date("2026-12-06T12:00:00.000Z"); // Sunday Dec 6
    const afterDec6Cutoff = new Date("2026-12-06T18:00:00.000Z"); // 19:00 WAT Dec 6 (>= 18:31)

    const sessionRound = getSessionActiveRoundAndDueDate({
      type: "HEBDO_SUNDAY",
      startDate,
      maxPosition: 4,
      releasedPayoutDates: [new Date("2026-12-06T00:00:00.000Z")],
      now: afterDec6Cutoff,
    });
    expect(sessionRound.round).toBe(2);
    expect(sessionRound.dueDate.toISOString().slice(0, 10)).toBe("2026-12-13");

    const onTimeSlot = getSlotNextUnpaidDueDate({
      type: "HEBDO_SUNDAY",
      startDate,
      maxPosition: 4,
      paidDueDates: ["2026-12-06T00:00:00.000Z"],
    });
    expect(onTimeSlot.round).toBe(2);
    expect(onTimeSlot.dueDate?.toISOString().slice(0, 10)).toBe("2026-12-13");

    const latecomerSlot = getSlotNextUnpaidDueDate({
      type: "HEBDO_SUNDAY",
      startDate,
      maxPosition: 4,
      paidDueDates: [],
    });
    expect(latecomerSlot.round).toBe(1);
    expect(latecomerSlot.dueDate?.toISOString().slice(0, 10)).toBe("2026-12-06");
  });
});
