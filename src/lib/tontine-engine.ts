import type { TontineType } from "@/generated/prisma/enums";
import { CAMEROON_TIME_ZONE, CUTOFF_HOUR, CUTOFF_MINUTE } from "@/lib/constants";

export interface TontineConfig {
  amount: number;
  fee: number;
  /** President/winner split of the service fee (75%/25%) — applies to every type; kept nullable for a future type that might opt out. */
  feeSplit: { presidentShare: number; winnerShare: number } | null;
  fineAmountPerPeriod: number;
  fineIntervalHours: number;
}

const WEEKLY_DEFAULT: TontineConfig = {
  amount: 2500,
  fee: 100,
  feeSplit: { presidentShare: 75, winnerShare: 25 },
  fineAmountPerPeriod: 500,
  fineIntervalHours: 24,
};
const BIWEEKLY_DEFAULT: TontineConfig = {
  amount: 5000,
  fee: 150,
  feeSplit: { presidentShare: 75, winnerShare: 25 },
  fineAmountPerPeriod: 500,
  fineIntervalHours: 24,
};
const MONTHLY_DEFAULT: TontineConfig = {
  amount: 25000,
  fee: 600,
  feeSplit: { presidentShare: 75, winnerShare: 25 },
  fineAmountPerPeriod: 3500,
  fineIntervalHours: 24,
};

/** Defaults only pre-fill the creation form — a session's own amount/fee/fine columns are the source of truth afterward. */
export const TONTINE_CONFIG: Record<TontineType, TontineConfig> = {
  HEBDO_SUNDAY: WEEKLY_DEFAULT,
  EVERY_MONDAY: WEEKLY_DEFAULT,
  EVERY_TUESDAY: WEEKLY_DEFAULT,
  EVERY_WEDNESDAY: WEEKLY_DEFAULT,
  EVERY_THURSDAY: WEEKLY_DEFAULT,
  EVERY_FRIDAY: WEEKLY_DEFAULT,
  EVERY_SATURDAY: WEEKLY_DEFAULT,
  MONTHLY_1: MONTHLY_DEFAULT,
  MONTHLY_5: MONTHLY_DEFAULT,
  MONTHLY_10: MONTHLY_DEFAULT,
  MONTHLY_15: MONTHLY_DEFAULT,
  MONTHLY_20: MONTHLY_DEFAULT,
  MONTHLY_28: {
    amount: 20000,
    fee: 500,
    feeSplit: { presidentShare: 75, winnerShare: 25 },
    fineAmountPerPeriod: 2500,
    fineIntervalHours: 24,
  },
  MONTHLY_25: {
    amount: 30000,
    fee: 750,
    feeSplit: { presidentShare: 75, winnerShare: 25 },
    fineAmountPerPeriod: 5000,
    fineIntervalHours: 24,
  },
  BIWEEKLY_SUNDAY: BIWEEKLY_DEFAULT,
  BIWEEKLY_MONDAY: BIWEEKLY_DEFAULT,
  BIWEEKLY_TUESDAY: BIWEEKLY_DEFAULT,
  BIWEEKLY_WEDNESDAY: BIWEEKLY_DEFAULT,
  BIWEEKLY_THURSDAY: BIWEEKLY_DEFAULT,
  BIWEEKLY_FRIDAY: BIWEEKLY_DEFAULT,
  BIWEEKLY_SATURDAY: BIWEEKLY_DEFAULT,
  QUARTERLY_25: {
    amount: 75000,
    fee: 1500,
    feeSplit: { presidentShare: 75, winnerShare: 25 },
    fineAmountPerPeriod: 7500,
    fineIntervalHours: 24,
  },
};

/** Every TontineType, for crons that must sweep across all frequencies (reminders, penalties, food-turn assignment). */
export const ALL_TONTINE_TYPES = Object.keys(TONTINE_CONFIG) as TontineType[];

export function getTontineConfig(type: TontineType): TontineConfig {
  return TONTINE_CONFIG[type];
}

/**
 * Splits a session's total collected service fees between the President and
 * the round's winner, using the percentages in TontineConfig.feeSplit (e.g.
 * 75/25). presidentShare/winnerShare are percentages of totalFees, not
 * amounts to prorate against the fee-per-contribution — winner is derived
 * by subtraction so the two shares always sum exactly to totalFees, with no
 * rounding drift.
 */
export function computeFeeSplitAmounts(
  totalFees: number,
  feeSplit: { presidentShare: number; winnerShare: number },
): { president: number; winner: number } {
  const president = Math.round((totalFees * feeSplit.presidentShare) / 100);
  return { president, winner: totalFees - president };
}

/**
 * Uses the session's own `amount`/`fee` columns (admin-configurable at
 * creation time), not the `TONTINE_CONFIG` preset — that table is now only
 * a form-prefill default, not the source of truth for what a member owes.
 */
