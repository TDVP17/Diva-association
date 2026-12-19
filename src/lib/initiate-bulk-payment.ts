import { prisma } from "@/lib/prisma";
import { getContributionTotal, getNextDueDate } from "@/lib/tontine-engine";
import { initiateDirectPayment, initiateHostedPayment, normalizeCameroonPhone, FapshiError } from "@/lib/fapshi";
import { assertPriorCyclePaidOut } from "@/lib/round-robin-lock";
import { computeProviderFee } from "@/lib/payment-fees";
import { detectMobileMoneyProvider, fapshiMediumFor } from "@/lib/mobile-money-provider";
import { checkFinancialServiceAvailability } from "@/lib/financial-service-control";
import { resolveDueDateForSlot } from "@/lib/initiate-slot-payment";
import { isAppLocked } from "@/lib/security";
import type { PaymentProvider } from "@/generated/prisma/enums";

const MAX_SLOTS_PER_BULK_PAYMENT = 20;
// Same window used by initiate-slot-payment.ts's single-slot race guard.
const IN_FLIGHT_WINDOW_MS = 10 * 60 * 1000;

export interface BulkPaymentQuoteItem {
  membershipSlotId: string;
  beneficiaryName: string;
  sessionLabel: string;
  amount: number;
  fee: number;
  fineAmount: number;
  baseTotal: number;
  isPrivate?: boolean;
}

export interface BulkPaymentQuote {
  items: BulkPaymentQuoteItem[];
  baseTotal: number;
  provider: PaymentProvider;
  feeRatePercent?: number | null;
  providerFeeAmount: number;
  totalCharged: number;
}

export type BulkPaymentQuoteResult = { ok: true; quote: BulkPaymentQuote } | { ok: false; status: number; error: string };

export type InitiateBulkPaymentResult = { ok: true; transId: string; link?: string } | { ok: false; status: number; error: string };

import { TONTINE_TYPE_LABELS as TONTINE_LABELS } from "@/lib/tontine-labels";

/**
 * Loads and validates every requested slot for a bulk payment — shared by
 * the read-only quote and the real initiate call, which re-derives
 * everything itself rather than trusting the quote (same "never trust a
 * cached preview" discipline as getSlotPaymentQuote/initiateSlotPayment).
 * Scoped to the caller's OWN slots only — v1 doesn't combine self-pay with
 * paying for someone else's names in one transaction.
 */
async function loadAndValidateSlots(
  userId: string,
  membershipSlotIds: string[],
  now: Date,
  options?: { isRelative?: boolean },
) {
  const uniqueIds = [...new Set(membershipSlotIds)].sort();
  if (uniqueIds.length === 0) {
    return { ok: false as const, status: 400, error: "Select at least one name to pay for" };
  }
  if (uniqueIds.length > MAX_SLOTS_PER_BULK_PAYMENT) {
    return { ok: false as const, status: 400, error: "Please select fewer names for one combined payment" };
  }

  const slots = await prisma.membershipSlot.findMany({
    where: { id: { in: uniqueIds } },
    include: { membership: { include: { tontineSession: true } } },
  });
  if (slots.length !== uniqueIds.length) {
    return { ok: false as const, status: 404, error: "One or more selected names could not be found" };
  }

  const roundLockCache = new Map<string, Awaited<ReturnType<typeof assertPriorCyclePaidOut>>>();
  const firstSlotOwnerId = slots[0].membership.userId;

  for (const slot of slots) {
    if (options?.isRelative) {
      if (slot.membership.userId !== firstSlotOwnerId) {
        return { ok: false as const, status: 400, error: "All selected names must belong to the same member" };
      }
    } else {
      if (slot.membership.userId !== userId) {
        return { ok: false as const, status: 403, error: "You can only include your own names in a combined payment" };
      }
    }
    if (
      slot.membership.status !== "APPROVED" ||
      (slot.membership.tontineSession.status !== "ACTIVE" && slot.membership.tontineSession.status !== "DRAWING")
    ) {
      return { ok: false as const, status: 409, error: `${slot.beneficiaryName} isn't currently accepting contributions` };
    }
    if (slot.membership.tontineSession.isPaused) {
      return { ok: false as const, status: 409, error: `${slot.beneficiaryName}'s cotisation is temporarily paused` };
    }
    if (slot.officialPosition === null || (!slot.membership.tontineSession.isPrivate && slot.ballDrawn === null)) {
      return { ok: false as const, status: 409, error: `Impossible de cotiser tant que l'ordre de bouffe n'est pas établi (${slot.beneficiaryName})` };
    }

    const tontineSessionId = slot.membership.tontineSessionId;
    const dueDate = await resolveDueDateForSlot(slot.id, slot.membership.tontineSession);
    const roundLockKey = `${tontineSessionId}-${dueDate.getTime()}`;
    if (!roundLockCache.has(roundLockKey)) {
      roundLockCache.set(
        roundLockKey,
        await assertPriorCyclePaidOut(
          tontineSessionId,
          slot.membership.tontineSession.type,
          dueDate,
          slot.membership.tontineSession.startDate,
        ),
      );
    }
    const roundLock = roundLockCache.get(roundLockKey)!;
    if (!roundLock.ok) {
      return { ok: false as const, status: roundLock.status, error: `${slot.beneficiaryName}: ${roundLock.error}` };
    }
  }

  return { ok: true as const, slots, uniqueIds, isRelativePayment: firstSlotOwnerId !== userId };
}

