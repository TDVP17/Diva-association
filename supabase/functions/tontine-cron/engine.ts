// ---------------------------------------------------------------------------
// Moteur de calcul tontines, dates d'échéance et templates Cameroun (UTC+1)
// ---------------------------------------------------------------------------

export const CAMEROON_TIME_ZONE = "Africa/Douala";
export const CAMEROON_UTC_OFFSET_HOURS = 1;
export const CUTOFF_HOUR = 18;
export const CUTOFF_MINUTE = 31;
export const BIWEEKLY_REFERENCE_SUNDAY = Date.UTC(2024, 0, 7);
export const QUARTERLY_MONTHS = [1, 4, 7, 10];

export type TontineType =
  | "HEBDO_SUNDAY"
  | "EVERY_MONDAY"
  | "EVERY_TUESDAY"
  | "EVERY_WEDNESDAY"
  | "EVERY_THURSDAY"
  | "EVERY_FRIDAY"
  | "EVERY_SATURDAY"
  | "MONTHLY_1"
  | "MONTHLY_5"
  | "MONTHLY_10"
  | "MONTHLY_15"
  | "MONTHLY_20"
  | "MONTHLY_25"
  | "MONTHLY_28"
  | "BIWEEKLY_SUNDAY"
  | "BIWEEKLY_MONDAY"
  | "BIWEEKLY_TUESDAY"
  | "BIWEEKLY_WEDNESDAY"
  | "BIWEEKLY_THURSDAY"
  | "BIWEEKLY_FRIDAY"
  | "BIWEEKLY_SATURDAY"
  | "QUARTERLY_25";

export interface TontineConfig {
  amount: number;
  fee: number;
  fineAmountPerPeriod: number;
  fineIntervalHours: number;
}

const WEEKLY_DEFAULT: TontineConfig = {
  amount: 2500,
  fee: 100,
  fineAmountPerPeriod: 500,
  fineIntervalHours: 24,
};
const BIWEEKLY_DEFAULT: TontineConfig = {
  amount: 5000,
  fee: 150,
  fineAmountPerPeriod: 500,
  fineIntervalHours: 24,
};
const MONTHLY_DEFAULT: TontineConfig = {
  amount: 2500,
  fee: 600,
  fineAmountPerPeriod: 3500,
  fineIntervalHours: 24,
};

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
    fineAmountPerPeriod: 2500,
    fineIntervalHours: 24,
  },
  MONTHLY_25: {
    amount: 30000,
    fee: 750,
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
    fineAmountPerPeriod: 7500,
    fineIntervalHours: 24,
  },
};

export const ALL_TONTINE_TYPES = Object.keys(TONTINE_CONFIG) as TontineType[];

export const TONTINE_TYPE_LABELS: Record<TontineType, string> = {
  HEBDO_SUNDAY: "Cotisation Hebdomadaire (Dimanche)",
  EVERY_MONDAY: "Cotisation Hebdomadaire (Lundi)",
  EVERY_TUESDAY: "Cotisation Hebdomadaire (Mardi)",
  EVERY_WEDNESDAY: "Cotisation Hebdomadaire (Mercredi)",
  EVERY_THURSDAY: "Cotisation Hebdomadaire (Jeudi)",
  EVERY_FRIDAY: "Cotisation Hebdomadaire (Vendredi)",
  EVERY_SATURDAY: "Cotisation Hebdomadaire (Samedi)",
  MONTHLY_1: "Cotisation Mensuelle (1er)",
  MONTHLY_5: "Cotisation Mensuelle (5)",
  MONTHLY_10: "Cotisation Mensuelle (10)",
  MONTHLY_15: "Cotisation Mensuelle (15)",
  MONTHLY_20: "Cotisation Mensuelle (20)",
  MONTHLY_25: "Cotisation Mensuelle (25)",
  MONTHLY_28: "Cotisation Mensuelle (28)",
  BIWEEKLY_SUNDAY: "Cotisation Bimensuelle (Dimanche)",
  BIWEEKLY_MONDAY: "Cotisation Bimensuelle (Lundi)",
  BIWEEKLY_TUESDAY: "Cotisation Bimensuelle (Mardi)",
  BIWEEKLY_WEDNESDAY: "Cotisation Bimensuelle (Mercredi)",
  BIWEEKLY_THURSDAY: "Cotisation Bimensuelle (Jeudi)",
  BIWEEKLY_FRIDAY: "Cotisation Bimensuelle (Vendredi)",
  BIWEEKLY_SATURDAY: "Cotisation Bimensuelle (Samedi)",
  QUARTERLY_25: "Cotisation Trimestrielle (25)",
};

