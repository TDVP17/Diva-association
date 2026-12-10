import { prisma } from "@/lib/prisma";
import { getTontineConfig, computeFeeSplitAmounts } from "@/lib/tontine-engine";
import type { AdminFineDetailRow } from "@/app/admin/analytics/admin-fines-card";

const TONTINE_LABELS: Record<string, string> = {
  HEBDO_SUNDAY: "Cotisation Hebdomadaire",
  MONTHLY_28: "Cotisation Mensuelle (28)",
  MONTHLY_25: "Cotisation Mensuelle (25)",
};

export interface SessionRevenue {
  id: string;
  title: string;
  isPrivate: boolean;
  fees: number;
  fines: number;
  total: number;
  grossReceived: number;
  moneyIn: number;
  moneyOut: number;
  fapshiFee: number;
  divaMargin: number;
  presidentFeeShare: number;
  unpaidFines: number;
  successfulPayments: number;
  pendingPayments: number;
}

export interface RevenueAnalytics {
  // Cotisations Publiques
  public: {
    totalMoneyIn: number;
    totalMoneyOut: number;
    totalFeesIn: number;
    totalFeesOut: number;
    resteFraisAdmin: number;
    balance: number;
  };
  // Cotisations Privées
  private: {
    totalMoneyIn: number;
    totalMoneyOut: number;
    totalFeesIn: number;
    divaMargin2Percent: number;
    creatorRest: number;
    adminRest: number;
  };
  // Portefeuilles des membres
  totalMembersWalletBalance: number;
  totalUsersWithWallet: number;
  wallet: {
    totalBalance: number;
    totalCredited: number;
    totalWithdrawn: number;
    totalContributed: number;
    membersWithBalance: {
      id: string;
      name: string;
      phone: string | null;
      balance: number;
    }[];
  };

  // Globaux
  totalFees: number;
  totalFines: number;
  adminFinesShare: number;
  fineDetails: AdminFineDetailRow[];
  totalRevenue: number;
  totalGrossReceived: number;
  totalPresidentFeeShare: number;
  totalUnpaidFines: number;
  totalSuccessfulPayments: number;
  totalPendingPayments: number;
  sessions: SessionRevenue[];
}

/**
 * Global financial analytics with clear breakdown between:
 * 1. Cotisations Publiques (Total entré, Total sorti, Frais entrés, Frais sortis)
 * 2. Cotisations Privées (Total entré, Total sorti/bouffé, Marge 2% Diva Asso, Reste admin)
 * 3. Total soldes portefeuilles des membres
 */
