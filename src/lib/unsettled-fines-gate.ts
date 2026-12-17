import { prisma } from "@/lib/prisma";
import { isSessionCycleFinished } from "@/lib/tontine-engine";
import { formatXAF } from "@/lib/format-currency";
import type { Lang } from "@/lib/i18n/translations";

export interface FinesGateResult {
  canJoin: boolean;
  unpaidFinesCount: number;
  totalUnpaidAmount: number;
  blockingSessions: string[];
  error?: string;
}

/**
 * Checks whether a user has unpaid fines from ended, removed, or other cotisations.
 *
 * Règle association DIVA Asso :
 * - On ne coupe jamais automatiquement l'argent du membre pour payer une amende.
 * - Si un membre a des amendes impayées (`UNPAID` ou `FAILED` avec solde restant > 0),
 *   à la fin du cycle il est retiré automatiquement de la cotisation et ne peut
 *   ni continuer cette cotisation ni en intégrer une autre tant qu'il n'a pas payé.
 * - Dès qu'il rembourse toutes ses amendes, il peut réintégrer / rejoindre à nouveau.
 */
export async function checkUserFinesForJoining(
  userId: string,
  targetSessionId?: string,
  lang: Lang = "fr",
): Promise<FinesGateResult> {
  if (!prisma?.fine?.findMany || typeof prisma.fine.findMany !== "function") {
    return {
      canJoin: true,
      unpaidFinesCount: 0,
      totalUnpaidAmount: 0,
      blockingSessions: [],
    };
  }

  const unpaidFines = await prisma.fine.findMany({
    where: {
      membershipSlot: {
        membership: {
          userId,
        },
      },
      status: { in: ["UNPAID", "FAILED"] },
    },
    include: {
      membershipSlot: {
        include: {
          membership: {
            include: {
              tontineSession: {
                select: {
                  id: true,
                  title: true,
                  type: true,
                  status: true,
                  startDate: true,
                  payouts: {
                    select: { membershipSlotId: true, status: true },
                  },
                  memberships: {
                    where: { status: "APPROVED" },
                    select: {
                      slots: {
                        select: { id: true, officialPosition: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });

  const blockingFines = unpaidFines.filter((f) => {
    const remaining = Math.max(0, Number(f.amount) - Number(f.paidAmount ?? 0));
    if (remaining <= 0) return false;

    const membership = f.membershipSlot.membership;
    const session = membership.tontineSession;

    // Retiré de la cotisation (fin de cycle) OU cotisation clôturée/terminée -> bloque même pour réintégrer cette cotisation
    if (session.status === "CLOSED" || membership.status !== "APPROVED") {
      return true;
    }

    const approvedSlots = session.memberships.flatMap((m) => m.slots);
    const officialPositions = approvedSlots.map((s) => s.officialPosition);
    const approvedSlotIds = approvedSlots.map((s) => s.id).filter(Boolean) as string[];
    if (
      isSessionCycleFinished({
        status: session.status,
        type: session.type,
        startDate: session.startDate,
        officialPositions,
        approvedSlotIds: approvedSlotIds.length > 0 ? approvedSlotIds : undefined,
        payouts: Array.isArray((session as { payouts?: Array<{ membershipSlotId?: string | null; status: string }> }).payouts)
          ? (session as { payouts: Array<{ membershipSlotId?: string | null; status: string }> }).payouts
          : undefined,
      })
    ) {
      return true;
    }

    // Amende impayée provenant d'une autre cotisation -> bloque l'intégration de targetSessionId
    if (targetSessionId && session.id !== targetSessionId) {
      return true;
    }
    if (!targetSessionId) {
      return true;
    }
    return false;
  });

  if (blockingFines.length === 0) {
    return {
      canJoin: true,
      unpaidFinesCount: 0,
      totalUnpaidAmount: 0,
      blockingSessions: [],
    };
  }

  const totalUnpaidAmount = blockingFines.reduce(
    (sum, f) => sum + Math.max(0, Number(f.amount) - Number(f.paidAmount ?? 0)),
    0,
  );
  const sessionTitles = Array.from(
    new Set(
      blockingFines.map((f) => {
        const s = f.membershipSlot.membership.tontineSession;
        return s.title || s.type;
      }),
    ),
  );

  return {
    canJoin: false,
    unpaidFinesCount: blockingFines.length,
    totalUnpaidAmount,
    blockingSessions: sessionTitles,
    error:
      lang === "en"
        ? `You have unpaid fines (${formatXAF(totalUnpaidAmount)}). You must settle all your fines before you can continue or join any cotisation.`
        : `Vous avez des amendes impayées (${formatXAF(totalUnpaidAmount)}). Vous devez impérativement rembourser vos amendes avant de pouvoir continuer cette cotisation ou intégrer une autre cotisation.`,
  };
}
