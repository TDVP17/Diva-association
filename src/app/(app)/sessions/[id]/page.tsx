import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import {
  getContributionTotal,
  getCutoffInstant,
  getNextDueDate,
  getCycleDateForRound,
  getSessionActiveRoundAndDueDate,
  getSlotNextUnpaidDueDate,
  getTontineConfig,
  isPayoutInfoUnlockTime,
  isSessionCycleFinished,
} from "@/lib/tontine-engine";
import { processFapshiTransaction } from "@/lib/process-fapshi-transaction";
import { reconcilePendingPayments } from "@/lib/reconcile-pending-payments";
import { getLang, getTranslator } from "@/lib/i18n/get-lang";
import { formatXAF } from "@/lib/format-currency";
import { FinesInfoAccordion } from "./fines-info-accordion";
import { FeesInfoAccordion } from "./fees-info-accordion";
import { PayButton } from "./pay-button";
import { JoinButton } from "./join-button";
import { VerificationPollingRefresh } from "./verification-status";
import { SelectSlotsForm } from "./select-slots-form";
import { MemberNamesManager } from "./member-names-manager";
import { YourSlotsAccordion } from "./your-slots-accordion";
import { PayoutOrderAccordion } from "./payout-order-accordion";
import { MemberStatusAccordion } from "./member-status-accordion";
import { PayoutTurnPanel } from "./payout-turn-panel";
import { PaymentSuccessBanner } from "./payment-success-banner";
import { CotisationHeroCard } from "./cotisation-hero-card";
import { TonTourBanner } from "./ton-tour-banner";
import { CotisationMembersList } from "./cotisation-members-list";
import { CycleFinishedActions } from "./cycle-finished-actions";
import { RejoinButton } from "./rejoin-button";
import { SessionBackButton } from "@/components/session-back-button";
import { getDesignatedSlot, assertPriorCyclePaidOut } from "@/lib/round-robin-lock";
import { maybeAutoCreditPayoutForCycle } from "@/lib/execute-wallet-payout";
import { getBeneficiaryFeeShareRatio } from "@/lib/private-tontine-finance";
import { sessionStatusKey } from "@/lib/session-status-label";
import { assertJoinable, sumRegisteredSlots } from "@/lib/session-joinability";
import { checkUserFinesForJoining } from "@/lib/unsettled-fines-gate";
import { enforceCycleCompletionForSession, isAutoRemovedForUnpaidFines } from "@/lib/cycle-fines-lifecycle";
import { isAdminRole } from "@/lib/constants";
import { logSecurityEvent } from "@/lib/security";
import { KycPendingConfirmationCard } from "./kyc-pending-card";

const TONTINE_LABELS: Record<string, string> = {
  HEBDO_SUNDAY: "Weekly Tontine (Sunday)",
  MONTHLY_28: "Monthly Tontine (28th)",
  MONTHLY_25: "Monthly Tontine (25th)",
  BIWEEKLY_SUNDAY: "Every 2 Weeks (Sunday)",
  QUARTERLY_25: "Every 3 Months (25th)",
};

/**
 * Loads a PAID contribution for the post-payment success banner, scoped to
 * whoever is allowed to see it — the beneficiary's own membership owner or
 * (for relative/admin payments) the payer themselves. Never trusts a
 * ?payment= id alone; always re-derives from the trusted DB row rather than
 * anything the redirect URL implies, so it can't be spoofed to view someone
 * else's transaction.
 */
async function loadPaidContribution(contributionId: string, requestingUserId: string) {
  const contribution = await prisma.contribution.findUnique({
    where: { id: contributionId },
    include: {
      membershipSlot: { include: { membership: { include: { user: true, tontineSession: true } } } },
      paidByUser: true,
    },
  });
  if (!contribution || contribution.status !== "PAID") return null;

  const beneficiaryOwnerId = contribution.membershipSlot.membership.userId;
  const payerId = contribution.paidByUserId ?? beneficiaryOwnerId;
  if (requestingUserId !== beneficiaryOwnerId && requestingUserId !== payerId) return null;

  return contribution;
}