export interface UnpaidSlotSummary {
  membershipSlotId: string;
  beneficiaryName: string;
  sessionLabel: string;
  tontineSessionId: string;
  baseTotal: number;
  locked: boolean;
  lockedReason?: string;
}

/**
 * Lists every one of a member's own slots, across all their active
 * cotisations, that's unpaid for the current cycle — the source list for
 * the Global Payment selection screen. Slots blocked by the round-robin
 * lock are still listed (so the member understands why a name is missing
 * from the option to pay) but flagged `locked` rather than omitted.
 */
export async function listUnpaidSlotsForBulkPayment(userId: string): Promise<UnpaidSlotSummary[]> {
  const now = new Date();
  const memberships = await prisma.membership.findMany({
    where: { userId, status: "APPROVED", tontineSession: { status: { in: ["ACTIVE", "DRAWING"] } } },
    include: { tontineSession: true, slots: true },
  });

  const roundLockCache = new Map<string, Awaited<ReturnType<typeof assertPriorCyclePaidOut>>>();
  const results: UnpaidSlotSummary[] = [];

  for (const membership of memberships) {
    if (membership.tontineSession.isPaused) continue;
    const { tontineSession } = membership;
    for (const slot of membership.slots) {
      const dueDate = await resolveDueDateForSlot(slot.id, tontineSession);
      const roundLockKey = `${membership.tontineSessionId}-${dueDate.getTime()}`;
      if (!roundLockCache.has(roundLockKey)) {
        roundLockCache.set(
          roundLockKey,
          await assertPriorCyclePaidOut(membership.tontineSessionId, tontineSession.type, dueDate, tontineSession.startDate),
        );
      }
      const roundLock = roundLockCache.get(roundLockKey)!;

      const existing = await prisma.contribution.findUnique({
        where: { membershipSlotId_dueDate: { membershipSlotId: slot.id, dueDate } },
      });
      if (existing?.status === "PAID") continue;
      if (
        existing?.status === "PENDING" &&
        Date.now() - existing.updatedAt.getTime() < IN_FLIGHT_WINDOW_MS
      ) {
        continue;
      }

      const { amount, fee } = getContributionTotal({ amount: Number(tontineSession.amount), fee: Number(tontineSession.fee) });

      const isLockedNoOrder = (tontineSession.status !== "ACTIVE" && tontineSession.status !== "DRAWING") || slot.officialPosition === null || (!tontineSession.isPrivate && slot.ballDrawn === null);
      results.push({
        membershipSlotId: slot.id,
        beneficiaryName: slot.beneficiaryName,
        sessionLabel: tontineSession.title || TONTINE_LABELS[tontineSession.type] || tontineSession.type,
        tontineSessionId: membership.tontineSessionId,
        baseTotal: amount + fee,
        locked: !roundLock.ok || isLockedNoOrder,
        lockedReason: isLockedNoOrder
          ? "Impossible de cotiser tant que l'ordre de bouffe n'est pas établi"
          : (!roundLock.ok ? roundLock.error : undefined),
      });
    }
  }

  return results;
}

