import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/require-admin";
import { getBeneficiaryFeeShareRatio } from "@/lib/private-tontine-finance";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { id: tontineSessionId } = await params;

  const [sessionInfo, approvedSlotCount, claims] = await Promise.all([
    prisma.tontineSession.findUnique({
      where: { id: tontineSessionId },
      select: {
        amount: true,
        fee: true,
        isPrivate: true,
        privateAdditionalFeePayoutPct: true,
      },
    }),
    prisma.membershipSlot.count({
      where: { membership: { tontineSessionId, status: "APPROVED" } },
    }),
    prisma.payout.findMany({
      where: { tontineSessionId },
      include: { membershipSlot: { include: { membership: { include: { user: true } } } } },
      orderBy: [{ dueDate: "desc" }, { detailsSubmittedAt: "desc" }],
    }),
  ]);

  const perSlotAmount = Number(sessionInfo?.amount ?? 0);
  const perSlotFee = Number(sessionInfo?.fee ?? 0);
  const feeRatio = sessionInfo ? getBeneficiaryFeeShareRatio(sessionInfo) : 0.25;
  const slotCount = approvedSlotCount > 0 ? approvedSlotCount : 1;
  const expectedTotalPot = Math.round(slotCount * (perSlotAmount + perSlotFee * feeRatio));

  const claimUserIds = Array.from(
    new Set(claims.map((c) => c.membershipSlot.membership.userId)),
  );
  const payoutTxs = claimUserIds.length
    ? await prisma.walletTransaction.findMany({
        where: {
          userId: { in: claimUserIds },
          type: "PAYOUT",
        },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          userId: true,
          amount: true,
          description: true,
          metadata: true,
          createdAt: true,
        },
      })
    : [];

  return NextResponse.json({
    claims: claims.map((c) => {
      const creditsForClaim = payoutTxs
        .filter((tx) => {
          if (tx.userId !== c.membershipSlot.membership.userId) return false;
          const meta = tx.metadata as Record<string, unknown> | null;
          return meta?.payoutId === c.id && meta?.role !== "CREATOR_FEE";
        })
        .map((tx) => {
          const meta = tx.metadata as Record<string, unknown> | null;
          return {
            id: tx.id,
            amount: Number(tx.amount),
            stage: typeof meta?.stage === "string" ? meta.stage : null,
            description: tx.description,
            createdAt: tx.createdAt.toISOString(),
          };
        });

      return {
        id: c.id,
        status: c.status,
        dueDate: c.dueDate.toISOString(),
        membershipSlotId: c.membershipSlotId,
        beneficiaryName: c.membershipSlot.beneficiaryName,
        memberName: c.membershipSlot.membership.user.name,
        payoutPhone: c.payoutPhone,
        payoutAccountName: c.payoutAccountName,
        pot: c.pot ? Number(c.pot) : null,
        deducted: c.deducted ? Number(c.deducted) : 0,
        netPayout: c.netPayout ? Number(c.netPayout) : null,
        expectedTotalPot,
        fapshiTransId: c.fapshiTransId,
        detailsSubmittedAt: c.detailsSubmittedAt.toISOString(),
        releasedAt: c.releasedAt?.toISOString() ?? null,
        memberConfirmedAt: c.memberConfirmedAt?.toISOString() ?? null,
        confirmedByAdmin: c.confirmedByAdmin,
        walletCredits: creditsForClaim,
      };
    }),
  });
}
