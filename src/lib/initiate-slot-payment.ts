import { prisma } from "@/lib/prisma";
import { getContributionTotal, getNextDueDate, isSessionCycleFinished, getSlotNextUnpaidDueDate, toDueDateKey } from "@/lib/tontine-engine";
import { initiateDirectPayment, initiateHostedPayment, normalizeCameroonPhone, FapshiError } from "@/lib/fapshi";
import { assertPriorCyclePaidOut } from "@/lib/round-robin-lock";
import { computeProviderFee } from "@/lib/payment-fees";
import { detectMobileMoneyProvider, fapshiMediumFor } from "@/lib/mobile-money-provider";
import { checkFinancialServiceAvailability } from "@/lib/financial-service-control";
import { isAppLocked } from "@/lib/security";
import type { PaymentProvider, TontineType } from "@/generated/prisma/enums";

export type InitiateSlotPaymentResult =
  | { ok: true; transId: string; link?: string }
  | { ok: false; status: number; error: string; errorKey?: string; errorVars?: Record<string, string> };

export interface SlotPaymentQuote {
  amount: number;
  fee: number;
  fineAmount: number;
  /** amount + fee + fineAmount, before the payment-gateway fee. */
  baseTotal: number;
  provider: PaymentProvider;
  /** Applied fee rate (3.1% public, 5.1% private). */
  feeRatePercent?: number;
  /** Total gateway fee only — never the internal gateway/president split. */
  providerFeeAmount: number;
  /** baseTotal + providerFeeAmount — what actually gets deducted. */
  totalCharged: number;
}

export type SlotPaymentQuoteResult =
  | { ok: true; quote: SlotPaymentQuote }
  | { ok: false; status: number; error: string };

// USSD push prompts expire within 60-90 seconds. A PENDING row within this
// window blocks rapid double-taps while the member confirms on their phone.
const IN_FLIGHT_WINDOW_MS = 90 * 1000;

function isPaymentInFlight(
  existing: { status: string; fapshiTxRef?: string | null; bulkPaymentId?: string | null; updatedAt: Date } | null,
): boolean {
  if (!existing || existing.status !== "PENDING") return false;
  return Date.now() - existing.updatedAt.getTime() < IN_FLIGHT_WINDOW_MS;
}

async function assertCycleNotFinished(
  tontineSession: {
    id: string;
    type: TontineType;
    startDate: Date | null;
    status: string;
  },
  now: Date = new Date(),
) {
  const [allSlots, sessionPayouts] = await Promise.all([
    prisma.membershipSlot.findMany({
      where: { membership: { tontineSessionId: tontineSession.id, status: "APPROVED" } },
      select: { id: true, officialPosition: true },
    }),
    prisma.payout.findMany({
      where: { tontineSessionId: tontineSession.id },
      select: { membershipSlotId: true, status: true },
    }),
  ]);
  if (
    isSessionCycleFinished({
      status: tontineSession.status,
      type: tontineSession.type,
      startDate: tontineSession.startDate,
      officialPositions: allSlots.map((s) => s.officialPosition),
      approvedSlotIds: allSlots.map((s) => s.id),
      payouts: sessionPayouts,
      now,
    })
  ) {
    return {
      ok: false as const,
      status: 409,
      error: "Cette session de cotisation est terminée pour ce cycle. Les cotisations sont closes.",
    };
  }
  return { ok: true as const };
}

export async function resolveDueDateForSlot(
  membershipSlotId: string,
  tontineSession: { id: string; type: TontineType; startDate: Date | null },
  explicitDueDate?: Date | string | null,
): Promise<Date> {
  if (explicitDueDate) {
    return toDueDateKey(new Date(explicitDueDate));
  }

  if (!tontineSession.startDate) {
    return getNextDueDate(tontineSession.type, new Date());
  }

  const allSlots = await prisma.membershipSlot.findMany({
    where: { membership: { tontineSessionId: tontineSession.id, status: "APPROVED" } },
    select: { officialPosition: true },
  });
  const maxPos = Math.max(0, ...allSlots.map((s) => s.officialPosition ?? 0)) || allSlots.length || 1;

  const paidContributions = prisma.contribution?.findMany
    ? await prisma.contribution.findMany({
        where: { membershipSlotId, status: "PAID" },
        select: { dueDate: true },
      })
    : [];

  const nextUnpaid = getSlotNextUnpaidDueDate({
    type: tontineSession.type,
    startDate: tontineSession.startDate,
    maxPosition: maxPos,
    paidDueDates: paidContributions.map((c) => c.dueDate),
  });

  if (nextUnpaid.dueDate) {
    return nextUnpaid.dueDate;
  }

  return getNextDueDate(tontineSession.type, new Date());
}

/**
 * Read-only preview of what a slot payment will cost, including the
 * payment-gateway fee — powers the pre-confirmation "Amount / Payment fee /
 * Total" screen. Deliberately skips assertPriorCyclePaidOut (no side
 * effects to avoid, and the real initiateSlotPayment call still enforces it
 * authoritatively) so this stays a cheap, non-mutating preview.
 */
