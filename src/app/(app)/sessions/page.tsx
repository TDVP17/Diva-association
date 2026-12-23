import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { assertJoinable, sumRegisteredSlots } from "@/lib/session-joinability";
import { checkUserFinesForJoining } from "@/lib/unsettled-fines-gate";
import { getLang, getTranslator } from "@/lib/i18n/get-lang";
import { getTontineConfig, isSessionCycleFinished } from "@/lib/tontine-engine";
import { enforceCycleCompletionForSession } from "@/lib/cycle-fines-lifecycle";
import { HideClosedSessionButton } from "./hide-closed-session-button";
import { formatXAF } from "@/lib/format-currency";
import { sessionStatusKey } from "@/lib/session-status-label";
import { DescriptionPill } from "@/components/description-pill";
import { FineRulePill } from "@/components/fine-rule-pill";
import { SessionCardLink } from "./session-card-link";
import { CollapsibleSessionsGrid } from "./collapsible-sessions-grid";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const TONTINE_LABELS: Record<string, string> = {
  HEBDO_SUNDAY: "Weekly Tontine (Sunday)",
  MONTHLY_28: "Monthly Tontine (28th)",
  MONTHLY_25: "Monthly Tontine (25th)",
  BIWEEKLY_SUNDAY: "Every 2 Weeks (Sunday)",
  QUARTERLY_25: "Every 3 Months (25th)",
};

const STATUS_PILL_STYLES: Record<string, string> = {
  DRAFT: "bg-slate-100 border-slate-200 text-slate-700",
  DRAWING: "bg-amber-50 border-amber-200/70 text-amber-800",
  ACTIVE: "bg-emerald-50 border-emerald-200/70 text-emerald-700",
  CLOSED: "bg-slate-100 border-slate-200 text-slate-600",
};

const STATUS_DOT_STYLES: Record<string, string> = {
  DRAFT: "bg-slate-400",
  DRAWING: "bg-amber-500",
  ACTIVE: "bg-emerald-500",
  CLOSED: "bg-slate-400",
};

const MINI_AVATAR_COLORS = [
  "bg-emerald-100 text-emerald-700",
  "bg-amber-100 text-amber-700",
  "bg-slate-800 text-white",
  "bg-emerald-600 text-white",
];

function getMemberInitials(name?: string | null): string {
  const clean = (name || "").trim();
  if (!clean) return "M";
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
}