export function createId(): string {
  const ts = Date.now().toString(36);
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let rand = "";
  for (const b of bytes) {
    rand += (b % 36).toString(36);
  }
  return `c${ts}${rand}`.slice(0, 25);
}

export function parseUtcDate(raw: string | Date): Date {
  if (raw instanceof Date) return raw;
  const hasTz = raw.endsWith("Z") || /[+-]\d{2}:?\d{2}$/.test(raw);
  return new Date(hasTz ? raw : `${raw}Z`);
}

export function formatXAF(amount: number): string {
  const rounded = Math.round(amount);
  const formatted = rounded
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${formatted} FCFA`;
}

export function getCameroonDateParts(date: Date): {
  year: number;
  month: number;
  day: number;
  weekday: number;
  hours: number;
  minutes: number;
} {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: CAMEROON_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const get = (t: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === t)?.value ?? "";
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
    hours: Number(get("hour")),
    minutes: Number(get("minute")),
  };
}

export function toDueDateKey(date: Date): Date {
  const { year, month, day } = getCameroonDateParts(date);
  return new Date(Date.UTC(year, month - 1, day));
}

type ScheduleDescriptor =
  | { kind: "weekly"; weekday: number }
  | { kind: "biweekly"; weekday: number }
  | { kind: "monthly"; day: number }
  | { kind: "quarterly"; day: number; months: number[] };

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

export function isContributionDay(type: TontineType, date: Date): boolean {
  const { day, month, weekday } = getCameroonDateParts(date);
  const schedule = SCHEDULE[type];
  switch (schedule.kind) {
    case "weekly":
      return weekday === schedule.weekday;
    case "biweekly": {
      if (weekday !== schedule.weekday) return false;
      const dueDateUtc = toDueDateKey(date).getTime();
      const weeks = Math.round(
        (dueDateUtc - BIWEEKLY_REFERENCE_SUNDAY) / (7 * 24 * 60 * 60 * 1000),
      );
      return weeks % 2 === 0;
    }
    case "monthly":
      return day === schedule.day;
    case "quarterly":
      return day === schedule.day && schedule.months.includes(month);
  }
}

export function getNextDueDate(type: TontineType, from: Date): Date {
  const cursor = new Date(from);
  for (let i = 0; i < 120; i++) {
    if (isContributionDay(type, cursor)) {
      return toDueDateKey(cursor);
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  throw new Error(`Could not determine next due date for ${type}`);
}

export function getPreviousDueDate(type: TontineType, dueDate: Date): Date {
  const cursor = new Date(dueDate);
  cursor.setUTCDate(cursor.getUTCDate() - 1);
  for (let i = 0; i < 120; i++) {
    if (isContributionDay(type, cursor)) {
      return toDueDateKey(cursor);
    }
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  throw new Error(`Could not determine previous due date for ${type}`);
}

export function getCycleDateForRound(
  type: TontineType,
  startDate: Date,
  round: number,
): Date {
  let cursor = getNextDueDate(type, startDate);
  for (let i = 1; i < round; i++) {
    const next = new Date(cursor);
    next.setUTCDate(next.getUTCDate() + 1);
    cursor = getNextDueDate(type, next);
  }
  return cursor;
}

export function getCutoffInstant(date: Date): Date {
  const { year, month, day } = getCameroonDateParts(date);
  return new Date(
    Date.UTC(
      year,
      month - 1,
      day,
      CUTOFF_HOUR - CAMEROON_UTC_OFFSET_HOURS,
      CUTOFF_MINUTE,
    ),
  );
}

export function isPayoutInfoUnlockTime(
  dueDate: Date,
  now: Date = new Date(),
): boolean {
  const { year, month, day } = getCameroonDateParts(dueDate);
  const unlockInstant = new Date(
    Date.UTC(year, month - 1, day, 18 - CAMEROON_UTC_OFFSET_HOURS, 30),
  );
  return now.getTime() >= unlockInstant.getTime();
}

export function computeFine(
  type: TontineType,
  now: Date,
  cutoff: Date,
  override?: {
    fineAmountPerPeriod: number | null;
    fineIntervalHours: number | null;
  },
): number {
  const hoursLate = (now.getTime() - cutoff.getTime()) / (1000 * 60 * 60);
  if (hoursLate <= 0) return 0;
  const fallback = TONTINE_CONFIG[type];
  const fineAmountPerPeriod =
    override?.fineAmountPerPeriod ?? fallback.fineAmountPerPeriod;
  const fineIntervalHours =
    override?.fineIntervalHours ?? fallback.fineIntervalHours;
  const periodsLate = Math.ceil(hoursLate / fineIntervalHours);
  return periodsLate * fineAmountPerPeriod;
}

// ---------------------------------------------------------------------------
// Modèles de messages bilingues (FR / EN)
// ---------------------------------------------------------------------------

export function renderReminderEveMessage(
  lang: string,
  name: string,
  amount: number,
  cotisationTitle: string,
): string {
  const firstName = name.trim().split(/\s+/)[0] || name || "";
  if (lang === "en") {
    return `${firstName ? `Hello, ${firstName} 👋` : "Hello 👋"}\n\nFriendly reminder 🌿: your contribution of ${formatXAF(amount)} for ${cotisationTitle} is due tomorrow! You can prepare your payment or pay ahead now in peace.\n\nThank you for staying on track with the community!`;
  }
  return `${firstName ? `Salut, ${firstName} 👋` : "Salut 👋"}\n\nRappel amical 🌿 : votre cotisation de ${formatXAF(amount)} pour « ${cotisationTitle} » aura lieu demain ! Vous pouvez vous préparer ou cotiser dès maintenant en toute sérénité.\n\nMerci de rester à jour avec la communauté !`;
}

export function renderReminderNoonMessage(
  lang: string,
  name: string,
  amount: number,
  cotisationTitle: string,
): string {
  const firstName = name.trim().split(/\s+/)[0] || name || "";
  if (lang === "en") {
    return `${firstName ? `Hello, ${firstName} 👋` : "Hello 👋"}\n\nThis is a friendly reminder 🌿. Your contribution of ${formatXAF(amount)} for ${cotisationTitle} is due today. You have until 18:30 to pay before a late fine applies.\n\nThank you for staying on track with the community!`;
  }
  return `${firstName ? `Salut, ${firstName} 👋` : "Salut 👋"}\n\nCeci est un rappel amical 🌿. Votre contribution de ${formatXAF(amount)} pour « ${cotisationTitle} » est due aujourd'hui. Vous avez jusqu'à 18h30 pour payer avant qu'une amende de retard ne s'applique.\n\nMerci de rester à jour avec la communauté !`;
}

export function renderReminderUrgentMessage(
  lang: string,
  name: string,
  amount: number,
  cotisationTitle: string,
): string {
  const firstName = name.trim().split(/\s+/)[0] || name || "";
  if (lang === "en") {
    return `${firstName ? `Hello, ${firstName} 👋` : "Hello 👋"} ⚠️ URGENT\n\nYour contribution of ${formatXAF(amount)} for ${cotisationTitle} is still unpaid. The 18:30 deadline is approaching — after 18:31 a late fine will automatically apply.\n\nPlease complete your payment now to avoid the fine.`;
  }
  return `${firstName ? `Salut, ${firstName} 👋` : "Salut 👋"} ⚠️ URGENT\n\nVotre contribution de ${formatXAF(amount)} pour « ${cotisationTitle} » est toujours impayée. L'échéance de 18h30 approche — après 18h31, une amende de retard s'appliquera automatiquement.\n\nVeuillez effectuer votre paiement maintenant pour éviter l'amende.`;
}