export async function getSlotPaymentQuote(
  membershipSlotId: string,
  provider: PaymentProvider = "FAPSHI",
  explicitDueDate?: Date | string | null,
): Promise<SlotPaymentQuoteResult> {
  const slot = await prisma.membershipSlot.findUnique({
    where: { id: membershipSlotId },
    include: { membership: { include: { tontineSession: true } } },
  });
  if (
    !slot ||
    slot.membership.status !== "APPROVED" ||
    (slot.membership.tontineSession.status !== "ACTIVE" && slot.membership.tontineSession.status !== "DRAWING")
  ) {
    return { ok: false, status: 404, error: "This slot isn't currently accepting contributions" };
  }
  if (slot.membership.tontineSession.isPaused) {
    return { ok: false, status: 409, error: "This cotisation is temporarily paused — payments will resume shortly" };
  }
  if (slot.officialPosition === null || (!slot.membership.tontineSession.isPrivate && slot.ballDrawn === null)) {
    return { ok: false, status: 409, error: "Impossible de cotiser tant que l'ordre de bouffe (position) n'est pas établi" };
  }

  const { tontineSession } = slot.membership;
  const dueDate = await resolveDueDateForSlot(membershipSlotId, tontineSession, explicitDueDate);

  const cycleCheck = await assertCycleNotFinished(tontineSession, new Date());
  if (!cycleCheck.ok) {
    return cycleCheck;
  }

  const existing = await prisma.contribution.findUnique({
    where: { membershipSlotId_dueDate: { membershipSlotId, dueDate } },
  });
  if (existing?.status === "PAID") {
    return { ok: false, status: 409, error: "This slot is already paid for this cycle" };
  }

  const { amount, fee } = getContributionTotal({
    amount: Number(tontineSession.amount),
    fee: Number(tontineSession.fee),
  });

  // Les amendes ne sont pas obligatoires sur-le-champ lors du paiement de cotisation.
  const baseTotal = amount + fee;
  const providerFee = computeProviderFee(provider, baseTotal, {
    isPrivate: Boolean(tontineSession.isPrivate),
  });

  return {
    ok: true,
    quote: {
      amount,
      fee,
      fineAmount: 0,
      baseTotal,
      provider,
      feeRatePercent: providerFee.feeRatePercent,
      providerFeeAmount: providerFee.providerFeeAmount,
      totalCharged: providerFee.totalCharged,
    },
  };
}

/**
 * Shared logic behind the authenticated self-pay, authenticated
 * relative-pay, and public (no-login) third-party pay routes — the only
 * difference between the callers is whether an ownership check happens
 * before this runs. Each slot has its own fully independent Contribution
 * history, so a slot is what's paid for here, not a membership/user.
 *
 * Requires the payer's own Mobile Money/Orange Money phone — Fapshi's
 * direct-pay API pushes the USSD prompt straight to it, no redirect.
 */