export default async function SessionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ payment?: string; transId?: string }>;
}) {
  const { id } = await params;
  const { payment: paymentId, transId } = await searchParams;
  if (transId) {
    const baseUrl = (process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL || "https://divaasso.com").replace(/^https?:\/\/www\.divaasso\.com/i, "https://divaasso.com");
    await processFapshiTransaction(transId, baseUrl).catch(() => {});
  }
  await reconcilePendingPayments({ tontineSessionId: id }).catch(() => {});
  const session = await auth();
  if (!session?.user) redirect("/login");
  const userId = session.user.id;
  const lang = await getLang();
  const t = getTranslator(lang);

  const tontineSession = await prisma.tontineSession.findUnique({
    where: { id },
    include: {
      payouts: {
        select: { id: true, status: true, dueDate: true, releasedAt: true, membershipSlotId: true },
      },
      memberships: {
        orderBy: { joinedAt: "asc" },
        include: {
          user: { select: { id: true, name: true, avatar: true, image: true, phone: true } },
          slots: { orderBy: [{ officialPosition: "asc" }, { ballDrawn: "asc" }, { createdAt: "asc" }] },
        },
      },
    },
  });
  if (!tontineSession) notFound();

  const fallbackConfig = getTontineConfig(tontineSession.type);
  const fineAmount = tontineSession.fineAmountPerPeriod
    ? Number(tontineSession.fineAmountPerPeriod)
    : (fallbackConfig?.fineAmountPerPeriod ?? 500);
  const fineIntervalHours = tontineSession.fineIntervalHours ?? fallbackConfig?.fineIntervalHours ?? 24;
  const limitTime = tontineSession.limitTime || "18:30";

  const myMembershipInitial = tontineSession.memberships.find((m) => m.userId === userId);
  const approvedQuickSlots = tontineSession.memberships
    .filter((m) => m.status === "APPROVED")
    .flatMap((m) => m.slots);
  if (
    tontineSession.status !== "DRAFT" &&
    tontineSession.memberships.some((m) => m.status === "APPROVED") &&
    isSessionCycleFinished({
      status: tontineSession.status,
      type: tontineSession.type,
      startDate: tontineSession.startDate,
      officialPositions: approvedQuickSlots.map((s) => s.officialPosition),
      approvedSlotIds: approvedQuickSlots.map((s) => s.id),
      payouts: tontineSession.payouts,
    })
  ) {
    const endRes = await enforceCycleCompletionForSession(id).catch(() => null);
    if (endRes && endRes.removedCount > 0 && myMembershipInitial) {
      const refreshed = await prisma.membership.findUnique({
        where: { id: myMembershipInitial.id },
        select: { status: true, rejectionReason: true },
      });
      if (refreshed) {
        myMembershipInitial.status = refreshed.status;
        myMembershipInitial.rejectionReason = refreshed.rejectionReason;
      }
    }
  }

  const myMembership = myMembershipInitial;
  const sessionLabel = tontineSession.title || TONTINE_LABELS[tontineSession.type];
  const userIsAdmin = isAdminRole(session.user.role);

  if (!myMembership || myMembership.status === "REJECTED") {
    const autoRemovedForFines =
      myMembership?.status === "REJECTED" && isAutoRemovedForUnpaidFines(myMembership.rejectionReason);

    if (!userIsAdmin) {
      const joinCheck = assertJoinable(
        {
          ...tontineSession,
          maxSlots: tontineSession.maxSlots ? Number(tontineSession.maxSlots) : null,
        },
        sumRegisteredSlots(tontineSession.memberships),
      );

      if (autoRemovedForFines && (tontineSession.status !== "DRAFT" || !joinCheck.ok)) {
        const finesCheck = await checkUserFinesForJoining(userId, id, lang);
        return (
          <main className="px-container-padding py-stack-gap-lg max-w-3xl lg:max-w-5xl mx-auto w-full">
            <section className="bg-surface rounded-xl p-6 shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant text-center flex flex-col items-center gap-3">
              <span className={`material-symbols-outlined text-4xl ${finesCheck.canJoin ? "text-emerald-700" : "text-amber-700"}`}>
                {finesCheck.canJoin ? "check_circle" : "warning"}
              </span>
              <h1 className="font-headline-lg-mobile text-headline-lg-mobile text-on-surface">
                {sessionLabel}
              </h1>
              {!finesCheck.canJoin ? (
                <>
                  <p className="font-title-sm text-title-sm font-bold text-amber-900">
                    {lang === "fr"
                      ? "Retrait automatique en fin de cycle (amendes impayées)"
                      : "Automatic removal at cycle end (unpaid fines)"}
                  </p>
                  <p className="font-body-sm text-body-sm text-amber-800 max-w-md">
                    {lang === "fr"
                      ? `Vous avez été automatiquement retiré(e) de cette cotisation à la fin du cycle car il vous reste ${formatXAF(finesCheck.totalUnpaidAmount)} d'amendes impayées. Vous devez les régler avant de pouvoir réintégrer cette cotisation ou en rejoindre une autre.`
                      : `You were automatically removed at the end of the cycle because you have ${formatXAF(finesCheck.totalUnpaidAmount)} in unpaid fines. Settle your fines before you can rejoin this cotisation or join another one.`}
                  </p>
                  <Link
                    href="/fines"
                    className="mt-2 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-label-md text-label-md transition-colors shadow-sm"
                  >
                    <span className="material-symbols-outlined text-[18px]">payments</span>
                    {lang === "fr" ? "Régulariser mes amendes" : "Settle My Fines"}
                  </Link>
                </>
              ) : (
                <>
                  <p className="font-title-sm text-title-sm font-bold text-emerald-900">
                    {lang === "fr"
                      ? "Amendes réglées ✅ · Compte débloqué"
                      : "Fines settled ✅ · Account unblocked"}
                  </p>
                  <p className="font-body-sm text-body-sm text-on-surface-variant max-w-md">
                    {lang === "fr"
                      ? "Toutes vos amendes sont payées ! Cette cotisation attend le lancement du prochain cycle (ou n'accepte pas encore d'inscriptions). Vous pouvez réintégrer dès qu'elle repasse en préparation ou rejoindre une autre cotisation."
                      : "All your fines are paid! This cotisation is awaiting the next cycle launch. You can rejoin as soon as it reopens or join another cotisation now."}
                  </p>
                  <Link
                    href="/sessions"
                    className="mt-2 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary text-on-primary font-label-md text-label-md transition-colors shadow-sm"
                  >
                    <span className="material-symbols-outlined text-[18px]">groups</span>
                    {lang === "fr" ? "Voir les cotisations" : "Browse Cotisations"}
                  </Link>
                </>
              )}
            </section>
          </main>
        );
      }

      // Si la session n'est pas un DRAFT ouvert aux adhésions (ex: session en cours, active, ou complète d'un autre membre),
      // afficher le message d'accès restreint directement sur la page de cette cotisation avec un lien vers les cotisations disponibles.
      if (tontineSession.status !== "DRAFT" || !joinCheck.ok) {
        await logSecurityEvent({
          type: "unauthorized_session_access",
          emailEssaye: session.user.email ?? null,
          details: {
            userId,
            targetSessionId: id,
            targetSessionStatus: tontineSession.status,
            targetSessionTitle: tontineSession.title,
          },
        });
        return (
          <main className="px-container-padding py-stack-gap-lg max-w-xl mx-auto w-full">
            <SessionBackButton lang={lang} />
            <div className="bg-red-50 border-2 border-red-500/40 rounded-2xl p-5 sm:p-6 flex flex-col items-center text-center gap-3 text-red-900 shadow-sm mt-2">
              <div className="w-12 h-12 rounded-full bg-red-100 text-red-600 flex items-center justify-center">
                <span className="material-symbols-outlined text-[26px]">gpp_bad</span>
              </div>
              <div className="space-y-1">
                <h1 className="text-base sm:text-lg font-extrabold text-red-900">
                  {lang === "fr" ? "Accès restreint" : "Restricted Access"}
                </h1>
                <p className="text-xs sm:text-sm font-bold text-slate-800">{sessionLabel}</p>
              </div>
              <p className="text-xs sm:text-sm text-red-800 max-w-md leading-relaxed">
                {lang === "fr"
                  ? "Vous ne faites pas partie de cette cotisation. L'accès est strictement réservé aux membres inscrits."
                  : "You are not a member of this cotisation. Access is strictly reserved for enrolled members."}
              </p>
              <Link
                href="/sessions"
                className="mt-2 inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 active:scale-[0.98] text-white font-bold text-xs sm:text-sm shadow-sm transition-all"
              >
                <span className="material-symbols-outlined text-[18px]">explore</span>
                <span>
                  {lang === "fr" ? "Consulter les cotisations disponibles" : "Browse Available Cotisations"}
                </span>
              </Link>
            </div>
          </main>
        );
      }
    }

    const finesCheck = await checkUserFinesForJoining(userId, id);
    const latestVerification = await prisma.kycVerification.findFirst({
      where: { userId, tontineSessionId: id },
      orderBy: { createdAt: "desc" },
    });

    if (latestVerification?.status === "PENDING") {
      return (
        <main className="px-container-padding py-stack-gap-lg max-w-lg mx-auto w-full">
          <VerificationPollingRefresh verificationId={latestVerification.id} />
          <section className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm border border-outline-variant/50">
            <KycPendingConfirmationCard
              lang={lang}
              body={t("verificationInProgressBody", { session: sessionLabel })}
            />
          </section>
        </main>
      );
    }

    if (latestVerification?.status === "FAILED") {
      return (
        <main className="px-container-padding py-stack-gap-lg max-w-3xl lg:max-w-5xl mx-auto w-full">
          <section className="bg-surface rounded-xl p-6 shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant text-center flex flex-col items-center gap-3">
            <span className="material-symbols-outlined text-error text-4xl">gpp_bad</span>
            <h1 className="font-title-md text-title-md text-error">{t("verificationFailed")}</h1>
            <p className="font-body-md text-body-md text-on-surface-variant">
              {t("verificationFailedBody", { session: sessionLabel })}
            </p>
            <div className="w-full max-w-xs">
              <JoinButton tontineSessionId={id} label={t("tryAgain")} lang={lang} />
            </div>
          </section>
        </main>
      );
    }

    return (
      <main className="px-container-padding py-stack-gap-lg max-w-3xl lg:max-w-5xl mx-auto w-full">
        <section className="bg-surface rounded-xl p-6 shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant text-center flex flex-col items-center gap-3">
          <span className="material-symbols-outlined text-primary text-4xl">groups</span>
          <h1 className="font-headline-lg-mobile text-headline-lg-mobile text-on-surface">
            {sessionLabel}
          </h1>
          {tontineSession.description && (
            <details className="max-w-lg mx-auto w-full">
              <summary className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200/80 font-medium text-xs hover:bg-emerald-100 transition-colors shadow-2xs list-none [&::-webkit-details-marker]:hidden mx-auto">
                <span className="text-[13px]">✨</span>
                <span>{t("seeDescription")}</span>
              </summary>
              <p className="font-body-md text-body-md text-on-surface-variant mt-2 bg-surface-container-low/80 p-3.5 rounded-lg border border-surface-variant text-left whitespace-pre-line">
                {tontineSession.description}
              </p>
            </details>
          )}
          {myMembership?.status === "REJECTED" && (
            <div className="w-full max-w-md bg-amber-50 border border-amber-200/80 rounded-xl p-3.5 text-center flex flex-col items-center gap-1.5 my-2 shadow-2xs">
              <div className="flex items-center gap-1.5 text-amber-900 font-bold text-xs sm:text-sm">
                <span className="material-symbols-outlined text-[18px] text-amber-700">info</span>
                <span>
                  {autoRemovedForFines
                    ? (lang === "fr" ? "Retrait automatique (amendes impayées)" : "Removed at cycle end (unpaid fines)")
                    : t("previousRequestRejected")}
                </span>
              </div>
              {myMembership.rejectionReason && (
                <p className="text-xs text-amber-800 bg-amber-100/70 px-2.5 py-1 rounded-md">
                  {lang === "fr" ? `Motif : ${myMembership.rejectionReason}` : `Reason: ${myMembership.rejectionReason}`}
                </p>
              )}
              <p className="text-xs text-slate-600">
                {autoRemovedForFines
                  ? finesCheck.canJoin
                    ? (lang === "fr"
                        ? "Vos amendes sont désormais réglées ! Vous pouvez réintégrer cette cotisation."
                        : "Your fines are now paid! You can rejoin this cotisation.")
                    : (lang === "fr"
                        ? "Régularisez vos amendes pour pouvoir réintégrer cette cotisation."
                        : "Settle your fines before rejoining this cotisation.")
                  : t("previousRequestRejectedDesc")}
              </p>
            </div>
          )}
          {!finesCheck.canJoin ? (
            <div className="w-full max-w-md bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 text-center flex flex-col items-center gap-2 mt-2">
              <span className="material-symbols-outlined text-amber-700 text-3xl">warning</span>
              <p className="font-title-sm text-title-sm font-bold text-amber-900">
                {lang === "fr" ? "Amendes impayées à régulariser" : "Outstanding Fines to Settle"}
              </p>
              <p className="font-body-sm text-body-sm text-amber-800">
                {lang === "fr"
                  ? `Vous avez des amendes impayées (${formatXAF(finesCheck.totalUnpaidAmount)}). Selon les règles de l'association, toutes vos amendes doivent être impérativement soldées avant de pouvoir intégrer une nouvelle cotisation.`
                  : `You have unpaid fines (${formatXAF(finesCheck.totalUnpaidAmount)}). All fines must be settled before you can join a new cotisation.`}
              </p>
              <Link
                href="/fines"
                className="mt-2 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-label-md text-label-md transition-colors shadow-sm"
              >
                <span className="material-symbols-outlined text-[18px]">payments</span>
                {lang === "fr" ? "Régulariser mes amendes" : "Settle My Fines"}
              </Link>
            </div>
          ) : autoRemovedForFines && (tontineSession.isPrivate || latestVerification?.status === "VERIFIED") ? (
            <>
              <p className="font-body-md text-body-md text-emerald-800 font-semibold">
                {lang === "fr"
                  ? "Vos amendes sont réglées ✅ — Cliquez ci-dessous pour réintégrer cette cotisation."
                  : "Your fines are paid ✅ — Click below to rejoin this cotisation."}
              </p>
              <div className="w-full max-w-xs">
                <RejoinButton tontineSessionId={id} lang={lang} />
              </div>
            </>
          ) : (
            <>
              <p className="font-body-md text-body-md text-on-surface-variant">
                {t("notYetMemberBody")}
              </p>
              <div className="w-full max-w-xs">
                <JoinButton tontineSessionId={id} label={t("requestToJoin")} lang={lang} />
              </div>
            </>
          )}
        </section>
        <div className="mt-stack-gap-lg">
          <FeesInfoAccordion
            lang={lang}
            contributionAmount={Number(tontineSession.amount)}
            serviceFee={Number(tontineSession.fee)}
            isPrivate={Boolean(tontineSession.isPrivate)}
          />
          <FinesInfoAccordion
            lang={lang}
            fineAmount={fineAmount}
            fineIntervalHours={fineIntervalHours}
            limitTime={limitTime}
          />
        </div>
      </main>
    );
  }

  if (myMembership.status === "PENDING") {
    return (
      <main className="px-container-padding py-stack-gap-lg max-w-3xl lg:max-w-5xl mx-auto w-full">
        <section className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm border border-outline-variant/50 max-w-lg mx-auto">
          <KycPendingConfirmationCard
            lang={lang}
            title={t("approvalPending")}
            subtitle={sessionLabel}
            body={t("approvalPendingBody", { session: sessionLabel })}
          >
            {tontineSession.description && (
              <details className="max-w-lg mx-auto w-full mb-3">
                <summary className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200/80 font-medium text-xs hover:bg-emerald-100 transition-colors shadow-2xs list-none [&::-webkit-details-marker]:hidden mx-auto">
                  <span className="text-[13px]">✨</span>
                  <span>{t("seeDescription")}</span>
                </summary>
                <p className="font-body-md text-body-md text-on-surface-variant mt-2 bg-surface-container-low/80 p-3 rounded-lg border border-surface-variant text-left whitespace-pre-line">
                  {tontineSession.description}
                </p>
              </details>
            )}
          </KycPendingConfirmationCard>
        </section>
        <div className="mt-stack-gap-lg">
          <FeesInfoAccordion
            lang={lang}
            contributionAmount={Number(tontineSession.amount)}
            serviceFee={Number(tontineSession.fee)}
            isPrivate={Boolean(tontineSession.isPrivate)}
          />
          <FinesInfoAccordion
            lang={lang}
            fineAmount={fineAmount}
            fineIntervalHours={fineIntervalHours}
            limitTime={limitTime}
          />
        </div>
      </main>
    );
  }

  if (myMembership.status === "BANNED") {
    return (
      <main className="px-container-padding py-stack-gap-lg max-w-3xl lg:max-w-5xl mx-auto w-full">
        <section className="bg-surface rounded-xl p-6 shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant text-center flex flex-col items-center gap-3">
          <div className="w-14 h-14 rounded-full bg-red-100 text-red-600 flex items-center justify-center">
            <span className="material-symbols-outlined text-3xl">block</span>
          </div>
          <h1 className="font-title-md text-title-md text-error">
            {lang === "fr" ? "Accès banni" : "Access Banned"}
          </h1>
          <p className="font-body-md text-body-md text-on-surface-variant max-w-md">
            {lang === "fr"
              ? `Vous avez été banni de la cotisation « ${sessionLabel} » par l'administrateur. Vous ne pouvez plus faire de demande d'intégration.`
              : `You have been banned from "${sessionLabel}" by the administrator. You cannot request to join.`}
          </p>
          {myMembership.rejectionReason && (
            <p className="font-label-sm text-xs text-error bg-error-container/20 px-3 py-1.5 rounded-lg">
              {lang === "fr" ? `Motif : ${myMembership.rejectionReason}` : `Reason: ${myMembership.rejectionReason}`}
            </p>
          )}
          <Link
            href="/sessions"
            className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-surface-container-high text-on-surface font-label-md text-label-md hover:bg-surface-variant transition-colors"
          >
            <span className="material-symbols-outlined text-[18px]">arrow_back</span>
            {t("viewOpenCotisations")}
          </Link>
        </section>
      </main>
    );
  }

  // APPROVED but hasn't picked slots yet — mandatory one-time step.
  if (myMembership.slotCount === null) {
    return (
      <main className="px-container-padding py-stack-gap-lg max-w-3xl lg:max-w-5xl mx-auto w-full">
        <section className="bg-surface rounded-xl p-6 shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant text-center flex flex-col items-center gap-3 mb-stack-gap-lg">
          <span className="material-symbols-outlined text-primary text-4xl">confirmation_number</span>
          <h1 className="font-title-md text-title-md text-primary">{t("selectYourSlots")}</h1>
          <h2 className="font-title-sm text-title-sm text-on-surface font-semibold">{sessionLabel}</h2>
          {tontineSession.description && (
            <details className="max-w-lg mx-auto w-full">
              <summary className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200/80 font-medium text-xs hover:bg-emerald-100 transition-colors shadow-2xs list-none [&::-webkit-details-marker]:hidden mx-auto">
                <span className="text-[13px]">✨</span>
                <span>{t("seeDescription")}</span>
              </summary>
              <p className="font-body-md text-body-md text-on-surface-variant mt-2 bg-surface-container-low/80 p-3 rounded-lg border border-surface-variant text-left whitespace-pre-line">
                {tontineSession.description}
              </p>
            </details>
          )}
          <p className="font-body-md text-body-md text-on-surface-variant">
            {t("selectYourSlotsBody", { session: sessionLabel })}
          </p>
        </section>
        {(() => {
          const registeredOtherSlots = tontineSession.memberships
            .filter((m) => m.status === "APPROVED" && m.id !== myMembership.id)
            .reduce((sum, m) => sum + (m.slotCount ? Number(m.slotCount) : 0), 0);
          const maxSlotsNum = tontineSession.maxSlots ? Math.max(Number(tontineSession.maxSlots), 15) : null;
          const availableSlots = maxSlotsNum !== null ? Math.max(1, maxSlotsNum - registeredOtherSlots) : null;
          return <SelectSlotsForm tontineSessionId={id} lang={lang} maxAvailableSlots={availableSlots} />;
        })()}
        <div className="mt-stack-gap-lg">
          <FeesInfoAccordion
            lang={lang}
            contributionAmount={Number(tontineSession.amount)}
            serviceFee={Number(tontineSession.fee)}
            isPrivate={Boolean(tontineSession.isPrivate)}
          />
          <FinesInfoAccordion
            lang={lang}
            fineAmount={fineAmount}
            fineIntervalHours={fineIntervalHours}
            limitTime={limitTime}
          />
        </div>
      </main>
    );
  }

  const approvedMemberships = tontineSession.memberships.filter((m) => m.status === "APPROVED");
  const totalRegisteredSlots = approvedMemberships.reduce(
    (sum, m) => sum + (m.slotCount ? Number(m.slotCount) : 0),
    0,
  );

  const now = new Date();
  const allSlotIds = approvedMemberships.flatMap((m) => m.slots.map((s) => s.id));
  const totalSlotsCount = totalRegisteredSlots > 0 ? totalRegisteredSlots : allSlotIds.length || 1;

  const releasedPayoutDates = (tontineSession.payouts ?? [])
    .filter((p) => p.releasedAt || p.status === "CONFIRMED" || p.status === "RELEASED")
    .map((p) => p.dueDate);

  const { round: activeRound, dueDate: sessionDueDate } = getSessionActiveRoundAndDueDate({
    type: tontineSession.type,
    startDate: tontineSession.startDate,
    maxPosition: totalSlotsCount,
    releasedPayoutDates,
  });
  const dueDate = sessionDueDate;

  const { total: perSlotTotal } = getContributionTotal({
    amount: Number(tontineSession.amount),
    fee: Number(tontineSession.fee),
  });
  const paymentDescription = `${t("paymentDescriptionPrefix")}: ${sessionLabel} — ${dueDate.toLocaleDateString("en-GB", {
    timeZone: "Africa/Douala",
    day: "numeric",
    month: "short",
    year: "numeric",
  })}`;

  const [contributions, fines] = allSlotIds.length
    ? await Promise.all([
        prisma.contribution.findMany({
          where: { membershipSlotId: { in: allSlotIds } },
          include: { paidByUser: { select: { name: true } } },
        }),
        prisma.fine.findMany({ where: { membershipSlotId: { in: allSlotIds }, status: "UNPAID" } }),
      ])
    : [[], []];

  const allSlotsFlat = approvedMemberships
    .flatMap((m) =>
      m.slots.map((s) => ({ ...s, member: m.user, isMine: m.userId === userId })),
    )
    .sort((a, b) => {
      if (a.officialPosition !== null && b.officialPosition !== null) {
        return a.officialPosition - b.officialPosition;
      }
      if (a.officialPosition !== null) return -1;
      if (b.officialPosition !== null) return 1;
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });

  const paidCount = allSlotsFlat.filter((s) =>
    contributions.some(
      (c) =>
        c.membershipSlotId === s.id &&
        c.dueDate.toISOString().slice(0, 10) === sessionDueDate.toISOString().slice(0, 10) &&
        c.status === "PAID",
    ),
  ).length;

  const perSlotAmount = Number(tontineSession.amount);
  const perSlotFee = Number(tontineSession.fee ?? 0);
  const slotCountForPot =
    totalRegisteredSlots > 0
      ? totalRegisteredSlots
      : tontineSession.maxSlots
        ? Number(tontineSession.maxSlots)
        : (allSlotsFlat.length || 1);
  // Le montant à bouffer (pot) = montant à cotiser + part bénéficiaire des frais (25 % en public, privateAdditionalFeePayoutPct % en privé)
  const beneficiaryFeeRatio = getBeneficiaryFeeShareRatio(tontineSession);
  const perSlotPotToEat = perSlotAmount + perSlotFee * beneficiaryFeeRatio;
  const totalPotAmount = Math.round(slotCountForPot * perSlotPotToEat);

  const mySlots = [...myMembership.slots].sort((a, b) =>
    a.beneficiaryName.localeCompare(b.beneficiaryName, "fr", { sensitivity: "base" }),
  );
  const myUndrawnSlots = tontineSession.isPrivate
    ? mySlots.filter((s) => s.officialPosition === null)
    : mySlots.filter((s) => s.ballDrawn === null);
  const hasUndrawnSlots = myUndrawnSlots.length > 0;

  // "Designated" (zero payout rows yet) gates the initial "submit your
  // details" prompt; once submitted, the slot drops out of that query
  // (it now has a row) but the claim itself still needs its own status
  // panel (awaiting release, then awaiting receipt confirmation) — so the
  // two are tracked separately rather than re-using one query for both.
  const designatedSlot = await getDesignatedSlot(id);
  const myDesignatedSlot = designatedSlot && mySlots.some((s) => s.id === designatedSlot.id) ? designatedSlot : null;
  const isBeneficiaryTurn =
    !hasUndrawnSlots &&
    !!myDesignatedSlot &&
    (tontineSession.isPrivate ? myDesignatedSlot.officialPosition !== null : myDesignatedSlot.ballDrawn !== null);

  const memberStatusSlots = allSlotsFlat.map((s) => {
    const slotContributions = contributions.filter((c) => c.membershipSlotId === s.id);
    const nextUnpaid = getSlotNextUnpaidDueDate({
      type: tontineSession.type,
      startDate: tontineSession.startDate,
      maxPosition: totalSlotsCount,
      paidDueDates: slotContributions.filter((c) => c.status === "PAID").map((c) => c.dueDate),
    });
    const targetDueDate = nextUnpaid.dueDate;
    const isPaidForCycle = nextUnpaid.isAllPaid;
    const activeRoundContribution = slotContributions.find(
      (c) => c.dueDate.toISOString().slice(0, 10) === sessionDueDate.toISOString().slice(0, 10) && c.status === "PAID",
    );
    const paid = !!activeRoundContribution || isPaidForCycle;
    const hasPendingProof =
      !paid &&
      slotContributions.some(
        (c) =>
          c.status !== "PAID" &&
          Boolean(c.proofImageUrl || (c.proofImageUrls && c.proofImageUrls.length > 0)),
      );
    const relevantContribution = activeRoundContribution || slotContributions.find((c) => c.status === "PAID");

    const targetDueDateLabel = targetDueDate
      ? targetDueDate.toLocaleDateString(lang === "fr" ? "fr-FR" : "en-GB", {
          timeZone: "Africa/Douala",
          day: "numeric",
          month: "short",
          year: "numeric",
        })
      : null;

    const f =
      (targetDueDate &&
        fines.find(
          (fine) =>
            fine.membershipSlotId === s.id &&
            fine.dueDate.toISOString().slice(0, 10) === targetDueDate.toISOString().slice(0, 10),
        )) ||
      fines.find((fine) => fine.membershipSlotId === s.id);
    const slotDateLabel = s.officialPosition
      ? getCycleDateForRound(tontineSession.type, tontineSession.startDate, s.officialPosition).toLocaleDateString(
          lang === "fr" ? "fr-FR" : "en-GB",
          { timeZone: "Africa/Douala", day: "numeric", month: "short", year: "numeric" },
        )
      : null;

    return {
      id: s.id,
      beneficiaryName: s.beneficiaryName,
      ballDrawn: s.ballDrawn,
      officialPosition: s.officialPosition,
      isMine: s.isMine,
      paid,
      hasPendingProof,
      paidAtLabel: relevantContribution?.paidAt
        ? relevantContribution.paidAt.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
        : null,
      paidByRelativeName: relevantContribution?.paidByUser?.name ?? null,
      fineAmount: f ? Number(f.amount) : null,
      estimatedDateLabel: slotDateLabel,
      targetDueDate: targetDueDate ? targetDueDate.toISOString() : null,
      targetDueDateLabel,
    };
  }).sort((a, b) => a.beneficiaryName.localeCompare(b.beneficiaryName, "fr", { sensitivity: "base" }));

  // Same read-only guard initiateSlotPayment() enforces server-side — shown
  // here so the Pay button is disabled up front instead of only failing
  // after the member taps it and opens the confirm dialog. designatedSlot
  // above is exactly who assertPriorCyclePaidOut would report as still
  // owed a payout, so it's reused instead of querying it again.
  const roundLock = await assertPriorCyclePaidOut(
    tontineSession.id,
    tontineSession.type,
    sessionDueDate,
    tontineSession.startDate,
    now,
  );
  const currentBeneficiaryName = roundLock.ok ? null : designatedSlot?.beneficiaryName;

  // Trigger 18:31 partial payouts (Stage 1) or Stage-2 latecomer final supplements
  // for any round up to activeRound whose cutoff has passed or reached 100%.
  if (
    tontineSession.status !== "DRAFT" &&
    tontineSession.status !== "CLOSED" &&
    (!tontineSession.isPrivate || tontineSession.privateApprovalStatus === "APPROVED") &&
    totalSlotsCount > 0 &&
    tontineSession.startDate
  ) {
    for (let r = 1; r <= activeRound; r++) {
      const rDueDate = getCycleDateForRound(tontineSession.type, tontineSession.startDate, r);
      const rDueKey = rDueDate.toISOString().slice(0, 10);
      const existingR = tontineSession.payouts.find(
        (p) => p.dueDate.toISOString().slice(0, 10) === rDueKey,
      );
      if (existingR?.status === "CONFIRMED") continue;
      const rCutoffPassed = now.getTime() >= getCutoffInstant(rDueDate).getTime();
      const rPaidCount = allSlotsFlat.filter((s) =>
        contributions.some(
          (c) =>
            c.membershipSlotId === s.id &&
            c.dueDate.toISOString().slice(0, 10) === rDueKey &&
            c.status === "PAID",
        ),
      ).length;
      if (rCutoffPassed || rPaidCount >= allSlotsFlat.length) {
        const autoRes = await maybeAutoCreditPayoutForCycle(id, rDueDate, now).catch(() => ({
          triggered: false,
        }));
        if (autoRes?.triggered) {
          tontineSession.payouts = await prisma.payout.findMany({
            where: { tontineSessionId: id },
            select: { id: true, status: true, dueDate: true, releasedAt: true, membershipSlotId: true },
          });
        }
      }
    }
  }

  const myPayoutClaims = await prisma.payout.findMany({
    where: {
      membershipSlotId: { in: mySlots.map((s) => s.id) },
      status: { in: ["RELEASED", "CONFIRMED"] },
    },
    orderBy: [{ dueDate: "desc" }],
  });

  const activeRoundKey = sessionDueDate.toISOString().slice(0, 10);
  const myActivePayoutClaim =
    myPayoutClaims.find(
      (p) => p.status === "RELEASED" && Math.max(0, totalPotAmount - Number(p.pot || 0)) > 0,
    ) ??
    myPayoutClaims.find((p) => p.dueDate.toISOString().slice(0, 10) === activeRoundKey) ??
    null;

  const myClaimRemainingExpected = myActivePayoutClaim
    ? myActivePayoutClaim.status === "CONFIRMED"
      ? 0
      : Math.max(0, totalPotAmount - Number(myActivePayoutClaim.pot || 0))
    : 0;
  const myClaimLateSlotsCount = myActivePayoutClaim
    ? Math.max(
        0,
        allSlotsFlat.length -
          allSlotsFlat.filter((s) =>
            contributions.some(
              (c) =>
                c.membershipSlotId === s.id &&
                c.dueDate.toISOString().slice(0, 10) ===
                  myActivePayoutClaim.dueDate.toISOString().slice(0, 10) &&
                c.status === "PAID",
            ),
          ).length,
      )
    : 0;

  // Only render for the paid contribution's own payer or beneficiary — a
  // guessed ?payment= id from someone else must never leak amounts/names.
  let paidContribution: Awaited<ReturnType<typeof loadPaidContribution>> = null;
  if (paymentId) {
    paidContribution = await loadPaidContribution(paymentId, userId);
  }

  // Check if every slot in the group has drawn its lucky ball (public) AND has an assigned position
  const hasAllBallsDrawn =
    allSlotsFlat.length > 0 &&
    (tontineSession.isPrivate || allSlotsFlat.every((s) => s.ballDrawn !== null));
  const hasAllPositions =
    allSlotsFlat.length > 0 && allSlotsFlat.every((s) => s.officialPosition !== null);
  const isDrawCompleted =
    hasAllBallsDrawn && hasAllPositions && tontineSession.status !== "DRAFT";

  if (tontineSession.status === "DRAWING" && isDrawCompleted) {
    prisma.tontineSession
      .update({ where: { id: tontineSession.id }, data: { status: "ACTIVE" } })
      .catch(() => {});
  }

  const maxPosition = isDrawCompleted
    ? Math.max(...allSlotsFlat.map((s) => s.officialPosition ?? 1))
    : null;

  const sessionEndDate = isDrawCompleted && maxPosition
    ? getCycleDateForRound(tontineSession.type, tontineSession.startDate, maxPosition)
    : null;

  const isSessionFinished = isSessionCycleFinished({
    status: tontineSession.status,
    type: tontineSession.type,
    startDate: tontineSession.startDate,
    officialPositions: allSlotsFlat.map((s) => s.officialPosition),
    maxPosition,
    isDrawCompleted,
    approvedSlotIds: allSlotsFlat.map((s) => s.id),
    payouts: tontineSession.payouts,
    now: new Date(),
  });

  const isPrivatePending = tontineSession.isPrivate && tontineSession.privateApprovalStatus !== "APPROVED";
  const isDraftOrPending = tontineSession.status === "DRAFT" || isPrivatePending;

  return (
    <main className="fixed inset-x-0 top-16 bottom-20 md:bottom-0 md:left-60 z-20 flex flex-col bg-background overflow-hidden">
      {/* Static Header Block (Back button, Hero Card, Description, TonTourBanner) */}
      <div className="flex-shrink-0 bg-background/95 backdrop-blur-md border-b border-outline-variant/40 px-container-padding pt-1.5 pb-1.5 max-h-[56dvh] md:max-h-[54dvh] overflow-y-auto overscroll-contain">
        <div className="max-w-3xl lg:max-w-5xl mx-auto w-full">
          <SessionBackButton lang={lang} />

          {/* Bannière Espace Gestionnaire (Cotisation privée) */}
          {tontineSession.isPrivate && tontineSession.creatorId === userId && (
            <div className="bg-gradient-to-r from-emerald-950 via-emerald-900 to-[#003528] text-white p-2.5 sm:p-3 rounded-xl shadow-md border border-[#efc25b]/40 mb-2 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-[#efc25b]/20 flex items-center justify-center text-[#efc25b] shrink-0 font-bold text-base border border-[#efc25b]/30">
                  👑
                </div>
                <div>
                  <p className="text-[10px] uppercase tracking-wider font-bold text-[#efc25b]">
                    {lang === "fr" ? "Cotisation privée · Espace Gestionnaire" : "Private Tontine · Manager Space"}
                  </p>
                  <p className="text-xs font-bold text-white">
                    {lang === "fr" ? "Vous êtes le gestionnaire de cette cotisation" : "You are the manager of this tontine"}
                  </p>
                </div>
              </div>
              <Link
                href={`/private-tontines?manage=${tontineSession.id}`}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#efc25b] hover:bg-[#d4a838] text-[#003528] rounded-lg font-bold text-[11px] shadow-sm transition-all shrink-0 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">tune</span>
                <span>{lang === "fr" ? "Gérer la cotisation" : "Manage tontine"}</span>
              </Link>
            </div>
          )}

          {/* 1. Carte Principale de la Cotisation (Cercle Rouge 1) */}
          <CotisationHeroCard
            title={sessionLabel}
            amount={Number(tontineSession.amount)}
            fee={Number(tontineSession.fee ?? 0)}
            frequencyType={tontineSession.type}
            status={tontineSession.status}
            paidCount={paidCount}
            totalSlots={slotCountForPot}
            totalPotAmount={totalPotAmount}
            startDate={tontineSession.startDate}
            endDate={sessionEndDate}
            isDrawCompleted={isDrawCompleted}
            lang={lang}
          />

          {/* 2. Barre compacte : Voir la description (gauche) + Tours à bouffe (droite) */}
          {isDraftOrPending && (
            <>
              <TonTourBanner
                mySlots={[]}
                sessionType={tontineSession.type}
                startDate={tontineSession.startDate}
                tontineSessionId={id}
                showTurns={false}
                description={tontineSession.description}
                lang={lang}
              />
              <div className="bg-amber-50 border border-amber-200/80 rounded-2xl p-3 my-2 text-center flex items-center justify-center gap-2 text-amber-900 text-xs sm:text-sm font-semibold shadow-2xs">
                <span className="material-symbols-outlined text-[20px] text-amber-700">hourglass_top</span>
                <span>
                  {isPrivatePending
                    ? (lang === "fr" ? "Cette cotisation privée est en attente de validation administrative." : "This private tontine is pending administrative validation.")
                    : (lang === "fr" ? "Cette cotisation est en phase de préparation. Le tirage au sort n'a pas encore débuté." : "This session is being prepared. Lucky draw has not started yet.")}
                </span>
              </div>
            </>
          )}

          {isSessionFinished && !isDraftOrPending && (
            <TonTourBanner
              mySlots={[]}
              sessionType={tontineSession.type}
              startDate={tontineSession.startDate}
              tontineSessionId={id}
              showTurns={false}
              description={tontineSession.description}
              lang={lang}
            />
          )}

          {!isSessionFinished && !isDraftOrPending && (() => {
            const hasUndrawnSlots = myUndrawnSlots.length > 0;
            const totalSlotsCount = allSlotsFlat.length > 0 ? allSlotsFlat.length : (totalRegisteredSlots || 1);
            const isAllPaid = paidCount >= totalSlotsCount;
            const isBeneficiaryTurn =
              !hasUndrawnSlots &&
              !!myDesignatedSlot &&
              (tontineSession.isPrivate ? myDesignatedSlot.officialPosition !== null : myDesignatedSlot.ballDrawn !== null);
            const canFillPayoutDetails = isBeneficiaryTurn && isAllPaid;

            return (
              <>
                <TonTourBanner
                  mySlots={mySlots.map((s) => ({
                    id: s.id,
                    beneficiaryName: s.beneficiaryName,
                    officialPosition: s.officialPosition,
                    ballDrawn: s.ballDrawn,
                    isPaidOut: tontineSession.payouts.some(
                      (p) =>
                        p.membershipSlotId === s.id &&
                        (p.status === "CONFIRMED" || p.status === "RELEASED"),
                    ),
                  }))}
                  sessionType={tontineSession.type}
                  startDate={tontineSession.startDate}
                  tontineSessionId={id}
                  isBeneficiaryTurn={isBeneficiaryTurn}
                  designatedSlotId={myDesignatedSlot?.id}
                  isPrivate={Boolean(tontineSession.isPrivate)}
                  showTurns={true}
                  description={tontineSession.description}
                  lang={lang}
                />

                {!tontineSession.isPrivate &&
                  (tontineSession.status === "DRAWING" || tontineSession.status === "ACTIVE") &&
                  myUndrawnSlots.length > 0 && (
                    <Link
                      href={`/sessions/${id}/draw`}
                      className="my-2 flex items-center justify-between bg-emerald-700 hover:bg-emerald-800 text-white rounded-2xl p-3.5 shadow-md transition-colors"
                    >
                      <span className="font-bold text-sm">{t("drawYourBall")}</span>
                      <span className="material-symbols-outlined">casino</span>
                    </Link>
                  )}

                {/* PayoutTurnPanel renders once Stage-1 (18:31 partial) or full pot is credited */}
                {myActivePayoutClaim &&
                  (myActivePayoutClaim.status === "CONFIRMED" ||
                    myActivePayoutClaim.status === "RELEASED") && (
                  <PayoutTurnPanel
                    membershipSlotId={myActivePayoutClaim.membershipSlotId}
                    beneficiaryName={
                      mySlots.find((s) => s.id === myActivePayoutClaim.membershipSlotId)
                        ?.beneficiaryName
                    }
                    payoutId={myActivePayoutClaim.id}
                    status={myActivePayoutClaim.status}
                    creditedAmount={Number(myActivePayoutClaim.netPayout ?? 0)}
                    expectedTotalPot={totalPotAmount}
                    remainingExpected={myClaimRemainingExpected}
                    lateSlotsCount={myClaimLateSlotsCount}
                    isPrivate={Boolean(tontineSession.isPrivate)}
                    lang={lang}
                  />
                )}
              </>
            );
          })()}
        </div>
      </div>

      {/* Scrollable Members & Details Section */}
      <div className="flex-1 overflow-y-auto overscroll-contain min-h-0 px-container-padding pt-3 pb-8">
        <div className="max-w-3xl lg:max-w-5xl mx-auto w-full">
          {/* Bannière Cotisation terminée */}
          {isSessionFinished && (
            <div className="bg-gradient-to-r from-emerald-950 via-emerald-900 to-teal-950 text-white rounded-2xl p-5 shadow-lg border border-emerald-500/30 mb-4 flex items-start gap-4">
              <span className="material-symbols-outlined text-amber-300 text-3xl flex-shrink-0 mt-0.5">
                celebration
              </span>
              <div className="flex-1 min-w-0">
                <h2 className="font-bold text-base text-white">
                  {lang === "fr" ? "Cette session de cotisation est terminée !" : "This cotisation session is finished!"}
                </h2>
                <p className="text-xs sm:text-sm text-emerald-100/90 mt-1 leading-relaxed">
                  {lang === "fr"
                    ? "Toutes les dates de ce cycle sont passées. Les cotisations sont désormais closes pour ce cycle. Un nouveau cycle va recommencer d'ici peu ! Vous êtes libre de rester, de quitter la cotisation, d'ajouter ou de retirer des noms ci-dessous."
                    : "All dates for this cycle have completed. Contributions are now closed. A new cycle will restart shortly! You are free to stay, leave this cotisation, or add/remove names below."}
                </p>
                {myMembership.status === "APPROVED" && (
                  <CycleFinishedActions
                    tontineSessionId={id}
                    isPrivateOwner={Boolean(tontineSession.isPrivate && tontineSession.creatorId === userId)}
                    lang={lang}
                  />
                )}
              </div>
            </div>
          )}

          {paidContribution && (
            <PaymentSuccessBanner
              lang={lang}
              beneficiaryName={paidContribution.membershipSlot.beneficiaryName}
              sessionLabel={sessionLabel}
              amount={
                Number(paidContribution.amountPaid) + Number(paidContribution.feePaid) + Number(paidContribution.finePaid)
              }
              paidByName={paidContribution.paidByUser?.name ?? paidContribution.membershipSlot.membership.user.name}
              date={(paidContribution.paidAt ?? paidContribution.dueDate).toLocaleDateString("en-GB", {
                timeZone: "Africa/Douala",
                day: "numeric",
                month: "long",
                year: "numeric",
              })}
              time={(paidContribution.paidAt ?? paidContribution.dueDate).toLocaleTimeString("en-GB", {
                timeZone: "Africa/Douala",
                hour: "2-digit",
                minute: "2-digit",
              })}
              transRef={paidContribution.fapshiTxRef ?? paidContribution.id}
              receiptUrl={paidContribution.receiptPdfUrl ? `/api/files/${paidContribution.receiptPdfUrl}` : null}
            />
          )}

          {/* 3. Section Membres avec vérification KYC et boutons de paiement */}
          <CotisationMembersList
            members={memberStatusSlots.map((s) => ({
              id: s.id,
              beneficiaryName: s.beneficiaryName,
              isMine: s.isMine,
              paid: s.paid,
              hasPendingProof: s.hasPendingProof,
              paidAtLabel: s.paidAtLabel,
              paidByRelativeName: s.paidByRelativeName,
              fineAmount: s.fineAmount,
              ballDrawn: s.ballDrawn,
              officialPosition: s.officialPosition,
              targetDueDate: s.targetDueDate,
              targetDueDateLabel: s.targetDueDateLabel,
            }))}
            myUnpaidSlotIds={mySlots
              .filter((s) => {
                const statusSlot = memberStatusSlots.find((m) => m.id === s.id);
                return !statusSlot?.paid;
              })
              .map((s) => s.id)}
            slotTotal={perSlotTotal}
            paymentDescription={paymentDescription}
            sessionTitle={sessionLabel}
            defaultPhone={myMembership.user.phone}
            lang={lang}
            isDraftSession={!isDrawCompleted}
            isBeneficiaryTurn={isBeneficiaryTurn}
            lockedReason={
              isSessionFinished
                ? (lang === "fr" ? "Cette session de cotisation est terminée pour ce cycle." : "This cotisation session is finished for this cycle.")
                : !isDrawCompleted
                ? (lang === "fr"
                    ? "Impossible de cotiser tant que tous les membres n'ont pas tiré leur boule et que l'ordre de bouffe n'est pas établi."
                    : "Contributions are locked until all members finish drawing and payout order is established.")
                : !roundLock.ok && currentBeneficiaryName && !isBeneficiaryTurn
                ? t("paymentsLockedUntilPayout", { name: currentBeneficiaryName })
                : undefined
            }
          />

          {/* Sections secondaires pliables : Ordre de bouffe EN PREMIER avant mes noms enregistrés */}
          <div className="mt-6 flex flex-col gap-3">
            <PayoutOrderAccordion tontineSessionId={id} lang={lang} />

            <MemberNamesManager
              tontineSessionId={id}
              lang={lang}
              currentNames={mySlots.map((s) => s.beneficiaryName)}
              currentSlots={mySlots.map((s) => ({
                id: s.id,
                beneficiaryName: s.beneficiaryName,
                officialPosition: s.officialPosition,
              }))}
              sessionStatus={tontineSession.status}
              maxSlots={tontineSession.maxSlots ? Math.max(Number(tontineSession.maxSlots), 15) : null}
              startDate={tontineSession.startDate}
              isFinished={isSessionFinished}
              isPrivateOwner={Boolean(tontineSession.isPrivate && tontineSession.creatorId === userId)}
            />

            <FeesInfoAccordion
              lang={lang}
              contributionAmount={Number(tontineSession.amount)}
              serviceFee={Number(tontineSession.fee)}
              isPrivate={Boolean(tontineSession.isPrivate)}
            />

            <FinesInfoAccordion
              lang={lang}
              fineAmount={fineAmount}
              fineIntervalHours={fineIntervalHours}
              limitTime={limitTime}
            />
          </div>
        </div>
      </div>
    </main>
  );
}
