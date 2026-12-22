import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { getLang } from "@/lib/i18n/get-lang";
import { getUserWalletData } from "@/lib/wallet";
import { getWithdrawalLockStatus } from "@/lib/wallet-pin";
import { getEffectiveWithdrawalLimits } from "@/lib/withdrawal-limits";
import { getFallbackPaymentConfig } from "@/lib/fallback-payment-config";
import { syncLoanPenaltiesForUser } from "@/lib/loans";
import { reconcilePendingFapshiWithdrawals } from "@/lib/wallet-withdrawal-reconcile";
import { isUserWalletWithdrawalBlocked } from "@/lib/wallet-withdrawal-blocks";
import { getBeneficiaryFeeShareRatio } from "@/lib/private-tontine-finance";
import { WalletClient } from "./wallet-client";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function WalletPage() {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/login");
  }
  const userId = session.user.id;
  const lang = await getLang();

  await Promise.all([
    syncLoanPenaltiesForUser(userId).catch(() => {}),
    reconcilePendingFapshiWithdrawals({ userId }).catch(() => {}),
  ]);

  const [
    walletData,
    securityUser,
    savedMethods,
    recentWithdrawals,
    withdrawalLimits,
    operatorConfig,
    activeLoanRows,
    partialPayoutRows,
    walletWithdrawalBlock,
  ] = await Promise.all([
    getUserWalletData(userId, { lang }),
    prisma.user.findUnique({
      where: { id: userId },
      select: { walletPinHash: true, phoneChangedAt: true, stars: true },
    }),
    prisma.savedPaymentMethod.findMany({
      where: { userId },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
    }),
    prisma.walletWithdrawal.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
    getEffectiveWithdrawalLimits(userId),
    getFallbackPaymentConfig(),
    prisma.loan.findMany({
      where: { userId, status: { in: ["ACTIVE", "OVERDUE"] } },
      orderBy: { dueDate: "asc" },
      select: {
        id: true,
        totalDue: true,
        totalPaid: true,
        dueDate: true,
        status: true,
      },
    }),
    prisma.payout.findMany({
      where: {
        membershipSlot: { membership: { userId } },
        status: "RELEASED",
      },
      include: {
        membershipSlot: { select: { beneficiaryName: true } },
        tontineSession: {
          select: {
            id: true,
            title: true,
            type: true,
            amount: true,
            fee: true,
            isPrivate: true,
            privateAdditionalFeePayoutPct: true,
            memberships: {
              where: { status: "APPROVED" },
              select: { slots: { select: { id: true } } },
            },
          },
        },
      },
      orderBy: { releasedAt: "desc" },
    }),
    isUserWalletWithdrawalBlocked(userId),
  ]);

  const partialPayoutItems = await Promise.all(
    partialPayoutRows.map(async (p) => {
      const slotIds = p.tontineSession.memberships.flatMap((m) => m.slots.map((s) => s.id));
      const totalSlots = Math.max(1, slotIds.length);
      const feeRatio = getBeneficiaryFeeShareRatio(p.tontineSession);
      const expectedPot = Math.round(
        totalSlots * (Number(p.tontineSession.amount) + feeRatio * Number(p.tontineSession.fee ?? 0)),
      );
      const collectedPot = Number(p.pot ?? 0);
      const remainingExpected = Math.max(0, expectedPot - collectedPot);
      if (remainingExpected <= 0) return null;

      const dayStart = new Date(p.dueDate);
      dayStart.setUTCHours(dayStart.getUTCHours() - 12);
      const dayEnd = new Date(p.dueDate);
      dayEnd.setUTCHours(dayEnd.getUTCHours() + 36);
      const paidContribs = await prisma.contribution.findMany({
        where: {
          membershipSlotId: { in: slotIds },
          dueDate: { gte: dayStart, lte: dayEnd },
          status: "PAID",
        },
        select: { membershipSlotId: true },
      });
      const paidCount = new Set(paidContribs.map((c) => c.membershipSlotId)).size;
      const lateSlotsCount = Math.max(0, totalSlots - paidCount);

      return {
        id: p.id,
        sessionId: p.tontineSession.id,
        sessionTitle: p.tontineSession.title || p.tontineSession.type,
        beneficiaryName: p.membershipSlot.beneficiaryName,
        creditedAmount: Number(p.netPayout ?? 0),
        expectedPot,
        remainingExpected,
        lateSlotsCount,
      };
    }),
  );
  const activePartialPayouts = partialPayoutItems.filter((x): x is NonNullable<typeof x> => Boolean(x));

  // Prioritize MTN first as requested by user
  const sortedMethods = [...savedMethods].sort((a, b) => {
    if (a.provider === "MTN" && b.provider !== "MTN") return -1;
    if (a.provider !== "MTN" && b.provider === "MTN") return 1;
    return 0;
  });

  const lockStatus = getWithdrawalLockStatus(securityUser?.phoneChangedAt);

  return (
    <main className="px-container-padding pt-stack-gap-md pb-24 max-w-xl mx-auto w-full">
      <WalletClient
        lang={lang}
        initialBalance={walletData.user.walletBalance}
        initialTotalContributed={walletData.totalContributed}
        initialFeePercentage={walletData.feeInfo.percentage}
        isPrivateMember={walletData.feeInfo.isPrivateMember}
        userPhone={walletData.user.phone}
        userName={walletData.user.name}
        userStars={securityUser?.stars ?? 0}
        operations={walletData.operations}
        olderOperationsCount={walletData.olderOperationsCount}
        initialHasPin={Boolean(securityUser?.walletPinHash)}
        withdrawalLockRemainingHours={lockStatus.remainingHours}
        isWalletWithdrawalBlocked={Boolean(walletWithdrawalBlock)}
        walletBlockReason={walletWithdrawalBlock?.reason ?? null}
        withdrawalLimits={{
          minAmount: withdrawalLimits.minAmount,
          maxAmount: withdrawalLimits.maxAmount,
          minTopupAmount: withdrawalLimits.minTopupAmount,
          maxTopupAmount: withdrawalLimits.maxTopupAmount,
        }}
        operatorSuspension={{
          isOrangeSuspended: Boolean(operatorConfig.isOrangeSuspended),
          orangeSuspendedReason: operatorConfig.orangeSuspendedReason ?? "",
          isMtnSuspended: Boolean(operatorConfig.isMtnSuspended),
          mtnSuspendedReason: operatorConfig.mtnSuspendedReason ?? "",
          orangeCashInEnabled: operatorConfig.orangeCashInEnabled ?? true,
          orangeCashOutEnabled: operatorConfig.orangeCashOutEnabled ?? true,
          orangeCashInDisabledReason: operatorConfig.orangeCashInDisabledReason ?? "",
          orangeCashOutDisabledReason: operatorConfig.orangeCashOutDisabledReason ?? "",
          mtnCashInEnabled: operatorConfig.mtnCashInEnabled ?? true,
          mtnCashOutEnabled: operatorConfig.mtnCashOutEnabled ?? true,
          mtnCashInDisabledReason: operatorConfig.mtnCashInDisabledReason ?? "",
          mtnCashOutDisabledReason: operatorConfig.mtnCashOutDisabledReason ?? "",
        }}
        activeLoan={
          activeLoanRows.length > 0
            ? {
              id: activeLoanRows[0].id,
              remainingDue: activeLoanRows.reduce(
                (sum, l) => sum + Math.max(0, Number(l.totalDue) - Number(l.totalPaid || 0)),
                0,
              ),
              dueDate: activeLoanRows[0].dueDate.toISOString(),
              status: activeLoanRows.some((l) => l.status === "OVERDUE")
                ? "OVERDUE"
                : activeLoanRows[0].status,
            }
            : null
        }
        partialPayouts={activePartialPayouts}
        disbursementMethods={sortedMethods.map((m) => ({
          id: m.id,
          provider: m.provider,
          phone: m.phone,
          accountName: m.accountName || walletData.user.name,
          status: m.status,
        }))}
        initialWithdrawals={recentWithdrawals.map((w) => ({
          id: w.id,
          amount: Number(w.amount),
          phone: w.phone,
          provider: w.provider,
          status: w.status,
          requiresAdminApproval: w.requiresAdminApproval,
          rejectionReason: w.rejectionReason,
          createdAt: w.createdAt.toISOString(),
        }))}
      />
    </main>
  );
}