export function getContributionTotal(session: { amount: number; fee: number }): {
  amount: number;
  fee: number;
  total: number;
} {
  return { amount: session.amount, fee: session.fee, total: session.amount + session.fee };
}

/**
 * Cameroon (Africa/Douala, WAT) is UTC+1 year-round with no DST, so the
 * offset can be hardcoded instead of pulling in a timezone-arithmetic
 * library just for this one fixed conversion.
 */
const CAMEROON_UTC_OFFSET_HOURS = 1;

function getCameroonDateParts(date: Date): { year: number; month: number; day: number; weekday: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: CAMEROON_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).formatToParts(date);

  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";

  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };

  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    weekday: weekdayMap[get("weekday")] ?? -1,
  };
}

/** Normalizes a Cameroon-local calendar date to a UTC midnight `Date`, usable as a stable cycle key. */
export function toDueDateKey(date: Date): Date {
  const { year, month, day } = getCameroonDateParts(date);
  return new Date(Date.UTC(year, month - 1, day));
}

/** The next date (today included) that is a contribution day for `type`, in Cameroon local time. */
export function getNextDueDate(type: TontineType, from: Date): Date {
  const cursor = new Date(from);
  for (let i = 0; i < 32; i++) {
    if (isContributionDay(type, cursor)) {
      return toDueDateKey(cursor);
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  throw new Error(`Could not determine next due date for ${type}`);
}

/** The most recent date (today included) that was a contribution day for `type` — the cycle that just closed. */
export function getMostRecentDueDate(type: TontineType, from: Date): Date {
  const cursor = new Date(from);
  for (let i = 0; i < 32; i++) {
    if (isContributionDay(type, cursor)) {
      return toDueDateKey(cursor);
    }
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  throw new Error(`Could not determine most recent due date for ${type}`);
}

/** The contribution-day cycle immediately before `dueDate` — never returns `dueDate` itself. */
export function getPreviousDueDate(type: TontineType, dueDate: Date): Date {
  const cursor = new Date(dueDate);
  cursor.setUTCDate(cursor.getUTCDate() - 1);
  return getMostRecentDueDate(type, cursor);
}

// A known Sunday, used only as a fixed phase reference for every BIWEEKLY_*
// type — every type here is a calendar-fixed schedule (not anchored to any
// individual session's startDate), consistent with how HEBDO_SUNDAY/
// MONTHLY_25/MONTHLY_28 already work. Reusing one Sunday-based reference
// for a Monday/Tuesday/etc cadence still alternates weeks correctly — the
// weekday match is checked first, so this constant only ever has to settle
// which of two same-weekday dates 7 days apart counts as the "on" week.
const BIWEEKLY_REFERENCE_SUNDAY = Date.UTC(2024, 0, 7);
const QUARTERLY_MONTHS = [1, 4, 7, 10]; // January, April, July, October

type ScheduleDescriptor =
  | { kind: "weekly"; weekday: number }
  | { kind: "biweekly"; weekday: number }
  | { kind: "monthly"; day: number }
  | { kind: "quarterly"; day: number; months: number[] };

/** 0 = Sunday … 6 = Saturday, matching getCameroonDateParts()'s weekday numbering. */
const SCHEDULE: Record<TontineType, ScheduleDescriptor> = {
  HEBDO_SUNDAY: { kind: "weekly", weekday: 0 },
  EVERY_MONDAY: { kind: "weekly", weekday: 1 },
  EVERY_TUESDAY: { kind: "weekly", weekday: 2 },
  EVERY_WEDNESDAY: { kind: "weekly", weekday: 3 },
  EVERY_THURSDAY: { kind: "weekly", weekday: 4 },
  EVERY_FRIDAY: { kind: "weekly", weekday: 5 },
  EVERY_SATURDAY: { kind: "weekly", weekday: 6 },
  MONTHLY_1: { kind: "monthly", day: 1 },
  MONTHLY_5: { kind: "monthly", day: 5 },
  MONTHLY_10: { kind: "monthly", day: 10 },
  MONTHLY_15: { kind: "monthly", day: 15 },
  MONTHLY_20: { kind: "monthly", day: 20 },
  MONTHLY_25: { kind: "monthly", day: 25 },
  MONTHLY_28: { kind: "monthly", day: 28 },
  BIWEEKLY_SUNDAY: { kind: "biweekly", weekday: 0 },
  BIWEEKLY_MONDAY: { kind: "biweekly", weekday: 1 },
  BIWEEKLY_TUESDAY: { kind: "biweekly", weekday: 2 },
  BIWEEKLY_WEDNESDAY: { kind: "biweekly", weekday: 3 },
  BIWEEKLY_THURSDAY: { kind: "biweekly", weekday: 4 },
  BIWEEKLY_FRIDAY: { kind: "biweekly", weekday: 5 },
  BIWEEKLY_SATURDAY: { kind: "biweekly", weekday: 6 },
  QUARTERLY_25: { kind: "quarterly", day: 25, months: QUARTERLY_MONTHS },
};

/** Whether `date` (evaluated in Cameroon local time) is a contribution day for `type`. */
export function isContributionDay(type: TontineType, date: Date): boolean {
  const { day, month, weekday } = getCameroonDateParts(date);
  const schedule = SCHEDULE[type];
  switch (schedule.kind) {
    case "weekly":
      return weekday === schedule.weekday;
    case "biweekly": {
      if (weekday !== schedule.weekday) return false;
      const dueDateUtc = toDueDateKey(date).getTime();
      const weeksSinceReference = Math.round((dueDateUtc - BIWEEKLY_REFERENCE_SUNDAY) / (7 * 24 * 60 * 60 * 1000));
      return weeksSinceReference % 2 === 0;
    }
    case "monthly":
      return day === schedule.day;
    case "quarterly":
      return day === schedule.day && schedule.months.includes(month);
  }
}

/** The 18:31 Cameroon-time cutoff instant for the calendar day `date` falls on. */
export function getCutoffInstant(date: Date): Date {
  const { year, month, day } = getCameroonDateParts(date);
  return new Date(
    Date.UTC(year, month - 1, day, CUTOFF_HOUR - CAMEROON_UTC_OFFSET_HOURS, CUTOFF_MINUTE),
  );
}

/**
 * Unlocks payout details collection starting at 18:30 Cameroon time on or after the contribution dueDate.
 */
export function isPayoutInfoUnlockTime(dueDate: Date, now: Date = new Date()): boolean {
  const { year, month, day } = getCameroonDateParts(dueDate);
  const unlockInstant = new Date(
    Date.UTC(year, month - 1, day, 18 - CAMEROON_UTC_OFFSET_HOURS, 30),
  );
  return now.getTime() >= unlockInstant.getTime();
}

/**
 * Outstanding fine for a contribution still unpaid at `now`, relative to
 * its `cutoff`. `override` is a session's own fineAmountPerPeriod/
 * fineIntervalHours (admin-configurable per cotisation) — falls back to
 * the global TONTINE_CONFIG table when the session predates that field.
 */
export function computeFine(
  type: TontineType,
  now: Date,
  cutoff: Date,
  override?: { fineAmountPerPeriod: number | null; fineIntervalHours: number | null },
): number {
  const hoursLate = (now.getTime() - cutoff.getTime()) / (1000 * 60 * 60);
  if (hoursLate <= 0) return 0;
  const fallback = getTontineConfig(type);
  const fineAmountPerPeriod = override?.fineAmountPerPeriod ?? fallback.fineAmountPerPeriod;
  const fineIntervalHours = override?.fineIntervalHours ?? fallback.fineIntervalHours;
  const periodsLate = Math.ceil(hoursLate / fineIntervalHours);
  return periodsLate * fineAmountPerPeriod;
}

/**
 * The Nth contribution-cycle date after `startDate` (1-indexed) — purely
 * for DISPLAY next to a payout position in the ranking tools. Does not
 * affect how Payout.dueDate actually gets set (still computed live via
 * getMostRecentDueDate at claim-submission time) — this is an estimate
 * shown to admins/members before that happens.
 */
export function getCycleDateForRound(type: TontineType, startDate: Date, round: number): Date {
  let cursor = getNextDueDate(type, startDate);
  for (let i = 1; i < round; i++) {
    const next = new Date(cursor);
    next.setUTCDate(next.getUTCDate() + 1);
    cursor = getNextDueDate(type, next);
  }
  return cursor;
}

/**
 * Determines whether a tontine session's current cycle has completely finished.
 * A session cycle is finished if:
 * 1. The session status is explicitly "CLOSED", OR
 * 2. When `payouts` & `approvedSlotIds` are provided:
 *    - NO payout is still partial (`status === "RELEASED"` awaiting latecomers), AND
 *    - Every active cycle slot (up to the final beneficiary) has a `CONFIRMED`
 *      full payout (meaning the last person has eaten 100% of their money).
 *    (Also treats post-cycle excess slots that already hold a CONFIRMED payout
 *    after being detached from future positions as completed rather than undrawn.)
 * 3. Legacy fallback (when `payouts` is omitted in unit mocks): drawing is
 *    completed and `nextDueDate > sessionEndDate`.
 */
export function isSessionCycleFinished(params: {
  status: string;
  type: TontineType;
  startDate: Date | null;
  officialPositions?: (number | null)[];
  maxPosition?: number | null;
  isDrawCompleted?: boolean;
  approvedSlotIds?: string[];
  payouts?: Array<{ membershipSlotId?: string | null; status: string }>;
  now?: Date;
}): boolean {
  if (params.status === "CLOSED") return true;
  if (!params.startDate) return false;

  const confirmedSlotIds = new Set(
    (params.payouts ?? [])
      .filter((p) => p.status === "CONFIRMED" && Boolean(p.membershipSlotId))
      .map((p) => p.membershipSlotId as string),
  );
  const hasIncompleteReleased = (params.payouts ?? []).some(
    (p) => p.status === "RELEASED",
  );

  // If any partial (18:31) payout is still waiting for latecomers to complete 100%,
  // the cycle is NOT finished yet.
  if (params.payouts !== undefined && hasIncompleteReleased) {
    return false;
  }

  let maxPos = params.maxPosition ?? 0;
  let isDrawn = params.isDrawCompleted;

  if (params.officialPositions !== undefined) {
    if (params.officialPositions.length === 0) return false;
    isDrawn = params.officialPositions.every((p, idx) => {
      if (p !== null && p > 0) return true;
      const slotId = params.approvedSlotIds?.[idx];
      return Boolean(slotId && confirmedSlotIds.has(slotId));
    });
    maxPos = Math.max(0, ...params.officialPositions.map((p) => p ?? 0));
  }

  if (!isDrawn || maxPos <= 0) return false;

  if (params.payouts !== undefined && params.approvedSlotIds !== undefined) {
    if (params.approvedSlotIds.length === 0) return false;
    return params.approvedSlotIds.every((id) => confirmedSlotIds.has(id));
  }

  const sessionEndDate = getCycleDateForRound(params.type, params.startDate, maxPos);
  const now = params.now ?? new Date();
  const dueDate = getNextDueDate(params.type, now);

  return dueDate > sessionEndDate;
}

/**
 * Computes the session's active cycle due date and round index.
 * Advances automatically to the next round once either:
 * 1. Round r's pot has been released/settled (`releasedPayoutDates`), OR
 * 2. Round r's 18:31 Cameroon cutoff has passed (Option A non-blocking calendar schedule),
 * so latecomers never block on-time members from moving to the next round.
 */
export function getSessionActiveRoundAndDueDate(params: {
  type: TontineType;
  startDate: Date | null;
  maxPosition?: number | null;
  releasedPayoutDates?: (Date | string)[];
  now?: Date;
}): { round: number; dueDate: Date; isFinished: boolean } {
  const now = params.now ?? new Date();
  if (!params.startDate) {
    const fallback = getNextDueDate(params.type, now);
    return { round: 1, dueDate: fallback, isFinished: false };
  }

  const maxRounds = params.maxPosition && params.maxPosition > 0 ? params.maxPosition : 1;
  const releasedTimestamps = new Set(
    (params.releasedPayoutDates ?? []).map((d) => toDueDateKey(new Date(d)).getTime()),
  );

  for (let r = 1; r <= maxRounds; r++) {
    const rDueDate = getCycleDateForRound(params.type, params.startDate, r);
    const cutoffPassed = now.getTime() >= getCutoffInstant(rDueDate).getTime();
    if (!releasedTimestamps.has(rDueDate.getTime()) && !cutoffPassed) {
      return { round: r, dueDate: rDueDate, isFinished: false };
    }
  }

  const lastDueDate = getCycleDateForRound(params.type, params.startDate, maxRounds);
  return {
    round: maxRounds,
    dueDate: lastDueDate,
    isFinished: releasedTimestamps.has(lastDueDate.getTime()),
  };
}

/**
 * Computes the earliest unpaid cycle due date for a specific slot.
 * Ensures a member who missed a previous week must first contribute for that past date
 * before they can contribute for subsequent rounds.
 */
export function getSlotNextUnpaidDueDate(params: {
  type: TontineType;
  startDate: Date | null;
  maxPosition?: number | null;
  paidDueDates: (Date | string)[];
}): { round: number | null; dueDate: Date | null; isAllPaid: boolean } {
  if (!params.startDate) {
    const fallback = getNextDueDate(params.type, new Date());
    return { round: 1, dueDate: fallback, isAllPaid: false };
  }

  const maxRounds = params.maxPosition && params.maxPosition > 0 ? params.maxPosition : 1;
  const paidTimestamps = new Set(
    params.paidDueDates.map((d) => toDueDateKey(new Date(d)).getTime()),
  );

  for (let r = 1; r <= maxRounds; r++) {
    const rDueDate = getCycleDateForRound(params.type, params.startDate, r);
    if (!paidTimestamps.has(rDueDate.getTime())) {
      return { round: r, dueDate: rDueDate, isAllPaid: false };
    }
  }

  return { round: null, dueDate: null, isAllPaid: true };
}


