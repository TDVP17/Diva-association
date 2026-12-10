import { describe, expect, it, vi, beforeEach } from "vitest";

const {
  authMock,
  findUniqueUserMock,
  findFirstUserMock,
  updateUserMock,
  transactionMock,
  debitWalletTxMock,
  creditWalletTxMock,
  scheduleInAppNotificationsMock,
  sendEmailSafeMock,
  logAuditMock,
} = vi.hoisted(() => ({
  authMock: vi.fn(),
  findUniqueUserMock: vi.fn(),
  findFirstUserMock: vi.fn(),
  updateUserMock: vi.fn(),
  transactionMock: vi.fn(),
  debitWalletTxMock: vi.fn(),
  creditWalletTxMock: vi.fn(),
  scheduleInAppNotificationsMock: vi.fn(async (_p: unknown) => 2),
  sendEmailSafeMock: vi.fn(async (_to: string, _subject: string, _html: string) => ({ success: true })),
  logAuditMock: vi.fn(async (_p: unknown) => undefined),
}));

vi.mock("@/auth", () => ({
  auth: authMock,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: findUniqueUserMock,
      findFirst: findFirstUserMock,
      update: updateUserMock,
    },
    $transaction: transactionMock,
  },
}));

vi.mock("@/lib/wallet-ledger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/wallet-ledger")>();
  return {
    ...actual,
    debitWalletTx: debitWalletTxMock,
    creditWalletTx: creditWalletTxMock,
  };
});

vi.mock("@/lib/notifications/dispatch", () => ({
  scheduleInAppNotifications: scheduleInAppNotificationsMock,
}));

vi.mock("@/lib/email/resend", () => ({
  sendEmailSafe: sendEmailSafeMock,
}));

vi.mock("@/lib/audit", () => ({
  logAudit: logAuditMock,
}));

import { GET as lookupGET } from "@/app/api/wallet/transfer/lookup/route";
import { POST as transferPOST } from "@/app/api/wallet/transfer/route";

describe("wallet-to-wallet transfer routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({
      user: { id: "sender-1", role: "MEMBER", name: "Valentine" },
    });
  });

  it("lookup rejects self-transfer and returns verified recipient info", async () => {
    findFirstUserMock.mockResolvedValueOnce({
      id: "sender-1",
      name: "Valentine",
      memberCode: "DIVA-0001",
      avatar: null,
      isBanned: false,
    });
    const selfRes = await lookupGET(
      new Request("https://divaasso.com/api/wallet/transfer/lookup?code=DIVA-0001"),
    );
    expect(selfRes.status).toBe(400);

    findFirstUserMock.mockResolvedValueOnce({
      id: "recv-2",
      name: "Ariane",
      memberCode: "DIVA-0002",
      avatar: null,
      isBanned: false,
    });
    const okRes = await lookupGET(
      new Request("https://divaasso.com/api/wallet/transfer/lookup?code=DIVA-0002"),
    );
    expect(okRes.status).toBe(200);
    const okJson = await okRes.json();
    expect(okJson.recipient).toEqual({
      id: "recv-2",
      name: "Ariane",
      memberCode: "DIVA-0002",
      avatar: null,
    });
  });

  it("blocks transfer when wallet balance is insufficient", async () => {
    findUniqueUserMock.mockResolvedValue({
      id: "sender-1",
      name: "Valentine",
      email: "val@example.com",
      memberCode: "DIVA-0001",
      isBanned: false,
      preferredLang: "fr",
      walletBalance: 1000,
      walletPinHash: null,
      walletPinFailedAttempts: 0,
      walletPinLockedUntil: null,
    });
    findFirstUserMock.mockResolvedValue({
      id: "recv-2",
      name: "Ariane",
      email: "ariane@example.com",
      memberCode: "DIVA-0002",
      isBanned: false,
      preferredLang: "fr",
    });

    const res = await transferPOST(
      new Request("https://divaasso.com/api/wallet/transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipientCode: "DIVA-0002", amount: 5000 }),
      }),
    );

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("Solde insuffisant");
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("executes atomic debit & credit and emails both sender and recipient with exact new balances", async () => {
    findUniqueUserMock.mockResolvedValue({
      id: "sender-1",
      name: "Valentine",
      email: "val@example.com",
      phone: "699111111",
      memberCode: "DIVA-0001",
      isBanned: false,
      preferredLang: "fr",
      walletBalance: 15000,
      walletPinHash: null,
      walletPinFailedAttempts: 0,
      walletPinLockedUntil: null,
    });
    findFirstUserMock.mockResolvedValue({
      id: "recv-2",
      name: "Ariane",
      email: "ariane@example.com",
      phone: "677222222",
      memberCode: "DIVA-0002",
      isBanned: false,
      preferredLang: "fr",
    });

    debitWalletTxMock.mockResolvedValue({
      transactionId: "wtx-out-1",
      balanceBefore: 15000,
      balanceAfter: 10000,
      reference: "WLT-OUT-1",
    });
    creditWalletTxMock.mockResolvedValue({
      transactionId: "wtx-in-2",
      balanceBefore: 2000,
      balanceAfter: 7000,
      reference: "WLT-IN-2",
    });
    transactionMock.mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => cb({}));

    const res = await transferPOST(
      new Request("https://divaasso.com/api/wallet/transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipientCode: "DIVA-0002", amount: 5000 }),
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.newBalance).toBe(10000);
    expect(debitWalletTxMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: "sender-1",
        amount: 5000,
        type: "TRANSFER_OUT",
        metadata: expect.objectContaining({ phone: "677222222", recipientPhone: "677222222" }),
      }),
    );
    expect(creditWalletTxMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: "recv-2",
        amount: 5000,
        type: "TRANSFER_IN",
        metadata: expect.objectContaining({ phone: "699111111", senderPhone: "699111111" }),
      }),
    );

    expect(sendEmailSafeMock).toHaveBeenCalledTimes(2);
    const senderEmail = sendEmailSafeMock.mock.calls.find((c) => c[0] === "val@example.com")!;
    const recvEmail = sendEmailSafeMock.mock.calls.find((c) => c[0] === "ariane@example.com")!;
    expect(senderEmail[2]).toContain("Ariane");
    expect(senderEmail[2]).toContain("10");
    expect(recvEmail[2]).toContain("Valentine");
    expect(recvEmail[2]).toContain("7");
  });
});
