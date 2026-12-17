import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { getLang } from "@/lib/i18n/get-lang";
import { getPrivateTontineRules } from "@/lib/private-tontine-rules";
import { getPrivateTontineConfig } from "@/lib/private-tontine-config";
import { calculatePrivatePlatformFee } from "@/lib/private-tontine-finance";
import { PrivateTontinesClient, type PrivateTontineItem } from "./private-tontines-client";

export default async function PrivateTontinesPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login?callbackUrl=%2Fprivate-tontines");
  const userId = session.user.id;
  const lang = await getLang();

  const [tontines, privateRules, creationConfig, currentUser, allPrivateForGuarantor] = await Promise.all([
    prisma.tontineSession.findMany({
      where: {
        isPrivate: true,
        softDeletedAt: null,
        OR: [
          { creatorId: userId },
          { memberships: { some: { userId } } },
        ],
      },
      include: {
        creator: { select: { id: true, name: true } },
        emergencyFund: {
          include: {
            contributions: {
              include: { user: { select: { id: true, name: true } } },
              orderBy: { createdAt: "desc" },
            },
          },
        },
        memberships: {
          include: {
            user: { select: { id: true, name: true, phone: true } },
            slots: {
              include: {
                contributions: {
                  where: { status: "PAID" },
                  select: { feePaid: true },
                },
                fines: {
                  select: { amount: true, paidAmount: true, status: true },
                },
              },
              orderBy: { officialPosition: "asc" },
            },
          },
          orderBy: { joinedAt: "asc" },
        },
      },
      orderBy: { startDate: "desc" },
    }),
    getPrivateTontineRules(),
    getPrivateTontineConfig(),
    prisma.user.findUnique({
      where: { id: userId },
      select: { name: true, phone: true },
    }),
    prisma.tontineSession.findMany({
      where: { isPrivate: true, softDeletedAt: null },
      include: {
        creator: { select: { id: true, name: true, phone: true, image: true } },
        memberships: { select: { id: true, status: true } },
      },
      orderBy: { startDate: "desc" },
    }),
  ]);

  const pendingGuarantorRequests = allPrivateForGuarantor
    .filter((s) => {
      const cfg = (s.privateConfig as Record<string, unknown> | null) ?? {};
      return cfg.guarantorId === userId && cfg.guarantorStatus === "PENDING";
    })
    .map((s) => {
      const cfg = (s.privateConfig as Record<string, unknown> | null) ?? {};
      return {
        sessionId: s.id,
        sessionTitle: s.title || "Cotisation privée",
        amount: Number(s.amount),
        creatorName: (cfg.creatorFullName as string) || s.creator?.name || "Un membre",
        creatorPhone: s.creator?.phone || "",
        creatorPhotoUrl: (cfg.creatorPhotoUrl as string) || null,
      };
    });

  const acceptedGuaranteedEngagements = allPrivateForGuarantor
    .filter((s) => {
      const cfg = (s.privateConfig as Record<string, unknown> | null) ?? {};
      return cfg.guarantorId === userId && cfg.guarantorStatus === "ACCEPTED";
    })
    .map((s) => {
      const cfg = (s.privateConfig as Record<string, unknown> | null) ?? {};
      return {
        sessionId: s.id,
        sessionTitle: s.title || "Cotisation privée",
        amount: Number(s.amount),
        frequency: s.type,
        creatorId: s.creatorId,
        creatorName: (cfg.creatorFullName as string) || s.creator?.name || "Membre cautionné",
        creatorPhone: s.creator?.phone || "",
        creatorPhotoUrl: (cfg.creatorPhotoUrl as string) || null,
        creatorIdDocUrl: (cfg.creatorIdDocUrl as string) || null,
        privateApprovalStatus: s.privateApprovalStatus,
        sessionStatus: s.status,
        guarantorRespondedAt: (cfg.guarantorRespondedAt as string) || null,
        approvedMembersCount: s.memberships?.filter((m) => m.status === "APPROVED").length ?? 0,
      };
    });

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://divaasso.com";

  const initialTontines: PrivateTontineItem[] = tontines.map((t) => {
    const isApprovedByAdmin = t.privateApprovalStatus === "APPROVED";
    const approvedMembersCount = t.memberships.filter((m) => m.status === "APPROVED").length;
    const minParticipants = t.privateMinParticipants ?? creationConfig.minSlots;
    const estimatedCycles = Math.max(
      approvedMembersCount,
      t.maxSlots ? Number(t.maxSlots) : minParticipants,
    );
    const platformFee = calculatePrivatePlatformFee(Number(t.amount), estimatedCycles);
    const payoutFeePct = t.privateAdditionalFeePayoutPct ?? 100;
    const creatorFeePct = Math.max(0, 100 - payoutFeePct);
    const fineBenPct = t.privatePenaltyBeneficiaryPct ?? 100;
    const creatorFinePct = Math.max(0, 100 - fineBenPct);
    const allApprovedSlots = t.memberships
      .filter((m) => m.status === "APPROVED")
      .flatMap((m) => m.slots);
    const totalFeeCollected = allApprovedSlots.reduce(
      (sum, s) => sum + s.contributions.reduce((cs, c) => cs + Number(c.feePaid || 0), 0),
      0,
    );
    const totalPaidFines = allApprovedSlots.reduce(
      (sum, s) =>
        sum +
        s.fines
          .filter((f) => f.status === "PAID" || f.status === "DEDUCTED")
          .reduce((fs, f) => fs + Number(f.amount || 0), 0),
      0,
    );
    const totalUnpaidFines = allApprovedSlots.reduce(
      (sum, s) =>
        sum +
        s.fines
          .filter((f) => f.status === "UNPAID" || f.status === "FAILED")
          .reduce((fs, f) => fs + Math.max(0, Number(f.amount || 0) - Number(f.paidAmount ?? 0)), 0),
      0,
    );

    return {
      id: t.id,
      title: t.title || "Cotisation Privée",
      description: t.description,
      type: t.type,
      amount: Number(t.amount),
      fee: Number(t.fee),
      status: t.status,
      isPaused: t.isPaused,
      isLocked: t.lockedAt !== null,
      privateApprovalStatus: t.privateApprovalStatus,
      privateRejectionReason: t.privateRejectionReason,
      creatorParticipates: t.creatorParticipates ?? true,
      privateMinParticipants: t.privateMinParticipants ?? null,
      privateAdditionalFeePayoutPct: payoutFeePct,
      privatePenaltyBeneficiaryPct: fineBenPct,
      creatorStats: t.creatorId === userId ? {
        platformFeePct: 5.1,
        platformFeeAmount: platformFee.platformFeeAmount,
        payoutFeePct,
        creatorFeePct,
        fineBenPct,
        creatorFinePct,
        collectedCreatorFees: Math.round((totalFeeCollected * creatorFeePct) / 100),
        collectedCreatorFines: Math.round((totalPaidFines * creatorFinePct) / 100),
        totalPaidFines,
        totalUnpaidFines,
      } : undefined,
      parentSessionId: t.parentSessionId ?? null,
      privateConfig: (t.privateConfig as PrivateTontineItem["privateConfig"]) ?? null,
      startDate: t.startDate.toISOString(),
      limitTime: t.limitTime,
      maxSlots: t.maxSlots ? Number(t.maxSlots) : null,
      fineAmountPerPeriod: t.fineAmountPerPeriod ? Number(t.fineAmountPerPeriod) : 500,
      fineIntervalHours: t.fineIntervalHours ?? 24,
      inviteToken: isApprovedByAdmin ? t.inviteToken : null,
      inviteUrl: isApprovedByAdmin && t.inviteToken ? `${baseUrl}/join/${t.inviteToken}` : null,
      isCreator: t.creatorId === userId,
      creatorName: t.creator?.name ?? "DIVA Asso",
      pendingCount: t.memberships.filter((m) => m.status === "PENDING").length,
      approvedCount: t.memberships.filter((m) => m.status === "APPROVED").length,
      emergencyFund: t.emergencyFund
        ? {
            id: t.emergencyFund.id,
            name: t.emergencyFund.name,
            minimumAmount: Number(t.emergencyFund.minimumAmount),
            description: t.emergencyFund.description,
            rules: t.emergencyFund.rules,
            isActive: t.emergencyFund.isActive,
            contributions: t.emergencyFund.contributions.map((c) => ({
              id: c.id,
              amount: Number(c.amount),
              userId: c.userId,
              user: { name: c.user.name },
              createdAt: c.createdAt.toISOString(),
            })),
          }
        : null,
      memberships: t.memberships.map((m) => ({
        id: m.id,
        userId: m.userId,
        userName: m.user.name,
        userPhone: m.user.phone,
        status: m.status,
        slotCount: m.slotCount,
        joinedAt: m.joinedAt.toISOString(),
        slots: m.slots.map((s) => ({
          id: s.id,
          beneficiaryName: s.beneficiaryName,
          officialPosition: s.officialPosition,
          ballDrawn: s.ballDrawn,
        })),
      })),
    };
  });

  return (
    <PrivateTontinesClient
      lang={lang}
      initialTontines={initialTontines}
      privateRulesContent={privateRules.content}
      creationConfig={creationConfig}
      currentUserId={userId}
      currentUserName={currentUser?.name || ""}
      initialGuarantorRequests={pendingGuarantorRequests}
      initialGuaranteedEngagements={acceptedGuaranteedEngagements}
    />
  );
}