/** Read-only preview for the Global Payment confirmation screen. */
export async function getBulkPaymentQuote(
  userId: string,
  membershipSlotIds: string[],
  options?: { isRelative?: boolean },
): Promise<BulkPaymentQuoteResult> {
  const now = new Date();
  const validated = await loadAndValidateSlots(userId, membershipSlotIds, now, options);
  if (!validated.ok) return validated;

  const items: BulkPaymentQuoteItem[] = [];
  for (const slot of validated.slots) {
    const { tontineSession } = slot.membership;
    const dueDate = await resolveDueDateForSlot(slot.id, tontineSession);
    const existing = await prisma.contribution.findUnique({
      where: { membershipSlotId_dueDate: { membershipSlotId: slot.id, dueDate } },
    });
    if (existing?.status === "PAID") {
      return { ok: false, status: 409, error: `${slot.beneficiaryName} is already paid for this cycle` };
    }
    if (
      existing?.status === "PENDING" &&
      Date.now() - existing.updatedAt.getTime() < IN_FLIGHT_WINDOW_MS
    ) {
      return { ok: false, status: 409, error: `A payment is already in progress for ${slot.beneficiaryName}` };
    }

    const { amount, fee } = getContributionTotal({ amount: Number(tontineSession.amount), fee: Number(tontineSession.fee) });
    const baseTotal = amount + fee;

    items.push({
      membershipSlotId: slot.id,
      beneficiaryName: slot.beneficiaryName,
      sessionLabel: tontineSession.title || TONTINE_LABELS[tontineSession.type] || tontineSession.type,
      amount,
      fee,
      fineAmount: 0,
      baseTotal,
      isPrivate: Boolean(tontineSession.isPrivate),
    });
  }

  const baseTotal = items.reduce((sum, item) => sum + item.baseTotal, 0);
  const provider: PaymentProvider = "FAPSHI";
  const allPrivate = items.length > 0 && items.every((i) => i.isPrivate);
  const allPublic = items.length > 0 && items.every((i) => !i.isPrivate);
  let providerFeeAmount: number;
  let totalCharged: number;
  if (allPrivate || allPublic) {
    const combinedFee = computeProviderFee(provider, baseTotal, { isPrivate: allPrivate });
    providerFeeAmount = combinedFee.providerFeeAmount;
    totalCharged = combinedFee.totalCharged;
  } else {
    providerFeeAmount = items.reduce(
      (sum, item) => sum + computeProviderFee(provider, item.baseTotal, { isPrivate: Boolean(item.isPrivate) }).providerFeeAmount,
      0,
    );
    totalCharged = baseTotal + providerFeeAmount;
  }

  return {
    ok: true,
    quote: {
      items,
      baseTotal,
      provider,
      feeRatePercent: allPrivate ? 5.1 : allPublic ? 3.1 : null,
      providerFeeAmount,
      totalCharged,
    },
  };
}

/**
 * Combines several of a member's own unpaid slots (possibly across
 * different cotisations) into a single Fapshi USSD prompt instead of one
 * per slot. Locks every involved slot (sorted by id first, so two
 * overlapping bulk payments always acquire locks in the same order and
 * can't deadlock each other) before claiming any of them, mirroring
 * initiateSlotPayment's single-slot anti-race pattern.
 */