export async function initiateSlotPayment(
  membershipSlotId: string,
  phone: string,
  options?: { paidByUserId?: string; useCheckout?: boolean; redirectUrl?: string; dueDate?: Date | string },
): Promise<InitiateSlotPaymentResult> {
  if (await isAppLocked()) {
    return {
      ok: false,
      status: 423,
      error: "L'application est temporairement verrouillée par l'administrateur. Aucun paiement n'est accepté pour le moment.",
    };
  }

  const normalizedPhone = normalizeCameroonPhone(phone);
  if (!normalizedPhone) {
    return { ok: false, status: 400, error: "Please enter a valid Mobile Money / Orange Money number" };
  }

  const slot = await prisma.membershipSlot.findUnique({
    where: { id: membershipSlotId },
    include: { membership: { include: { tontineSession: true } } },
  });
  if (
    !slot ||
    slot.membership.status !== "APPROVED" ||
    (slot.membership.tontineSession.status !== "ACTIVE" && slot.membership.tontineSession.status !== "DRAWING")
  ) {
    return { ok: false, status: 404, error: "This slot isn't currently accepting contributions" };
  }
  if (slot.membership.tontineSession.isPaused) {
    return { ok: false, status: 409, error: "This cotisation is temporarily paused — payments will resume shortly" };
  }
  if (slot.officialPosition === null || (!slot.membership.tontineSession.isPrivate && slot.ballDrawn === null)) {
    return { ok: false, status: 409, error: "Impossible de cotiser tant que l'ordre de bouffe (position) n'est pas établi" };
  }

  const { tontineSession } = slot.membership;
  const now = new Date();
  const dueDate = await resolveDueDateForSlot(membershipSlotId, tontineSession, options?.dueDate);

  const cycleCheck = await assertCycleNotFinished(tontineSession, now);
  if (!cycleCheck.ok) {
    return cycleCheck;
  }

  const roundLock = await assertPriorCyclePaidOut(
    tontineSession.id,
    tontineSession.type,
    dueDate,
    tontineSession.startDate,
  );
  if (!roundLock.ok) {
    return {
      ok: false,
      status: roundLock.status,
      error: roundLock.error,
      errorKey: roundLock.errorKey,
      errorVars: roundLock.errorVars,
    };
  }

  const { amount, fee } = getContributionTotal({
    amount: Number(tontineSession.amount),
    fee: Number(tontineSession.fee),
  });

  // Les amendes ne sont pas obligatoires à l'instant : cotisation seule.
  const baseTotal = amount + fee;

  const provider: PaymentProvider = "FAPSHI";
  const providerFee = computeProviderFee(provider, baseTotal, {
    isPrivate: Boolean(tontineSession.isPrivate),
  });

  // Row-locks the slot for the duration of this check-and-claim so two
  // concurrent payment attempts for the same slot+cycle (e.g. the member
  // and a relative tapping Pay at the same moment) can't both proceed —
  // the second transaction blocks here until the first commits, then sees
  // the freshly-claimed PENDING row and is rejected below. The slow Fapshi
  // HTTP call happens after this transaction commits, never while the lock
  // is held.
  let contribution: { id: string } | undefined;
  try {
    contribution = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM membership_slots WHERE id = ${membershipSlotId} FOR UPDATE`;

      const existing = await tx.contribution.findUnique({
        where: { membershipSlotId_dueDate: { membershipSlotId, dueDate } },
      });
      if (existing?.status === "PAID") {
        throw new AlreadyPaidError();
      }
      if (isPaymentInFlight(existing)) {
        throw new PaymentInProgressError();
      }

      const data = {
        amountPaid: amount,
        feePaid: fee,
        finePaid: 0,
        status: "PENDING" as const,
        payerPhone: normalizedPhone,
        failureReason: null,
        paidByUserId: options?.paidByUserId,
        paymentProvider: provider,
        providerFeeAmount: providerFee.providerFeeAmount,
        providerShareAmount: providerFee.providerShareAmount,
        presidentFeeShareAmount: providerFee.presidentFeeShareAmount,
      };

      return existing
        ? await tx.contribution.update({ where: { id: existing.id }, data })
        : await tx.contribution.create({ data: { membershipSlotId, dueDate, ...data } });
    });
  } catch (err) {
    if (err instanceof AlreadyPaidError) {
      return { ok: false, status: 409, error: "This slot is already paid for this cycle" };
    }
    if (err instanceof PaymentInProgressError) {
      return {
        ok: false,
        status: 409,
        error: "A payment is already in progress for this slot — please wait a moment before trying again",
      };
    }
    throw err;
  }

  try {
    // Best-effort — tells Fapshi explicitly which network to route the USSD
    // push through instead of leaving it to Fapshi's own auto-detection.
    // Always re-derived from the phone number itself (never trusted from
    // client input); an unrecognized prefix just falls back to undefined
    // (today's behavior) rather than blocking the payment.
    const detectedProvider = detectMobileMoneyProvider(normalizedPhone);
    if (detectedProvider) {
      const serviceCheck = await checkFinancialServiceAvailability({
        provider: detectedProvider,
        direction: "IN",
      });
      if (!serviceCheck.allowed) {
        return {
          ok: false,
          status: 503,
          error:
            serviceCheck.message ||
            "Ce service est momentanément indisponible. Veuillez choisir un autre moyen de paiement ou réessayer ultérieurement.",
        };
      }
    }
    const redirectUrl =
      options?.redirectUrl ||
      `${process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL || "https://divaasso.com"}/sessions/${slot.membership.tontineSessionId}`;

    const result = options?.useCheckout
      ? await initiateHostedPayment({
          amount: providerFee.totalCharged,
          userId: slot.membership.userId,
          externalId: contribution.id,
          message: `DIVA cotisation — ${slot.beneficiaryName} (${tontineSession.type})`,
          redirectUrl,
        })
      : await initiateDirectPayment({
          amount: providerFee.totalCharged,
          phone: normalizedPhone,
          userId: slot.membership.userId,
          externalId: contribution.id,
          message: `DIVA cotisation — ${slot.beneficiaryName} (${tontineSession.type})`,
          medium: detectedProvider ? fapshiMediumFor(detectedProvider) : undefined,
          redirectUrl,
        });

    await prisma.$transaction([
      prisma.contribution.update({
        where: { id: contribution.id },
        data: { fapshiTxRef: result.transId },
      }),
      // Durable per-attempt ledger row, independent of the mutable
      // fapshiTxRef above — lets a later webhook still recognize a
      // superseded transId that ends up succeeding anyway (double-payment
      // detection/refund, see process-fapshi-transaction.ts).
      prisma.paymentAttempt.create({
        data: {
          transId: result.transId,
          contributionId: contribution.id,
          payerPhone: normalizedPhone,
          amount: providerFee.totalCharged,
        },
      }),
    ]);

    return { ok: true, transId: result.transId, link: result.link };
  } catch (error) {
    if (contribution?.id) {
      await prisma.contribution.update({
        where: { id: contribution.id },
        data: {
          status: "FAILED",
          failureReason: error instanceof FapshiError ? error.message : "Payment initiation failed",
        },
      });
    }
    if (error instanceof FapshiError) {
      return { ok: false, status: 502, error: error.message };
    }
    return { ok: false, status: 500, error: "Payment initiation failed" };
  }
}

class AlreadyPaidError extends Error {}
class PaymentInProgressError extends Error {}