export async function getRevenueAnalytics(): Promise<RevenueAnalytics> {
  const [
    sessions,
    walletAgg,
    walletDepositAgg,
    walletWithdrawalAgg,
    walletContributionAgg,
    usersWithBalance,
    settledFines,
    indemnityWalletTxs,
  ] = await Promise.all([
    prisma.tontineSession.findMany({
      select: {
        id: true,
        title: true,
        type: true,
        isPrivate: true,
        payouts: {
          where: { status: { in: ["RELEASED", "CONFIRMED"] } },
          select: { netPayout: true, pot: true, deducted: true },
        },
        memberships: {
          select: {
            slots: {
              select: {
                contributions: {
                  select: {
                    status: true,
                    amountPaid: true,
                    feePaid: true,
                    finePaid: true,
                    providerFeeAmount: true,
                    presidentFeeShareAmount: true,
                  },
                },
                fines: { select: { status: true, amount: true } },
              },
            },
          },
        },
      },
      orderBy: { startDate: "desc" },
    }),
    prisma.user.aggregate({
      _sum: { walletBalance: true },
      _count: { id: true },
    }),
    prisma.walletTransaction.aggregate({
      where: {
        status: "COMPLETED",
        type: { in: ["PAYOUT", "DEPOSIT"] },
      },
      _sum: { amount: true },
    }),
    prisma.walletTransaction.aggregate({
      where: {
        status: "COMPLETED",
        type: "WITHDRAWAL",
      },
      _sum: { amount: true },
    }),
    prisma.walletTransaction.aggregate({
      where: {
        status: "COMPLETED",
        type: "CONTRIBUTION",
      },
      _sum: { amount: true },
    }),
    prisma.user.findMany({
      where: {
        walletBalance: { gt: 0 },
      },
      select: {
        id: true,
        name: true,
        phone: true,
        walletBalance: true,
      },
      orderBy: { walletBalance: "desc" },
    }),
    prisma.fine.findMany({
      where: { status: { in: ["PAID", "DEDUCTED"] } },
      include: {
        membershipSlot: {
          include: {
            membership: {
              include: {
                user: { select: { id: true, name: true } },
                tontineSession: {
                  select: {
                    id: true,
                    title: true,
                    type: true,
                    isPrivate: true,
                    privatePenaltyBeneficiaryPct: true,
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { dueDate: "desc" },
    }),
    prisma.walletTransaction.findMany({
      where: {
        type: "PAYOUT",
        status: "COMPLETED",
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            memberships: {
              select: {
                tontineSessionId: true,
                slots: { select: { id: true } },
              },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  const totalMembersWalletBalance = Number(walletAgg._sum.walletBalance || 0);
  const totalUsersWithWallet = walletAgg._count.id;
  const totalCredited = Number(walletDepositAgg._sum.amount || 0);
  const totalWithdrawn = Number(walletWithdrawalAgg._sum.amount || 0);
  const totalContributed = Number(walletContributionAgg._sum.amount || 0);
  const membersWithBalance = usersWithBalance.map((u) => ({
    id: u.id,
    name: u.name,
    phone: u.phone,
    balance: Number(u.walletBalance),
  }));

  const perSession: SessionRevenue[] = sessions.map((s) => {
    const isPrivate = Boolean(s.isPrivate);
    const slots = s.memberships.flatMap((m) => m.slots);
    const contributions = slots.flatMap((slot) => slot.contributions);
    const fines = slots.flatMap((slot) => slot.fines);

    const paid = contributions.filter((c) => c.status === "PAID");
    const pending = contributions.filter((c) => c.status === "PENDING" || c.status === "LATE");

    const moneyIn = paid.reduce((sum, c) => sum + Number(c.amountPaid || 0), 0);
    const fees = paid.reduce((sum, c) => sum + Number(c.feePaid || 0), 0);
    const grossReceived = paid.reduce(
      (sum, c) => sum + Number(c.amountPaid) + Number(c.feePaid) + Number(c.finePaid) + Number(c.providerFeeAmount ?? 0),
      0,
    );

    const moneyOut = s.payouts.reduce((sum, p) => sum + Number(p.netPayout || p.pot || 0), 0);
    const fapshiFee = Math.round(moneyIn * 0.031); // 3.1% Fapshi
    const divaMargin = isPrivate ? Math.round(moneyIn * 0.02) : 0; // 2% marge Diva pour cotisations privées

    const { feeSplit } = getTontineConfig(s.type);
    const presidentAdminFeeShare = feeSplit ? computeFeeSplitAmounts(fees, feeSplit).president : 0;
    const presidentGatewayFeeShare = paid.reduce((sum, c) => sum + Number(c.presidentFeeShareAmount ?? 0), 0);

    const finesCollected = fines
      .filter((f) => f.status === "PAID" || f.status === "DEDUCTED")
      .reduce((sum, f) => sum + Number(f.amount), 0);
    const finesUnpaid = fines.filter((f) => f.status === "UNPAID").reduce((sum, f) => sum + Number(f.amount), 0);

    return {
      id: s.id,
      title: s.title || TONTINE_LABELS[s.type] || s.type,
      isPrivate,
      fees,
      fines: finesCollected,
      total: fees + finesCollected,
      grossReceived,
      moneyIn,
      moneyOut,
      fapshiFee,
      divaMargin,
      presidentFeeShare: presidentAdminFeeShare + presidentGatewayFeeShare,
      unpaidFines: finesUnpaid,
      successfulPayments: paid.length,
      pendingPayments: pending.length,
    };
  });

  // Calculs Cotisations Publiques
  const publicSessions = perSession.filter((s) => !s.isPrivate);
  const publicMoneyIn = publicSessions.reduce((sum, s) => sum + s.moneyIn, 0);
  const publicMoneyOut = publicSessions.reduce((sum, s) => sum + s.moneyOut, 0);
  const publicFeesIn = publicSessions.reduce((sum, s) => sum + s.fees, 0);
  const publicFeesOut = Math.round(publicMoneyIn * 0.031);

  // Calculs Cotisations Privées
  const privateSessions = perSession.filter((s) => s.isPrivate);
  const privateMoneyIn = privateSessions.reduce((sum, s) => sum + s.moneyIn, 0);
  const privateMoneyOut = privateSessions.reduce((sum, s) => sum + s.moneyOut, 0);
  const privateFeesIn = privateSessions.reduce((sum, s) => sum + s.fees, 0);
  const privateDivaMargin = Math.round(privateMoneyIn * 0.02); // 2% net Diva Asso
  const privateAdminRest = Math.max(0, privateMoneyIn - privateMoneyOut);

  const publicResteFraisAdmin = Math.max(0, publicFeesIn - publicFeesOut);

  const delayedBeneficiaryTxs = indemnityWalletTxs.filter((tx) => {
    const meta = (tx.metadata ?? {}) as Record<string, unknown>;
    return meta.role === "delayed_beneficiary";
  });

  const recipientUserIds = [...new Set(delayedBeneficiaryTxs.map((tx) => tx.userId))];
  const indemnityNotifSet = new Set<string>();
  if (recipientUserIds.length > 0) {
    const notifs = await prisma.notification.findMany({
      where: {
        userId: { in: recipientUserIds },
        type: "PAYMENT_SUCCESS",
        actionUrl: "/wallet",
      },
      select: { userId: true, tontineSessionId: true },
    });
    for (const n of notifs) {
      indemnityNotifSet.add(`${n.userId}::${n.tontineSessionId ?? ""}`);
    }
  }

  let adminFinesShare = 0;
  const fineDetails: AdminFineDetailRow[] = settledFines.map((f) => {
    const sess = f.membershipSlot.membership.tontineSession;
    const isPrivate = Boolean(sess.isPrivate);
    const grossAmount = Number(f.amount);
    const indemnityPct = isPrivate
      ? Math.max(0, Math.min(100, Math.round(sess.privatePenaltyBeneficiaryPct ?? 100)))
      : 50;
    const dueDateDay = f.dueDate.toISOString().slice(0, 10);
    const matchedTx =
      f.status === "PAID" && Boolean(f.penaltyDistributedAt)
        ? delayedBeneficiaryTxs.find((tx) => {
            const meta = (tx.metadata ?? {}) as Record<string, unknown>;
            if (meta.tontineSessionId !== sess.id) return false;
            if (typeof meta.fineId === "string" && meta.fineId === f.id) return true;
            if (typeof meta.dueDate === "string" && meta.dueDate.slice(0, 10) === dueDateDay) {
              return true;
            }
            return false;
          })
        : undefined;

    const isDistributed = f.status === "PAID" && Boolean(f.penaltyDistributedAt);
    const indemnityAmount = isDistributed
      ? matchedTx
        ? Number(matchedTx.amount)
        : Math.round((grossAmount * indemnityPct) / 100)
      : 0;
    const rowAdminShare = isPrivate ? 0 : Math.max(0, grossAmount - indemnityAmount);
    adminFinesShare += rowAdminShare;

    const recSlotsCount =
      matchedTx?.user.memberships
        .filter((m) => m.tontineSessionId === sess.id)
        .reduce((acc, m) => acc + m.slots.length, 0) ?? 0;

    return {
      id: f.id,
      sessionTitle: sess.title || TONTINE_LABELS[sess.type] || sess.type,
      isPrivate,
      payerName: f.membershipSlot.membership.user.name,
      slotName: f.membershipSlot.beneficiaryName,
      status: f.status,
      dueDate: f.dueDate.toISOString(),
      grossAmount,
      adminShareAmount: rowAdminShare,
      indemnityPct,
      indemnityAmount,
      indemnityDistributed: isDistributed,
      indemnityDistributedAt: f.penaltyDistributedAt ? f.penaltyDistributedAt.toISOString() : null,
      indemnityRecipientName: matchedTx?.user.name ?? null,
      indemnityRecipientSlotsCount: recSlotsCount,
      notified: matchedTx
        ? indemnityNotifSet.has(`${matchedTx.userId}::${sess.id}`)
        : false,
    };
  });

  return {
    public: {
      totalMoneyIn: publicMoneyIn,
      totalMoneyOut: publicMoneyOut,
      totalFeesIn: publicFeesIn,
      totalFeesOut: publicFeesOut,
      resteFraisAdmin: publicResteFraisAdmin,
      balance: publicMoneyIn - publicMoneyOut,
    },
    private: {
      totalMoneyIn: privateMoneyIn,
      totalMoneyOut: privateMoneyOut,
      totalFeesIn: privateFeesIn,
      divaMargin2Percent: privateDivaMargin,
      creatorRest: privateAdminRest,
      adminRest: privateAdminRest,
    },
    totalMembersWalletBalance,
    totalUsersWithWallet,
    wallet: {
      totalBalance: totalMembersWalletBalance,
      totalCredited,
      totalWithdrawn,
      totalContributed,
      membersWithBalance,
    },
    totalFees: perSession.reduce((sum, s) => sum + s.fees, 0),
    totalFines: perSession.reduce((sum, s) => sum + s.fines, 0),
    adminFinesShare,
    fineDetails,
    totalRevenue: perSession.reduce((sum, s) => sum + s.total, 0),
    totalGrossReceived: perSession.reduce((sum, s) => sum + s.grossReceived, 0),
    totalPresidentFeeShare: perSession.reduce((sum, s) => sum + s.presidentFeeShare, 0),
    totalUnpaidFines: perSession.reduce((sum, s) => sum + s.unpaidFines, 0),
    totalSuccessfulPayments: perSession.reduce((sum, s) => sum + s.successfulPayments, 0),
    totalPendingPayments: perSession.reduce((sum, s) => sum + s.pendingPayments, 0),
    sessions: perSession,
  };
}