export function renderFineNoticeMessage(
  lang: string,
  name: string,
  amount: number,
  cotisationTitle: string,
): string {
  const firstName = name.trim().split(/\s+/)[0] || name || "";
  if (lang === "en") {
    return `${firstName ? `Hello, ${firstName} 👋` : "Hello 👋"} 🔴 Late payment notice\n\nYour contribution for ${cotisationTitle} was not received before the 18:30 deadline. A late fine of ${formatXAF(amount)} has been applied to your account ⚠️.\n\nPlease settle your contribution and fine as soon as possible.`;
  }
  return `${firstName ? `Salut, ${firstName} 👋` : "Salut 👋"} 🔴 Avis de retard de paiement\n\nVotre contribution pour « ${cotisationTitle} » n'a pas été reçue avant l'échéance de 18h30. Une amende de retard de ${formatXAF(amount)} a été appliquée à votre compte ⚠️.\n\nVeuillez régler votre contribution et votre amende dès que possible.`;
}

export function renderFoodTurnMessage(lang: string, name: string): string {
  const firstName = name.trim().split(/\s+/)[0] || name || "";
  if (lang === "en") {
    return `${firstName ? `Hello, ${firstName} 👋` : "Hello 👋"} ! It's your turn to receive the payout! 🍲🎉 All members have contributed: your pot has been automatically credited to your Wallet. You can withdraw anytime!`;
  }
  return `${firstName ? `Salut, ${firstName} 👋` : "Salut 👋"} ! C'est votre tour de bouffer la cagnotte ! 🍲🎉 Tous les membres ont cotisé : votre cagnotte a été rechargée automatiquement sur votre Portefeuille. Vous pouvez faire un retrait à tout moment !`;
}