export async function initiateBulkPayment(
  userId: string,
  membershipSlotIds: string[],
  phone: string,
  options?: { isRelative?: boolean; useCheckout?: boolean; redirectUrl?: string },
): Promise<InitiateBulkPaymentResult> {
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

  const now = new Date();
  const validated = await loadAndValidateSlots(userId, membershipSlotIds, now, options);
  if (!validated.ok) return validated;
  const { slots, uniqueIds, isRelativePayment } = validated;

  const provider: PaymentProvider = "FAPSHI";

  let bulkPayment: { id: string };
  let totalCharged!: number;
  try {
    bulkPayment = await prisma.$transaction(async (tx) => {
      for (const id of uniqueIds) {
        await tx.$queryRaw`SELECT id FROM membership_slots WHERE id = ${id} FOR UPDATE`;
      }

      const items: { slotId: string; beneficiaryName: string; dueDate: Date; amount: number; fee: number; fineAmount: number; isPrivate: boolean }[] = [];
      let baseTotal = 0;
      for (const slot of slots) {
        const { tontineSession } = slot.membership;
        const dueDate = await resolveDueDateForSlot(slot.id, tontineSession);
        const existing = await tx.contribution.findUnique({
          where: { membershipSlotId_dueDate: { membershipSlotId: slot.id, dueDate } },
        });
        if (existing?.status === "PAID") {
          throw new SlotUnavailableError(`${slot.beneficiaryName} is already paid for this cycle`);
        }
        if (
          existing?.status === "PENDING" &&
          Date.now() - existing.updatedAt.getTime() < IN_FLIGHT_WINDOW_MS
        ) {
          throw new SlotUnavailableError(`A payment is already in progress for ${slot.beneficiaryName}`);
        }

        const { amount, fee } = getContributionTotal({ amount: Number(tontineSession.amount), fee: Number(tontineSession.fee) });
        baseTotal += amount + fee;
        items.push({
          slotId: slot.id,
          beneficiaryName: slot.beneficiaryName,
          dueDate,
          amount,
          fee,
          fineAmount: 0,
          isPrivate: Boolean(tontineSession.isPrivate),
        });
      }

      const allPrivate = items.length > 0 && items.every((i) => i.isPrivate);
      const allPublic = items.length > 0 && items.every((i) => !i.isPrivate);
      if (allPrivate || allPublic) {
        const combinedFee = computeProviderFee(provider, baseTotal, { isPrivate: allPrivate });
        totalCharged = combinedFee.totalCharged;
      } else {
        const mixedFeeSum = items.reduce(
          (sum, item) => sum + computeProviderFee(provider, item.amount + item.fee, { isPrivate: item.isPrivate }).providerFeeAmount,
          0,
        );
        totalCharged = baseTotal + mixedFeeSum;
      }

      const created = await tx.bulkPayment.create({
        data: { userId, payerPhone: normalizedPhone, amount: totalCharged, status: "PENDING" },
      });

      for (const item of items) {
        const slotFee = computeProviderFee(provider, item.amount + item.fee, { isPrivate: item.isPrivate });
        const data = {
          amountPaid: item.amount,
          feePaid: item.fee,
          finePaid: 0,
          status: "PENDING" as const,
          payerPhone: normalizedPhone,
          failureReason: null,
          bulkPaymentId: created.id,
          paidByUserId: isRelativePayment ? userId : undefined,
          paymentProvider: provider,
          providerFeeAmount: slotFee.providerFeeAmount,
          providerShareAmount: slotFee.providerShareAmount,
          presidentFeeShareAmount: slotFee.presidentFeeShareAmount,
        };
        const existing = await tx.contribution.findUnique({
          where: { membershipSlotId_dueDate: { membershipSlotId: item.slotId, dueDate: item.dueDate } },
        });
        if (existing) {
          await tx.contribution.update({ where: { id: existing.id }, data });
        } else {
          await tx.contribution.create({ data: { membershipSlotId: item.slotId, dueDate: item.dueDate, ...data } });
        }
      }

      return created;
    });
  } catch (err) {
    if (err instanceof SlotUnavailableError) {
      return { ok: false, status: 409, error: err.message };
    }
    throw err;
  }

  const names = slots.map((s) => s.beneficiaryName);
  const namesLabel = names.length > 3 ? `${names.slice(0, 3).join(", ")}…` : names.join(", ");

  try {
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
      `${process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL || "https://divaasso.com"}/global-payment`;

    const result = options?.useCheckout
      ? await initiateHostedPayment({
          amount: totalCharged,
          userId,
          externalId: bulkPayment.id,
          message: `DIVA — paiement groupé pour ${names.length} nom(s) : ${namesLabel}`,
          redirectUrl,
        })
      : await initiateDirectPayment({
          amount: totalCharged,
          phone: normalizedPhone,
          userId,
          externalId: bulkPayment.id,
          message: `DIVA — paiement groupé pour ${names.length} nom(s) : ${namesLabel}`,
          medium: detectedProvider ? fapshiMediumFor(detectedProvider) : undefined,
          redirectUrl,
        });

    await prisma.$transaction([
      prisma.bulkPayment.update({ where: { id: bulkPayment.id }, data: { transId: result.transId } }),
      prisma.paymentAttempt.create({
        data: {
          transId: result.transId,
          bulkPaymentId: bulkPayment.id,
          payerPhone: normalizedPhone,
          amount: totalCharged,
        },
      }),
    ]);

    return { ok: true, transId: result.transId, link: result.link };
  } catch (error) {
    const failureReason = error instanceof FapshiError ? error.message : "Payment initiation failed";
    await prisma.$transaction([
      prisma.bulkPayment.update({ where: { id: bulkPayment.id }, data: { status: "FAILED", failureReason } }),
      prisma.contribution.updateMany({ where: { bulkPaymentId: bulkPayment.id }, data: { status: "FAILED", failureReason } }),
    ]);
    if (error instanceof FapshiError) {
      return { ok: false, status: 502, error: error.message };
    }
    return { ok: false, status: 500, error: "Payment initiation failed" };
  }
}

class SlotUnavailableError extends Error {}
