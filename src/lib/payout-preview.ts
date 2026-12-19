import { prisma } from "@/lib/prisma";
import { getBeneficiaryFeeShareRatio } from "@/lib/private-tontine-finance";
import { toDueDateKey } from "@/lib/tontine-engine";
import type { TontineSession, MembershipSlot, Membership, User } from "@/generated/prisma/client";

export interface DeductedContributionItem {
  slotId: string;
  beneficiaryName: string;
  amount: number;
  fee: number;
}

export interface PayoutPreview {
  pot: number;
  deductedFines: number;
  deductedContributions: number;
  deducted: number;
  netPayout: number;
  dueDate: Date;
  toDeductFineIds: string[];
  toDeductContributions: DeductedContributionItem[];
  creatorAdditionalFeeShare?: number;
}

type SlotWithMembership = MembershipSlot & { membership: Membership & { user: User } };

function buildPreviewDueDateRange(dueDate: Date): { gte: Date; lte: Date } {
  const key = toDueDateKey(dueDate);
  return {
    gte: new Date(key.getTime() - 12 * 60 * 60 * 1000),
    lte: new Date(key.getTime() + 36 * 60 * 60 * 1000),
  };
}

/**
 * Pure computation, no side effects — shared by the preview (GET) and
 * release (POST) routes so they never drift. `dueDate` is always the
 * payout claim's own cycle (set when the beneficiary submitted their
 * details).
 *
 * - Cotisation publique : 25 % des frais reviennent au bénéficiaire (75 % association).
 * - Cotisation privée : `privateAdditionalFeePayoutPct` % (0 à 100 %) des frais reviennent
 *   au bénéficiaire, et le reste `(100 - pct) %` revient au créateur (`creatorAdditionalFeeShare`).
 * - Ne déduit JAMAIS les amendes impayées du gain du bénéficiaire.
 */
export async function computePayoutPreview(
  tontineSession: TontineSession,
  slot: SlotWithMembership,
  dueDate: Date,
): Promise<PayoutPreview> {
  const dueRange = buildPreviewDueDateRange(dueDate);
  const [potAgg, unpaidFines, memberSlots] = await Promise.all([
    prisma.contribution.aggregate({
      where: {
        membershipSlot: { membership: { tontineSessionId: tontineSession.id } },
        dueDate: dueRange,
        status: "PAID",
      },
      _sum: { amountPaid: true, feePaid: true },
    }),
    prisma.fine.findMany({
      where: { membershipSlotId: slot.id, status: "UNPAID" },
      orderBy: { createdAt: "asc" },
    }),
    prisma.membershipSlot.findMany({
      where: { membershipId: slot.membershipId },
      include: {
        contributions: {
          where: { dueDate: dueRange, status: "PAID" },
        },
      },
    }),
  ]);
  void unpaidFines;

  // Identifier les parts du bénéficiaire non encore payées pour ce cycle
  const toDeductContributions: DeductedContributionItem[] = [];
  let unpaidContribAmount = 0;
  let unpaidContribFee = 0;

  for (const mSlot of memberSlots) {
    if (mSlot.contributions.length === 0) {
      const amt = Number(tontineSession.amount);
      const fee = Number(tontineSession.fee);
      toDeductContributions.push({
        slotId: mSlot.id,
        beneficiaryName: mSlot.beneficiaryName,
        amount: amt,
        fee,
      });
      unpaidContribAmount += amt;
      unpaidContribFee += fee;
    }
  }

  const paidAmount = Number(potAgg._sum.amountPaid ?? 0);
  const paidFees = Number(potAgg._sum.feePaid ?? 0);
  const totalFees = paidFees + unpaidContribFee;
  const feeRatio = getBeneficiaryFeeShareRatio(tontineSession);

  // Cagnotte brute : montant à cotiser + part bénéficiaire des frais (25 % en public, privateAdditionalFeePayoutPct % en privé)
  const beneficiaryFeeShare = Math.round(totalFees * feeRatio);
  const creatorAdditionalFeeShare = tontineSession.isPrivate
    ? Math.max(0, Math.round(totalFees) - beneficiaryFeeShare)
    : 0;
  const grossPotAmount = paidAmount + unpaidContribAmount + beneficiaryFeeShare;
  const pot = Math.round(grossPotAmount);

  // Déductions : cotisations propres non payées à déduire
  const deductedContributions = unpaidContribAmount + unpaidContribFee;

  // Règle DIVA Asso : Ne jamais déduire automatiquement les amendes de la cagnotte du bénéficiaire.
  // C'est au membre de payer ses propres amendes, le système ne doit pas couper son argent.
  const deductedFines = 0;
  const toDeductFineIds: string[] = [];

  const deducted = deductedContributions;
  const netPayout = Math.max(0, pot - deducted);

  return {
    pot,
    deductedFines,
    deductedContributions,
    deducted,
    netPayout,
    dueDate,
    toDeductFineIds,
    toDeductContributions,
    creatorAdditionalFeeShare,
  };
}
