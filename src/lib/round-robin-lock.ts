import { prisma } from "@/lib/prisma";
import { getCutoffInstant, getPreviousDueDate } from "@/lib/tontine-engine";
import type { TontineType } from "@/generated/prisma/enums";

export type RoundLockResult =
  | { ok: true }
  | {
      ok: false;
      status: number;
      error: string;
      errorKey?: string;
      errorVars?: Record<string, string>;
    };

/**
 * "Whose turn is it" — the lowest-officialPosition slot in the session with
 * zero Payout rows ever. Shared by the round-robin lock below, the
 * beneficiary payout-details submission flow, and the session detail page
 * (to show the "it's your turn" prompt) — one definition, reused everywhere.
 */
export async function getDesignatedSlot(tontineSessionId: string) {
  return prisma.membershipSlot.findFirst({
    where: {
      membership: { tontineSessionId },
      officialPosition: { not: null },
      payouts: { none: {} },
    },
    orderBy: { officialPosition: "asc" },
  });
}

/**
 * Blocks paying INTO a future cycle before the previous cycle has either:
 * 1. Passed its 18:31 Cameroon cutoff (Option A: non-blocking calendar schedule), OR
 * 2. Already had its payout released (`releasedAt` set, partial at 18:31 or full 100%).
 * Naturally skips the session's first-ever cycle and undrawn sessions.
 */
export async function assertPriorCyclePaidOut(
  tontineSessionId: string,
  type: TontineType,
  dueDate: Date,
  startDate: Date,
  now: Date = new Date(),
): Promise<RoundLockResult> {
  const previousDueDate = getPreviousDueDate(type, dueDate);
  if (previousDueDate < startDate) {
    return { ok: true }; // this is the session's first-ever cycle
  }

  // Option A non-blocking schedule: once the previous cycle's 18:31 cutoff has passed,
  // members who are up to date can immediately contribute for the current round.
  if (now.getTime() >= getCutoffInstant(previousDueDate).getTime()) {
    return { ok: true };
  }

  const designatedSlot = await getDesignatedSlot(tontineSessionId);
  if (!designatedSlot) {
    return { ok: true }; // no published ranking yet, or everyone already paid out
  }

  const previousCyclePayout = await prisma.payout.findUnique({
    where: { tontineSessionId_dueDate: { tontineSessionId, dueDate: previousDueDate } },
  });
  if (previousCyclePayout?.releasedAt) {
    return { ok: true };
  }

  return {
    ok: false,
    status: 409,
    error: `Les cotisations pour ce nouveau cycle ne peuvent pas débuter tant que la cagnotte du cycle précédent de ${designatedSlot.beneficiaryName} n'a pas été versée ou que l'échéance de 18h31 n'est pas atteinte.`,
    errorKey: "paymentsLockedUntilPayout",
    errorVars: { name: designatedSlot.beneficiaryName },
  };
}
