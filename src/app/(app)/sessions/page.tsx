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
import { PotAmountBadge } from "./pot-amount-badge";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const TONTINE_LABELS: Record<string, string> = {
  HEBDO_SUNDAY: "Weekly Tontine (Sunday)",
  MONTHLY_28: "Monthly Tontine (28th)",
  MONTHLY_25: "Monthly Tontine (25th)",
  BIWEEKLY_SUNDAY: "Every 2 Weeks (Sunday)",
  QUARTERLY_25: "Every 3 Months (25th)",
};

const STATUS_STYLES: Record<string, string> = {
  DRAFT: "bg-surface-container-high text-on-surface-variant",
  DRAWING: "bg-secondary-fixed-dim/20 text-on-secondary-fixed-variant",
  ACTIVE: "bg-primary/10 text-primary",
  CLOSED: "bg-surface-container-high text-on-surface-variant",
};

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
          slots: { select: { id: true } },
        },
      },
    },
    orderBy: { startDate: "asc" },
  });
  const browsable = candidates.filter(
    (s) =>
      assertJoinable(
        { ...s, maxSlots: s.maxSlots ? Number(s.maxSlots) : null },
        sumRegisteredSlots(s.memberships),
      ).ok,
  );
  const nonJoinable = candidates.filter(
    (s) =>
      !assertJoinable(
        { ...s, maxSlots: s.maxSlots ? Number(s.maxSlots) : null },
        sumRegisteredSlots(s.memberships),
      ).ok,
  );

  const activeCotisationsList = nonJoinable.map((s) => {
    const regSlots = sumRegisteredSlots(s.memberships);
    const isFull = s.maxSlots !== null && regSlots >= Number(s.maxSlots);
    const approvedMemberships = s.memberships.filter((m) => m.status === "APPROVED");
    const approvedDbCount = approvedMemberships.length;
    const membersCount = approvedDbCount > 0 ? approvedDbCount : (s.validatedMembersCount ?? 0);
    // Count exact number of parts/names (slots), accounting for members with multiple names
    const approvedSlotsCount = approvedMemberships.reduce(
      (sum, m) => sum + (m.slots && m.slots.length > 0 ? m.slots.length : (m.slotCount ? Number(m.slotCount) : 1)),
      0,
    );
    const totalSlots = approvedSlotsCount > 0
      ? approvedSlotsCount
      : (s.maxSlots ? Number(s.maxSlots) : (s.validatedMembersCount || 1));
    return {
      id: s.id,
      title: s.title || TONTINE_LABELS[s.type] || s.type,
      description: s.description,
      startDate: s.startDate,
      membersCount,
      totalSlots,
      amount: Number(s.amount),
      fee: Number(s.fee),
      isFull,
      isActive: s.status === "ACTIVE",
      type: s.type,
      limitTime: s.limitTime,
      fineAmountPerPeriod: s.fineAmountPerPeriod ? Number(s.fineAmountPerPeriod) : null,
      fineIntervalHours: s.fineIntervalHours,
    };
  });

  const finesCheck = await checkUserFinesForJoining(session.user.id);

  return (
    <main className="px-container-padding py-stack-gap-lg max-w-3xl lg:max-w-6xl mx-auto w-full flex flex-col gap-section-margin">
      <section>
        <div className="sticky top-16 z-30 bg-background py-2 -mx-container-padding px-container-padding mb-stack-gap-md flex items-center justify-between gap-2 flex-wrap">
          <h2 className="font-title-md text-title-md text-primary">{t("mySessions")}</h2>
          <div className="flex items-center gap-2">
            <Link
              href="/private-tontines"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-50 border border-amber-300/80 text-amber-900 font-label-sm text-label-sm font-semibold hover:bg-amber-100 transition-colors flex-shrink-0"
            >
              <span className="material-symbols-outlined text-[16px]">lock</span>
              {lang === "fr" ? "Créer ma cotisation" : "Create My Cotisation"}
            </Link>
            {myCotisations.length > 0 && (
              <Link
                href="/global-payment"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/10 text-primary font-label-sm text-label-sm hover:bg-primary/20 transition-colors flex-shrink-0"
              >
                <span className="material-symbols-outlined text-[16px]">account_balance_wallet</span>
                {t("globalPaymentNavLabel")}
              </Link>
            )}
          </div>
        </div>
        {myCotisations.length === 0 ? (
          <div className="bg-white rounded-xl p-8 text-center shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant flex flex-col items-center gap-stack-gap-sm">
            <span className="material-symbols-outlined text-outline text-[40px]">group_add</span>
            <p className="font-body-md text-body-md text-on-surface-variant">{t("notJoinedYet")}</p>
          </div>
        ) : (
          <div className="flex flex-col gap-stack-gap-md lg:grid lg:grid-cols-2 xl:grid-cols-3 lg:gap-stack-gap-md">
            {myCotisations.map((m) => (
              <SessionCardLink
                key={m.id}
                href={`/sessions/${m.tontineSession.id}`}
                className="group relative bg-white rounded-2xl p-3.5 sm:p-4 shadow-sm border-2 border-emerald-900/20 hover:border-emerald-700 flex items-center justify-between transition-all duration-150 active:scale-[0.98] active:bg-emerald-50/80 active:border-emerald-700 active:shadow-inner"
              >
                <div>
                  <h3 className="text-sm font-semibold text-on-surface group-hover:text-primary transition-colors">
                    {m.tontineSession.title || TONTINE_LABELS[m.tontineSession.type]}
                  </h3>
                  {m.tontineSession.description && (
                    <DescriptionPill
                      description={m.tontineSession.description}
                      label={t("seeDescription")}
                    />
                  )}
                  <p className="text-xs text-on-surface-variant mt-0.5">
                    {m.status === "APPROVED"
                      ? m.slotCount === null
                        ? t("selectSlotsToStart")
                        : `${m.slots.length} ${t("slotsRegistered")}`
                      : m.status === "PENDING"
                        ? t("awaitingApproval")
                        : m.status === "BANNED"
                          ? (lang === "fr" ? "Accès banni" : "Access banned")
                          : (lang === "fr" ? "Demande refusée (cliquez pour redemander)" : "Rejected (tap to re-apply)")}
                  </p>
                  {(() => {
                    const fallback = getTontineConfig(m.tontineSession.type);
                    const fAmount = m.tontineSession.fineAmountPerPeriod
                      ? Number(m.tontineSession.fineAmountPerPeriod)
                      : (fallback?.fineAmountPerPeriod ?? 500);
                    const fInterval = m.tontineSession.fineIntervalHours ?? fallback?.fineIntervalHours ?? 24;
                    const lTime = m.tontineSession.limitTime || "18:30";
                    return (
                      <FineRulePill
                        fineAmount={fAmount}
                        fineIntervalHours={fInterval}
                        limitTime={lTime}
                        lang={lang}
                      />
                    );
                  })()}
                </div>
                <div className="relative z-10 flex items-center gap-1 flex-shrink-0">
                  {(() => {
                    const allSlots = m.tontineSession.memberships?.flatMap((mem) => mem.slots) ?? [];
                    const isDrawDone =
                      m.tontineSession.status === "ACTIVE" ||
                      (allSlots.length > 0 && allSlots.every((s) => s.officialPosition !== null));
                    const effectiveStatus = isDrawDone ? "ACTIVE" : m.tontineSession.status;

                    return (
                      <span
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded pointer-events-none ${STATUS_STYLES[effectiveStatus]}`}
                      >
                        {t(sessionStatusKey(effectiveStatus))}
                      </span>
                    );
                  })()}
                  {m.tontineSession.status === "CLOSED" && (
                    <HideClosedSessionButton membershipId={m.id} lang={lang} />
                  )}
                </div>
              </SessionCardLink>
            ))}
          </div>
        )}
      </section>

      <section>
        <h2 className="font-title-md text-title-md text-primary mb-stack-gap-md">{t("openCotisations")}</h2>
        {!finesCheck.canJoin && (
          <div className="mb-stack-gap-md bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <span className="material-symbols-outlined text-amber-700 text-2xl flex-shrink-0 mt-0.5">warning</span>
              <div>
                <p className="font-label-md text-label-md font-bold text-amber-900">
                  {lang === "fr" ? "Amendes impayées à régulariser" : "Outstanding Fines to Settle"}
                </p>
                <p className="font-body-sm text-body-sm text-amber-800">
                  {lang === "fr"
                    ? `Vous avez des amendes impayées (${formatXAF(finesCheck.totalUnpaidAmount)}). Selon les règles de l'association, toutes vos amendes doivent être impérativement soldées avant de pouvoir intégrer une nouvelle cotisation.`
                    : `You have unpaid fines (${formatXAF(finesCheck.totalUnpaidAmount)}). All fines must be settled before joining a new cotisation.`}
                </p>
              </div>
            </div>
            <Link
              href="/fines"
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-label-sm text-label-sm transition-colors flex-shrink-0 shadow-sm"
            >
              <span className="material-symbols-outlined text-[16px]">payments</span>
              {lang === "fr" ? "Régulariser mes amendes" : "Settle My Fines"}
            </Link>
          </div>
        )}
        {browsable.length === 0 ? (
          <div className="bg-white rounded-xl p-8 text-center shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant flex flex-col items-center gap-stack-gap-sm">
            <span className="material-symbols-outlined text-outline text-[40px]">event_busy</span>
            <p className="font-body-md text-body-md text-on-surface-variant">{t("noOpenCotisations")}</p>
          </div>
        ) : (
          <div className="flex flex-col gap-stack-gap-md lg:grid lg:grid-cols-2 xl:grid-cols-3 lg:gap-stack-gap-md">
            {browsable.map((s) => (
              <SessionCardLink
                key={s.id}
                href={`/sessions/${s.id}`}
                className="group relative bg-white rounded-2xl p-3.5 sm:p-4 shadow-sm border-2 border-emerald-900/20 hover:border-emerald-700 flex items-center justify-between transition-all duration-150 active:scale-[0.98] active:bg-emerald-50/80 active:border-emerald-700 active:shadow-inner"
              >
                <div>
                  <h3 className="text-sm font-semibold text-on-surface group-hover:text-primary transition-colors">
                    {s.title || TONTINE_LABELS[s.type]}
                  </h3>
                  {s.description && (
                    <DescriptionPill
                      description={s.description}
                      label={t("seeDescription")}
                    />
                  )}
                  <p className="text-xs text-on-surface-variant mt-0.5">
                    {t("startsOn")} {s.startDate.toLocaleDateString(lang === "fr" ? "fr-FR" : "en-US", { day: "numeric", month: "short", year: "numeric" })}
                  </p>
                  {(() => {
                    const approvedMemberships = s.memberships.filter((m) => m.status === "APPROVED");
                    const approvedDbCount = approvedMemberships.length;
                    const membersCount = approvedDbCount > 0 ? approvedDbCount : (s.validatedMembersCount ?? 0);
                    return (
                      <>
                        {membersCount > 0 && (
                          <p className="text-xs text-primary mt-0.5">
                            {t("validatedMembersCount", {
                              count: String(membersCount),
                            })}
                          </p>
                        )}
                        <p className="text-xs text-on-surface-variant mt-1 flex items-center gap-1 flex-wrap">
                          <span className="font-numeric-data text-on-surface font-semibold">{formatXAF(Number(s.amount))}</span>
                          <span>{t("plusFeeSuffix", { fee: formatXAF(Number(s.fee)) })}</span>
                        </p>
                        {(() => {
                          const fallback = getTontineConfig(s.type);
                          const fAmount = s.fineAmountPerPeriod
                            ? Number(s.fineAmountPerPeriod)
                            : (fallback?.fineAmountPerPeriod ?? 500);
                          const fInterval = s.fineIntervalHours ?? fallback?.fineIntervalHours ?? 24;
                          const lTime = s.limitTime || "18:30";
                          return (
                            <FineRulePill
                              fineAmount={fAmount}
                              fineIntervalHours={fInterval}
                              limitTime={lTime}
                              lang={lang}
                            />
                          );
                        })()}
                      </>
                    );
                  })()}
                </div>
                <span className="material-symbols-outlined text-outline text-[20px]">chevron_right</span>
              </SessionCardLink>
            ))}
          </div>
        )}
      </section>

      <section>
        <h2 className="font-title-md text-title-md text-primary mb-stack-gap-md">{t("activeCotisations")}</h2>
        {activeCotisationsList.length === 0 ? (
          <div className="bg-white rounded-xl p-8 border border-surface-variant text-center">
            <p className="font-label-sm text-label-sm text-on-surface-variant">
              {t("noActiveCotisations")}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-stack-gap-md lg:grid lg:grid-cols-2 xl:grid-cols-3 lg:gap-stack-gap-md">
            {activeCotisationsList.map((c) => (
              <SessionCardLink
                key={c.id}
                href={`/sessions/${c.id}`}
                className="group relative bg-white rounded-2xl p-3.5 sm:p-4 shadow-sm border-2 border-emerald-900/20 hover:border-emerald-700 flex items-center justify-between transition-all duration-150 active:scale-[0.98] active:bg-emerald-50/80 active:border-emerald-700 active:shadow-inner h-full"
              >
                <div>
                  <h3 className="text-sm font-semibold text-on-surface group-hover:text-primary transition-colors">
                    {c.title}
                  </h3>
                  {c.description && (
                    <DescriptionPill
                      description={c.description}
                      label={t("seeDescription")}
                    />
                  )}
                  <p className="text-xs text-on-surface-variant mt-0.5">
                    {t("startsOn")}{" "}
                    {c.startDate.toLocaleDateString(lang === "fr" ? "fr-FR" : "en-US", {
                      day: "numeric",
                      month: "short",
                      year: "numeric",
                    })}
                  </p>
                  <p className="text-xs text-primary mt-0.5">
                    {t("validatedMembersCount", { count: String(c.membersCount) })}
                  </p>
                  <p className="text-xs text-on-surface-variant mt-1 flex items-center gap-1 flex-wrap">
                    <span className="font-numeric-data text-on-surface font-semibold">{formatXAF(c.amount)}</span>
                    <span>{t("plusFeeSuffix", { fee: formatXAF(c.fee) })}</span>
                  </p>
                  {(() => {
                    const pot = Math.round(c.totalSlots * (c.amount + 0.25 * (c.fee ?? 0)));
                    return (
                      <PotAmountBadge potAmount={pot} label={t("totalPotToEat")} />
                    );
                  })()}
                  <p className="text-xs text-red-600 font-semibold mt-1.5 flex items-center gap-1">
                    <span className="material-symbols-outlined text-[15px]">block</span>
                    {t("newMemberNotAllowed")}
                  </p>
                  {(() => {
                    const fallback = getTontineConfig(c.type);
                    const fAmount = c.fineAmountPerPeriod ?? fallback?.fineAmountPerPeriod ?? 500;
                    const fInterval = c.fineIntervalHours ?? fallback?.fineIntervalHours ?? 24;
                    const lTime = c.limitTime || "18:30";
                    return (
                      <FineRulePill
                        fineAmount={fAmount}
                        fineIntervalHours={fInterval}
                        limitTime={lTime}
                        lang={lang}
                      />
                    );
                  })()}
                </div>
                <div className="flex flex-col items-end gap-1 flex-shrink-0">
                  <span className={`text-[11px] font-bold tracking-wide uppercase px-2 py-0.5 rounded shadow-sm ${c.isActive ? "bg-emerald-600 text-white" : "bg-red-600 text-white"}`}>
                    {c.isActive ? t("tagActiveStatus") : (c.isFull ? t("tagFullStatus") : t("tagActiveStatus"))}
                  </span>
                </div>
              </SessionCardLink>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