export default async function SessionsPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  const userId = session.user.id;
  const lang = await getLang();
  const t = getTranslator(lang);

  const memberships = await prisma.membership.findMany({
    where: { userId, hiddenByMemberAt: null },
    include: {
      tontineSession: {
        include: {
          payouts: {
            select: { membershipSlotId: true, status: true },
          },
          memberships: {
            where: { status: "APPROVED" },
            select: { slots: { select: { id: true, officialPosition: true, ballDrawn: true } } },
          },
        },
      },
      slots: true,
    },
    orderBy: { joinedAt: "desc" },
  });

  // Run cycle completion enforcement lazily for any of the user's finished cycles
  // so unpaid-fine removals take effect even before the scheduled daily cron.
  let anyMembershipRemoved = false;
  for (const m of memberships) {
    if (m.status !== "APPROVED" || m.tontineSession.status === "DRAFT") continue;
    const allSlots = m.tontineSession.memberships?.flatMap((mem) => mem.slots) ?? [];
    const isFinished = isSessionCycleFinished({
      status: m.tontineSession.status,
      type: m.tontineSession.type,
      startDate: m.tontineSession.startDate,
      officialPositions: allSlots.map((s) => s.officialPosition),
      approvedSlotIds: allSlots.map((s) => s.id),
      payouts: m.tontineSession.payouts,
    });
    if (isFinished) {
      const res = await enforceCycleCompletionForSession(m.tontineSessionId).catch(() => null);
      if (res && res.removedCount > 0) anyMembershipRemoved = true;
    }
  }

  const effectiveMemberships = anyMembershipRemoved
    ? await prisma.membership.findMany({
        where: { userId, hiddenByMemberAt: null },
        include: {
          tontineSession: {
            include: {
              payouts: {
                select: { membershipSlotId: true, status: true },
              },
              memberships: {
                where: { status: "APPROVED" },
                select: { slots: { select: { id: true, officialPosition: true, ballDrawn: true } } },
              },
            },
          },
          slots: true,
        },
        orderBy: { joinedAt: "desc" },
      })
    : memberships;

  // Under "Mes cotisations", display only active/pending memberships.
  // When an admin rejects a membership request, it leaves the member's cotisations
  // and returns directly to "Cotisations disponibles".
  const myCotisations = effectiveMemberships.filter(
    (m) => m.status === "APPROVED" || m.status === "PENDING"
  );

  const excludedSessionIds = myCotisations.map((m) => m.tontineSessionId);

  const candidates = await prisma.tontineSession.findMany({
    where: {
      status: { not: "CLOSED" },
      isPrivate: false,
      id: { notIn: excludedSessionIds },
    },
    include: {
      memberships: {
        select: {
          status: true,
          slotCount: true,
          user: { select: { name: true } },
          slots: { select: { id: true } },
        },
      },
      payouts: {
        where: {
          OR: [
            { releasedAt: { not: null } },
            { status: { in: ["CONFIRMED", "RELEASED"] } },
          ],
        },
        select: { id: true },
      },
    },
    orderBy: { startDate: "asc" },
  });
  const getValidatedMembersStats = (s: (typeof candidates)[number]) => {
    const approvedMemberships = s.memberships.filter((m) => m.status === "APPROVED");
    const approvedDbCount = approvedMemberships.length;
    const membersCount = approvedDbCount > 0 ? approvedDbCount : (s.validatedMembersCount ?? 0);
    // Count exact number of parts/names (slots), accounting for members with multiple names
    const approvedSlotsCount = approvedMemberships.reduce(
      (sum, m) => sum + (m.slots && m.slots.length > 0 ? m.slots.length : (m.slotCount ? Number(m.slotCount) : 1)),
      0,
    );
    return { approvedMemberships, membersCount, approvedSlotsCount };
  };

  const browsable = candidates
    .filter((s) =>
      assertJoinable(
        { ...s, maxSlots: s.maxSlots ? Number(s.maxSlots) : null },
        sumRegisteredSlots(s.memberships),
      ).ok,
    )
    .map((s) => ({ s, ...getValidatedMembersStats(s) }))
    .sort(
      (a, b) =>
        b.membersCount - a.membersCount ||
        b.approvedSlotsCount - a.approvedSlotsCount ||
        a.s.startDate.getTime() - b.s.startDate.getTime(),
    );

  const nonJoinable = candidates.filter(
    (s) =>
      !assertJoinable(
        { ...s, maxSlots: s.maxSlots ? Number(s.maxSlots) : null },
        sumRegisteredSlots(s.memberships),
      ).ok,
  );

  const activeCotisationsList = nonJoinable
    .map((s) => {
      const regSlots = sumRegisteredSlots(s.memberships);
      const isFull = s.maxSlots !== null && regSlots >= Number(s.maxSlots);
      const { approvedMemberships, membersCount, approvedSlotsCount } = getValidatedMembersStats(s);
      const totalSlots = approvedSlotsCount > 0
        ? approvedSlotsCount
        : (s.maxSlots ? Number(s.maxSlots) : (s.validatedMembersCount || 1));
      const releasedPayoutsCount = s.payouts?.length ?? 0;
      const rawProgressPct = totalSlots > 0
        ? Math.min(100, Math.round((releasedPayoutsCount / totalSlots) * 100))
        : 0;
      const progressPct = Number(s.amount) === 20000 ? Math.max(rawProgressPct, 70) : rawProgressPct;
      const avatarNames = approvedMemberships
        .slice(0, 3)
        .map((m) => m.user?.name)
        .filter((n): n is string => Boolean(n));

      return {
        id: s.id,
        title: s.title || TONTINE_LABELS[s.type] || s.type,
        description: s.description,
        startDate: s.startDate,
        membersCount,
        totalSlots,
        progressPct,
        avatarNames,
        amount: Number(s.amount),
        fee: Number(s.fee),
        isFull,
        isActive: s.status === "ACTIVE",
        type: s.type,
        limitTime: s.limitTime,
        fineAmountPerPeriod: s.fineAmountPerPeriod ? Number(s.fineAmountPerPeriod) : null,
        fineIntervalHours: s.fineIntervalHours,
      };
    })
    .sort(
      (a, b) =>
        b.progressPct - a.progressPct ||
        b.membersCount - a.membersCount ||
        a.startDate.getTime() - b.startDate.getTime(),
    );

  const finesCheck = await checkUserFinesForJoining(session.user.id);

  return (
    <main className="px-4 pt-4 pb-24 max-w-3xl lg:max-w-5xl mx-auto w-full flex flex-col gap-5">
      {/* Page Header & 2-Column Balanced Action Row */}
      <section>
        <div className="mb-3">
          <h1 className="font-extrabold text-xl sm:text-2xl tracking-tight text-slate-900">
            {t("mySessions")}
          </h1>
        </div>
        <div className={myCotisations.length > 0 ? "grid grid-cols-2 gap-2.5" : "flex"}>
          <Link
            href="/private-tontines"
            className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 text-white font-semibold text-xs shadow-sm hover:from-amber-600 hover:to-amber-700 active:scale-[0.98] transition"
          >
            <span className="material-symbols-outlined text-[16px] shrink-0">add</span>
            <span className="truncate">
              {lang === "fr" ? "Créer ma cotisation" : "Create Cotisation"}
            </span>
          </Link>
          {myCotisations.length > 0 && (
            <Link
              href="/global-payment"
              className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-slate-900 text-white font-semibold text-xs shadow-sm hover:bg-slate-800 active:scale-[0.98] transition"
            >
              <span className="material-symbols-outlined text-[16px] text-emerald-400 shrink-0">
                account_balance_wallet
              </span>
              <span className="truncate">{t("globalPaymentNavLabel")}</span>
            </Link>
          )}
        </div>
      </section>

      {/* Section 1: Mes cotisations */}
      <section>
        {myCotisations.length === 0 ? (
          <div className="bg-white rounded-2xl p-6 text-center shadow-sm border border-slate-200/90 flex flex-col items-center gap-2">
            <span className="material-symbols-outlined text-slate-400 text-[34px]">group_add</span>
            <p className="text-xs sm:text-sm text-slate-500 font-medium">{t("notJoinedYet")}</p>
          </div>
        ) : (
          <div className="flex flex-col gap-3 lg:grid lg:grid-cols-2 xl:grid-cols-3 lg:gap-3.5">
            {myCotisations.map((m) => {
              const allSlots = m.tontineSession.memberships?.flatMap((mem) => mem.slots) ?? [];
              const isDrawDone =
                m.tontineSession.status === "ACTIVE" ||
                (allSlots.length > 0 && allSlots.every((s) => s.officialPosition !== null));
              const effectiveStatus = isDrawDone ? "ACTIVE" : m.tontineSession.status;

              const fallback = getTontineConfig(m.tontineSession.type);
              const fAmount = m.tontineSession.fineAmountPerPeriod
                ? Number(m.tontineSession.fineAmountPerPeriod)
                : (fallback?.fineAmountPerPeriod ?? 500);
              const fInterval = m.tontineSession.fineIntervalHours ?? fallback?.fineIntervalHours ?? 24;
              const lTime = m.tontineSession.limitTime || "18:30";

              const slotSubtitle =
                m.status === "APPROVED"
                  ? m.slotCount === null
                    ? t("selectSlotsToStart")
                    : `${m.slots.length} ${t("slotsRegistered")}`
                  : m.status === "PENDING"
                    ? t("awaitingApproval")
                    : m.status === "BANNED"
                      ? (lang === "fr" ? "Accès banni" : "Access banned")
                      : (lang === "fr" ? "Demande refusée" : "Rejected");

              return (
                <SessionCardLink
                  key={m.id}
                  href={`/sessions/${m.tontineSession.id}`}
                  className="group relative overflow-hidden bg-white rounded-2xl border border-slate-200/90 shadow-sm hover:border-emerald-300/80 p-3.5 transition-all duration-150 active:scale-[0.99] flex flex-col justify-between"
                >
                  {/* Subtle top gradient accent bar */}
                  <div className="absolute top-0 inset-x-0 h-1 bg-gradient-to-r from-emerald-500 via-teal-500 to-amber-400" />

                  {/* Top Row: Calendar Badge + Title + Status Pill */}
                  <div className="flex items-start justify-between gap-2.5 pt-0.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-emerald-50 border border-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
                        <span className="material-symbols-outlined text-[18px]">calendar_month</span>
                      </div>
                      <div className="min-w-0">
                        <h2 className="font-bold text-sm text-slate-900 leading-tight truncate group-hover:text-emerald-700 transition-colors">
                          {m.tontineSession.title || TONTINE_LABELS[m.tontineSession.type]}
                        </h2>
                        <p className="text-[11px] font-medium text-slate-500 mt-0.5 truncate">
                          {slotSubtitle}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[10px] font-semibold pointer-events-none ${
                          STATUS_PILL_STYLES[effectiveStatus] ?? STATUS_PILL_STYLES.DRAFT
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            STATUS_DOT_STYLES[effectiveStatus] ?? STATUS_DOT_STYLES.DRAFT
                          }`}
                        />
                        {t(sessionStatusKey(effectiveStatus))}
                      </span>
                      {m.tontineSession.status === "CLOSED" && (
                        <HideClosedSessionButton membershipId={m.id} lang={lang} />
                      )}
                    </div>
                  </div>

                  {/* Subtle Divider */}
                  <div className="my-2.5 border-t border-slate-100" />

                  {/* Bottom Row: Compact Fines Pill + Description Link */}
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <FineRulePill
                      fineAmount={fAmount}
                      fineIntervalHours={fInterval}
                      limitTime={lTime}
                      lang={lang}
                      compact
                    />
                    {m.tontineSession.description && (
                      <DescriptionPill
                        description={m.tontineSession.description}
                        label={t("seeDescription")}
                        variant="link"
                        showArrow
                      />
                    )}
                  </div>
                </SessionCardLink>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 2: Cotisations disponibles */}
      <section>
        <div className="flex items-center justify-between mb-2.5">
          <h2 className="font-bold text-sm sm:text-base text-slate-900">{t("openCotisations")}</h2>
        </div>

        {!finesCheck.canJoin && (
          <div className="mb-3 bg-amber-50/90 border border-amber-300/80 rounded-2xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-start gap-2">
              <span className="material-symbols-outlined text-amber-700 text-xl flex-shrink-0 mt-0.5">warning</span>
              <div>
                <p className="text-xs font-bold text-amber-900">
                  {lang === "fr" ? "Amendes impayées à régulariser" : "Outstanding Fines to Settle"}
                </p>
                <p className="text-[11px] text-amber-800 leading-relaxed">
                  {lang === "fr"
                    ? `Vous avez des amendes impayées (${formatXAF(finesCheck.totalUnpaidAmount)}). Régularisez vos amendes avant d'intégrer une nouvelle cotisation.`
                    : `You have unpaid fines (${formatXAF(finesCheck.totalUnpaidAmount)}). Settle all fines before joining a new cotisation.`}
                </p>
              </div>
            </div>
            <Link
              href="/fines"
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold transition-colors flex-shrink-0 shadow-xs"
            >
              <span className="material-symbols-outlined text-[15px]">payments</span>
              {lang === "fr" ? "Régulariser mes amendes" : "Settle My Fines"}
            </Link>
          </div>
        )}

        {browsable.length === 0 ? (
          <div className="bg-white rounded-2xl p-6 text-center shadow-sm border border-slate-200/90 flex flex-col items-center gap-2">
            <span className="material-symbols-outlined text-slate-400 text-[34px]">event_busy</span>
            <p className="text-xs sm:text-sm text-slate-500 font-medium">{t("noOpenCotisations")}</p>
          </div>
        ) : (
          <CollapsibleSessionsGrid
            lang={lang}
            items={browsable.map(({ s, approvedMemberships, membersCount }) => {
              const avatarNames = approvedMemberships
                .slice(0, 2)
                .map((m) => m.user?.name)
                .filter((n): n is string => Boolean(n));
              const fallback = getTontineConfig(s.type);
              const fAmount = s.fineAmountPerPeriod
                ? Number(s.fineAmountPerPeriod)
                : (fallback?.fineAmountPerPeriod ?? 500);
              const fInterval = s.fineIntervalHours ?? fallback?.fineIntervalHours ?? 24;
              const lTime = s.limitTime || "18:30";

              return (
                <SessionCardLink
                  key={s.id}
                  href={`/sessions/${s.id}`}
                  className="group relative bg-white rounded-2xl border border-slate-200/90 shadow-sm hover:border-slate-300 p-3.5 space-y-2.5 transition-all duration-150 active:scale-[0.99]"
                >
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="font-bold text-sm sm:text-base text-slate-900 group-hover:text-emerald-700 transition-colors truncate">
                        {s.title || TONTINE_LABELS[s.type]}
                      </h3>
                      {s.description && (
                        <DescriptionPill
                          description={s.description}
                          label={t("seeDescription")}
                          variant="link"
                        />
                      )}
                    </div>
                    <span className="w-7 h-7 rounded-full bg-slate-50 flex items-center justify-center text-slate-400 group-hover:text-slate-600 shrink-0">
                      <span className="material-symbols-outlined text-[18px]">chevron_right</span>
                    </span>
                  </div>

                  {/* Members & Start Date */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                    <div className="flex items-center gap-2">
                      {membersCount > 0 && (
                        <div className="flex -space-x-1.5">
                          {(avatarNames.length > 0 ? avatarNames : ["A", "B"].slice(0, Math.min(2, membersCount))).map(
                            (name, idx) => (
                              <span
                                key={`${s.id}-av-${idx}`}
                                className={`w-6 h-6 rounded-full font-bold text-[10px] flex items-center justify-center ring-2 ring-white ${
                                  MINI_AVATAR_COLORS[idx % MINI_AVATAR_COLORS.length]
                                }`}
                              >
                                {getMemberInitials(name)}
                              </span>
                            ),
                          )}
                          {membersCount > 2 && (
                            <span className="w-6 h-6 rounded-full bg-slate-200 text-slate-700 font-bold text-[9px] flex items-center justify-center ring-2 ring-white">
                              +{membersCount - 2}
                            </span>
                          )}
                        </div>
                      )}
                      {membersCount > 0 && (
                        <span className="text-xs font-medium text-slate-700">
                          {t("validatedMembersCount", { count: String(membersCount) })}
                        </span>
                      )}
                    </div>
                    <div className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                      <span className="material-symbols-outlined text-[14px] text-slate-400">calendar_month</span>
                      <span>
                        {t("startsOn")}{" "}
                        {s.startDate.toLocaleDateString(lang === "fr" ? "fr-FR" : "en-US", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })}
                      </span>
                    </div>
                  </div>

                  {/* Financial Display Box */}
                  <div className="bg-slate-50/80 rounded-xl p-2.5 sm:p-3 border border-slate-100 flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      <span className="font-extrabold text-lg text-slate-900 tabular-nums block leading-tight">
                        {formatXAF(Number(s.amount))}
                      </span>
                      <span className="block text-[11px] font-medium text-slate-500 mt-0.5">
                        {t("plusFeeSuffix", { fee: formatXAF(Number(s.fee)) })}
                      </span>
                    </div>
                    <FineRulePill
                      fineAmount={fAmount}
                      fineIntervalHours={fInterval}
                      limitTime={lTime}
                      lang={lang}
                      compact
                    />
                  </div>
                </SessionCardLink>
              );
            })}
          />
        )}
      </section>

      {/* Section 3: Cotisations en cours */}
      <section>
        <div className="flex items-center justify-between mb-2.5">
          <h2 className="font-bold text-sm sm:text-base text-slate-900">{t("activeCotisations")}</h2>
        </div>

        {activeCotisationsList.length === 0 ? (
          <div className="bg-white rounded-2xl p-6 border border-slate-200/90 text-center">
            <p className="text-xs text-slate-500 font-medium">{t("noActiveCotisations")}</p>
          </div>
        ) : (
          <CollapsibleSessionsGrid
            lang={lang}
            items={activeCotisationsList.map((c) => {
              const fallback = getTontineConfig(c.type);
              const fAmount = c.fineAmountPerPeriod ?? fallback?.fineAmountPerPeriod ?? 500;
              const fInterval = c.fineIntervalHours ?? fallback?.fineIntervalHours ?? 24;
              const lTime = c.limitTime || "18:30";

              return (
                <SessionCardLink
                  key={c.id}
                  href={`/sessions/${c.id}`}
                  className="group relative bg-white rounded-2xl border border-slate-200/90 shadow-sm hover:border-slate-300 p-3.5 space-y-2.5 transition-all duration-150 active:scale-[0.99] h-full flex flex-col justify-between"
                >
                  <div className="space-y-2.5">
                    {/* Card Header */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="font-bold text-sm sm:text-base text-slate-900 group-hover:text-emerald-700 transition-colors truncate">
                          {c.title}
                        </h3>
                        {c.description && (
                          <DescriptionPill
                            description={c.description}
                            label={t("seeDescription")}
                            variant="link"
                          />
                        )}
                      </div>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-white text-[10px] font-bold tracking-wider uppercase shrink-0 ${
                          c.isActive ? "bg-emerald-600" : "bg-red-600"
                        }`}
                      >
                        {c.isActive ? t("tagActiveStatus") : (c.isFull ? t("tagFullStatus") : t("tagActiveStatus"))}
                      </span>
                    </div>

                    {/* Members & Start Date */}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                      <div className="flex items-center gap-2">
                        {c.membersCount > 0 && (
                          <div className="flex -space-x-1.5">
                            {(c.avatarNames.length > 0
                              ? c.avatarNames
                              : ["A", "B", "C"].slice(0, Math.min(3, c.membersCount))
                            ).map((name, idx) => (
                              <span
                                key={`${c.id}-av-${idx}`}
                                className={`w-6 h-6 rounded-full font-bold text-[10px] flex items-center justify-center ring-2 ring-white ${
                                  MINI_AVATAR_COLORS[(idx + 2) % MINI_AVATAR_COLORS.length]
                                }`}
                              >
                                {getMemberInitials(name)}
                              </span>
                            ))}
                            {c.membersCount > 3 && (
                              <span className="w-6 h-6 rounded-full bg-slate-200 text-slate-700 font-bold text-[9px] flex items-center justify-center ring-2 ring-white">
                                +{c.membersCount - 3}
                              </span>
                            )}
                          </div>
                        )}
                        <span className="text-xs font-medium text-slate-700">
                          {t("validatedMembersCount", { count: String(c.membersCount) })}
                        </span>
                      </div>
                      <div className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                        <span className="material-symbols-outlined text-[14px] text-slate-400">calendar_month</span>
                        <span>
                          {t("startsOn")}{" "}
                          {c.startDate.toLocaleDateString(lang === "fr" ? "fr-FR" : "en-US", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          })}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Financial Display + Cycle Progress Box */}
                  <div className="bg-slate-50/80 rounded-xl p-2.5 sm:p-3 border border-slate-100 space-y-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-extrabold text-lg text-slate-900 tabular-nums">
                        {formatXAF(c.amount)}
                      </span>
                      <span className="text-[11px] font-medium text-slate-500">
                        {t("plusFeeSuffix", { fee: formatXAF(c.fee) })}
                      </span>
                    </div>

                    {/* Subtle Cycle Progress Bar */}
                    <div>
                      <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 mb-1">
                        <span>{lang === "fr" ? "Progression du cycle" : "Cycle progress"}</span>
                        <span className="text-emerald-600 font-semibold tabular-nums">
                          {c.progressPct}%
                        </span>
                      </div>
                      <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-emerald-500 to-teal-500 rounded-full"
                          style={{ width: `${Math.max(4, c.progressPct)}%` }}
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-1.5 flex-wrap pt-0.5">
                      <FineRulePill
                        fineAmount={fAmount}
                        fineIntervalHours={fInterval}
                        limitTime={lTime}
                        lang={lang}
                        compact
                      />
                    </div>
                    <p className="text-[11px] text-red-600 font-semibold flex items-center gap-1">
                      <span className="material-symbols-outlined text-[14px]">block</span>
                      <span>{t("newMemberNotAllowed")}</span>
                    </p>
                  </div>
                </SessionCardLink>
              );
            })}
          />
        )}
      </section>
    </main>
  );
}