export function renderWeeklyTurnPendingMessage(
  lang: string,
  sessionTitle: string,
  slotName: string,
  position: number,
  name?: string,
): string {
  const firstName = name ? name.trim().split(/\s+/)[0] || name : "";
  if (lang === "en") {
    return `${firstName ? `Hello, ${firstName} 👋` : "Hello 👋"} 🎉 It is your week to receive the pot for "${sessionTitle}" (${slotName}, position #${position})!\n\nYour Wallet will be automatically credited as soon as every member's slot has been paid.\n\nNB: Everyone, including yourself for your own slot(s), must contribute before the automatic wallet credit can be triggered.`;
  }
  return `${firstName ? `Salut, ${firstName} 👋` : "Salut 👋"} 🎉 C'est votre semaine de bouffe pour « ${sessionTitle} » (part ${slotName}, position n°${position}) !\n\nVotre portefeuille sera rechargé automatiquement dès que tous les différents noms auront cotisé.\n\nNB : Tout le monde, y compris vous-même pour vos différents noms, doit cotiser pour que le rechargement automatique de votre portefeuille s'effectue.`;
}

export function renderTurnReminderTomorrowMessage(
  lang: string,
  name: string,
  sessionTitle: string,
  estimatedAmount: number,
  position: number,
): string {
  const firstName = name.trim().split(/\s+/)[0] || name || "";
  if (lang === "en") {
    return `${firstName ? `Hello, ${firstName} 👋` : "Hello 👋"} 🎉 Tomorrow begins your week to receive the ${sessionTitle} pot (position #${position}, estimated: ${formatXAF(estimatedAmount)})!\n\nYour Wallet will be automatically credited as soon as every name has been paid.\n\nNB: Everyone, including yourself for your own names, must contribute!`;
  }
  return `${firstName ? `Salut, ${firstName} 👋` : "Salut 👋"} 🎉 Demain, c'est votre semaine de bouffe pour « ${sessionTitle} » (position n°${position}, montant estimé : ${formatXAF(estimatedAmount)}) !\n\nVotre portefeuille sera rechargé automatiquement dès que tous les différents noms auront cotisé.\n\nNB : Tout le monde, y compris vous-même pour vos différents noms, doit cotiser !`;
}

export function renderAdvanceReminderMessage(
  lang: string,
  name: string,
  sessionTitle: string,
  amount: number,
  daysBefore: number,
): string {
  const firstName = name.trim().split(/\s+/)[0] || name || "";
  if (lang === "en") {
    return `${firstName ? `Hello, ${firstName} 👋` : "Hello 👋"} Reminder: your contribution of ${formatXAF(amount)} for ${sessionTitle} is due in ${daysBefore} day(s). You can pay ahead now directly in the app!`;
  }
  return `${firstName ? `Salut, ${firstName} 👋` : "Salut 👋"} Rappel : votre cotisation de ${formatXAF(amount)} pour « ${sessionTitle} » arrive dans ${daysBefore} jour(s). Vous pouvez cotiser dès maintenant en toute sérénité dans l'application !`;
}

export function renderOverdueBlockingMessage(
  lang: string,
  name: string,
  cotisationTitle: string,
  amount: number,
): string {
  const firstName = name.trim().split(/\s+/)[0] || name || "";
  if (lang === "en") {
    return `${firstName ? `Hello, ${firstName} 👋` : "Hello 👋"} ⚠️ OVERDUE CONTRIBUTION\n\nYour contribution of ${formatXAF(amount)} for "${cotisationTitle}" is still unpaid.\n\nThe entire tontine is waiting for your contribution to release the payout to this week's beneficiary and move to the next week.\n\nPlease log into the app and settle your contribution now!`;
  }
  return `${firstName ? `Salut, ${firstName} 👋` : "Salut 👋"} ⚠️ COTISATION EN RETARD\n\nVotre contribution de ${formatXAF(amount)} pour « ${cotisationTitle} » est toujours impayée.\n\nToute la tontine attend votre cotisation pour pouvoir débloquer la cagnotte du bénéficiaire et passer à la semaine suivante.\n\nMerci de vous connecter à l'application pour régler votre part dès maintenant !`;
}

