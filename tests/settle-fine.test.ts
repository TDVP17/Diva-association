import { describe, it, expect, vi, beforeEach } from "vitest";

const fineUpdateMany = vi.fn();
const fineUpdate = vi.fn();
const tontineFindUnique = vi.fn();
const payoutFindFirst = vi.fn();
const slotFindFirst = vi.fn();
const userFindUnique = vi.fn();
const transaction = vi.fn();
const creditWalletTx = vi.fn();
const sendEmailSafe = vi.fn();
const scheduleInAppNotifications = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    fine: {
      updateMany: (...a: unknown[]) => fineUpdateMany(...a),
      update: (...a: unknown[]) => fineUpdate(...a),
    },
    tontineSession: { findUnique: (...a: unknown[]) => tontineFindUnique(...a) },
    payout: { findFirst: (...a: unknown[]) => payoutFindFirst(...a) },
    membershipSlot: { findFirst: (...a: unknown[]) => slotFindFirst(...a) },
    user: { findUnique: (...a: unknown[]) => userFindUnique(...a) },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => transaction(fn),
  },
}));

vi.mock("@/lib/wallet-ledger", () => ({
  creditWalletTx: (...a: unknown[]) => creditWalletTx(...a),
}));

vi.mock("@/lib/email/resend", () => ({
  sendEmailSafe: (...a: unknown[]) => sendEmailSafe(...a),
}));

vi.mock("@/lib/notifications/dispatch", () => ({
  scheduleInAppNotifications: (...a: unknown[]) => scheduleInAppNotifications(...a),
}));

import { creditLateBeneficiaryWithHalfFine, settleFine } from "@/lib/settle-fine";