export function isSessionCycleFinished(params: {
  status: string;
  type: TontineType;
  startDate: Date | null;
  officialPositions?: (number | null)[];
  maxPosition?: number | null;
  isDrawCompleted?: boolean;
  now?: Date;
}): boolean {
  if (params.status === "CLOSED") return true;
  if (!params.startDate) return false;

  let maxPos = params.maxPosition ?? 0;
  let isDrawn = params.isDrawCompleted;

  if (params.officialPositions !== undefined) {
    if (params.officialPositions.length === 0) return false;
    isDrawn = params.officialPositions.every((p) => p !== null && p > 0);
    maxPos = Math.max(0, ...params.officialPositions.map((p) => p ?? 0));
  }

  if (!isDrawn || maxPos <= 0) return false;

  const sessionEndDate = getCycleDateForRound(params.type, params.startDate, maxPos);
  const now = params.now ?? new Date();
  const dueDate = getNextDueDate(params.type, now);

  return dueDate > sessionEndDate;
}

export function renderLastDayUnpaidFinesMessage(
  lang: string,
  name: string,
  cotisationTitle: string,
  amount: number,
): string {
  const firstName = name.trim().split(/\s+/)[0] || name || "";
  if (lang === "en") {
    return `${firstName ? `Hello, ${firstName} 👋` : "Hello 👋"}\n\nToday is the final contribution day of the cycle for "${cotisationTitle}". You still have ${formatXAF(amount)} in unpaid fines.\n\n⚠️ You must pay your fines now. Otherwise, when this cycle ends you will be automatically removed from this cotisation and blocked from continuing or joining any other cotisation until your fines are settled.`;
  }
  return `${firstName ? `Salut, ${firstName} 👋` : "Salut 👋"}\n\nAujourd'hui est le dernier jour de cotisation du cycle pour « ${cotisationTitle} ». Il vous reste ${formatXAF(amount)} d'amendes impayées.\n\n⚠️ Vous devez impérativement rembourser vos amendes maintenant. Dans le cas contraire, à la fin du cycle vous serez automatiquement retiré(e) de cette cotisation et ne pourrez ni la continuer ni intégrer une autre cotisation tant que vos amendes ne seront pas payées.`;
}

export function renderCycleEndRemovedUnpaidFinesMessage(
  lang: string,
  name: string,
  cotisationTitle: string,
  amount: number,
): string {
  const firstName = name.trim().split(/\s+/)[0] || name || "";
  if (lang === "en") {
    return `${firstName ? `Hello, ${firstName} 👋` : "Hello 👋"}\n\nThe cycle for "${cotisationTitle}" has ended. Because you still have ${formatXAF(amount)} in unpaid fines, you have been automatically removed from this cotisation.\n\nYou cannot continue this cotisation or join any other cotisation until your fines are settled. Once you pay your fines, you will be able to rejoin.`;
  }
  return `${firstName ? `Salut, ${firstName} 👋` : "Salut 👋"}\n\nLe cycle de la cotisation « ${cotisationTitle} » est terminé. Comme il vous reste ${formatXAF(amount)} d'amendes impayées, vous avez été automatiquement retiré(e) de cette cotisation.\n\nVous ne pouvez ni continuer cette cotisation ni intégrer une autre cotisation tant que vos amendes ne sont pas réglées. Dès que vous aurez payé vos amendes, vous pourrez réintégrer la cotisation.`;
}

export function renderCycleEndStayOrLeaveMessage(
  lang: string,
  name: string,
  cotisationTitle: string,
): string {
  const firstName = name.trim().split(/\s+/)[0] || name || "";
  if (lang === "en") {
    return `${firstName ? `Hello, ${firstName} 👋` : "Hello 👋"}\n\nThe cycle for "${cotisationTitle}" is complete! Since you have no unpaid fines, you remain enrolled for the next cycle. You can freely choose to stay in this cotisation or leave it before the next cycle begins.`;
  }
  return `${firstName ? `Salut, ${firstName} 👋` : "Salut 👋"}\n\nLe cycle de la cotisation « ${cotisationTitle} » est terminé ! Comme vous n'avez aucune amende impayée, vous restez automatiquement membre pour la suite. Vous avez la possibilité de rester dans cette cotisation ou de la quitter librement.`;
}