describe("creditLateBeneficiaryWithHalfFine", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fineUpdateMany.mockResolvedValue({ count: 1 });
    tontineFindUnique.mockResolvedValue({
      id: "sess-1",
      type: "HEBDO_SUNDAY",
      startDate: new Date("2026-11-01T12:00:00Z"),
      isPrivate: false,
      creatorId: null,
      privatePenaltyBeneficiaryPct: null,
    });
    payoutFindFirst.mockResolvedValue({
      membershipSlot: {
        membership: {
          user: {
            id: "user-eve",
            name: "Eve",
            email: "eve@example.com",
            preferredLang: "fr",
          },
        },
      },
    });
    slotFindFirst.mockResolvedValue(null);
    userFindUnique.mockResolvedValue(null);
    transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn({}));
    creditWalletTx.mockResolvedValue({ reference: "IND-1", balanceAfter: 250 });
    sendEmailSafe.mockResolvedValue(undefined);
    scheduleInAppNotifications.mockResolvedValue(1);
  });

  it("credits 50% of a paid fine to the delayed beneficiary wallet and sends both in-app and email notifications", async () => {
    const credited = await creditLateBeneficiaryWithHalfFine({
      tontineSessionId: "sess-1",
      dueDate: new Date("2026-11-29T00:00:00Z"),
      fineAmount: 500,
      finePayerName: "Paul Retard",
      sessionTitle: "Chaque dimanche",
      fineId: "fine-1",
    });

    expect(credited).toBe(250);
    expect(fineUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "fine-1", status: "PAID", penaltyDistributedAt: null }),
      }),
    );
    expect(creditWalletTx).toHaveBeenCalledTimes(1);
    expect(creditWalletTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: "user-eve",
        amount: 250,
        type: "PAYOUT",
      }),
    );
    expect(scheduleInAppNotifications).toHaveBeenCalledWith(
      expect.objectContaining({
        tontineSessionId: "sess-1",
        type: "PAYMENT_SUCCESS",
        recipients: [
          expect.objectContaining({
            userId: "user-eve",
            actionUrl: "/wallet",
          }),
        ],
      }),
    );
    expect(sendEmailSafe).toHaveBeenCalledTimes(1);
    expect(sendEmailSafe.mock.calls[0][0]).toBe("eve@example.com");
    expect(sendEmailSafe.mock.calls[0][1]).toContain("Indemnité de retard");
  });

  it("does not double-distribute if fine penaltyDistributedAt was already claimed", async () => {
    fineUpdateMany.mockResolvedValue({ count: 0 });

    const credited = await creditLateBeneficiaryWithHalfFine({
      tontineSessionId: "sess-1",
      dueDate: new Date("2026-11-29T00:00:00Z"),
      fineAmount: 500,
      finePayerName: "Paul Retard",
      sessionTitle: "Chaque dimanche",
      fineId: "fine-1",
    });

    expect(credited).toBe(0);
    expect(creditWalletTx).not.toHaveBeenCalled();
    expect(scheduleInAppNotifications).not.toHaveBeenCalled();
    expect(sendEmailSafe).not.toHaveBeenCalled();
  });

  it("credits delayed beneficiary via round matching when no payout record exists yet", async () => {
    payoutFindFirst.mockResolvedValue(null);
    slotFindFirst.mockResolvedValue({
      membership: {
        user: {
          id: "user-delayed",
          name: "Marie",
          email: "marie@example.com",
          preferredLang: "fr",
        },
      },
    });

    const credited = await creditLateBeneficiaryWithHalfFine({
      tontineSessionId: "sess-1",
      dueDate: new Date("2026-11-15T00:00:00Z"), // Round 3 from 2026-11-01
      fineAmount: 1000,
      finePayerName: "Jean",
      sessionTitle: "Chaque dimanche",
      fineId: "fine-2",
    });

    expect(credited).toBe(500);
    expect(slotFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ officialPosition: 3 }),
      }),
    );
    expect(creditWalletTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: "user-delayed",
        amount: 500,
      }),
    );
  });

  it("splits private tontine fine according to privatePenaltyBeneficiaryPct between beneficiary and creator", async () => {
    tontineFindUnique.mockResolvedValue({
      id: "sess-priv",
      type: "HEBDO_SUNDAY",
      startDate: new Date("2026-11-01T12:00:00Z"),
      isPrivate: true,
      creatorId: "creator-1",
      privatePenaltyBeneficiaryPct: 70,
    });
    userFindUnique.mockResolvedValue({
      email: "creator@example.com",
      name: "Valentinie",
      preferredLang: "fr",
    });

    const credited = await creditLateBeneficiaryWithHalfFine({
      tontineSessionId: "sess-priv",
      dueDate: new Date("2026-11-29T00:00:00Z"),
      fineAmount: 1000,
      finePayerName: "Paul",
      sessionTitle: "Cercle Privé",
      fineId: "fine-3",
    });

    expect(credited).toBe(700);
    expect(creditWalletTx).toHaveBeenCalledTimes(2);
    expect(creditWalletTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: "user-eve", amount: 700 }),
    );
    expect(creditWalletTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: "creator-1", amount: 300 }),
    );
    expect(scheduleInAppNotifications).toHaveBeenCalledTimes(2);
    expect(sendEmailSafe).toHaveBeenCalledTimes(2);
  });

  it("settleFine credits 50% of remaining amount only after partial wallet payment", async () => {
    fineUpdate.mockResolvedValue({ id: "fine-partial", status: "PAID" });

    await settleFine({
      id: "fine-partial",
      amount: 1000 as unknown as import("@/generated/prisma/client").Fine["amount"],
      paidAmount: 400 as unknown as import("@/generated/prisma/client").Fine["paidAmount"],
      dueDate: new Date("2026-11-29T00:00:00Z"),
      status: "UNPAID",
      membershipSlotId: "slot-1",
      fapshiTxRef: "tx-1",
      payerPhone: "670000000",
      failureReason: null,
      penaltyDistributedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      membershipSlot: {
        id: "slot-1",
        membershipId: "mem-1",
        beneficiaryName: "Paul",
        officialPosition: 2,
        ballDrawn: 2,
        createdAt: new Date(),
        membership: {
          id: "mem-1",
          userId: "u-paul",
          tontineSessionId: "sess-1",
          status: "APPROVED",
          slotCount: 1,
          rejectionReason: null,
          joinedAt: new Date(),
          hiddenByMemberAt: null,
          disclaimerAcceptedAt: null,
          user: {
            id: "u-paul",
            name: "Paul Retard",
            email: "paul@example.com",
            preferredLang: "fr",
          } as unknown as import("@/generated/prisma/client").User,
          tontineSession: {
            id: "sess-1",
            title: "Chaque dimanche",
            type: "HEBDO_SUNDAY",
          } as unknown as import("@/generated/prisma/client").TontineSession,
        },
      },
    });

    // Only remaining 600 FCFA should be split -> 50% = 300 FCFA credited to delayed beneficiary
    expect(creditWalletTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: "user-eve",
        amount: 300,
      }),
    );
  });
});

