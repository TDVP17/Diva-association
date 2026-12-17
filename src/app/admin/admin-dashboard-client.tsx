"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { translate, type Lang } from "@/lib/i18n/translations";
import { AdminQrCodeButton } from "@/components/admin/admin-qr-code-card";
import { AdminWalletTransferButton } from "@/components/admin/admin-wallet-transfer-modal";

interface DashboardCardProps {
  href: string;
  icon: string;
  iconImage?: string;
  title: string;
  body: string;
  /** Pending items needing admin action — shown as a red alert badge. */
  count: number | null;
  /** A neutral informational total (e.g. total registered users) — shown as a calm inline stat, never the red alert badge, since it isn't something needing action. */
  stat?: number | null;
}

function DashboardCard({ href, icon, iconImage, title, body, count, stat }: DashboardCardProps) {
  return (
    <Link
      href={href}
      className="bg-white rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant p-5 hover:border-primary transition-colors flex flex-col gap-2 relative"
    >
      {!!count && count > 0 && (
        <span className="absolute top-4 right-4 bg-error text-on-error font-bold text-xs min-w-[22px] h-[22px] rounded-full flex items-center justify-center px-1.5 shadow-sm">
          {count}
        </span>
      )}
      <div className="flex items-center justify-between">
        {iconImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={iconImage} alt="" className="w-8 h-8 object-contain" />
        ) : (
          <span className="material-symbols-outlined text-primary text-3xl">{icon}</span>
        )}
        {stat != null && (
          <span className="font-numeric-data text-numeric-data text-primary">{stat.toLocaleString("fr-FR")}</span>
        )}
      </div>
      <h3 className="font-title-md text-title-md text-on-surface">{title}</h3>
      <p className="font-body-md text-body-md text-on-surface-variant">{body}</p>
    </Link>
  );
}

export function AdminDashboardClient({ lang }: { lang: Lang }) {
  const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string>) => translate(lang, key, vars);
  const [membershipCount, setMembershipCount] = useState<number | null>(null);
  const [contributionsCount, setContributionsCount] = useState<number | null>(null);
  const [pendingProofsCount, setPendingProofsCount] = useState<number | null>(null);
  const [paymentIssueCount, setPaymentIssueCount] = useState<number | null>(null);
  const [totalUsersCount, setTotalUsersCount] = useState<number | null>(null);
  const [supportCount, setSupportCount] = useState<number | null>(null);
  const [foodRequestCount, setFoodRequestCount] = useState<number | null>(null);
  const [pendingDisbursementCount, setPendingDisbursementCount] = useState<number | null>(null);
  const [pendingPrivateTontinesCount, setPendingPrivateTontinesCount] = useState<number | null>(null);

  useEffect(() => {
    fetch("/api/admin/membership-queue")
      .then((r) => r.json())
      .then((b) => setMembershipCount((b.memberships ?? []).length));
    fetch("/api/admin/contributions/stats")
      .then((r) => r.json())
      .then((b) => {
        const list = b.contributions ?? [];
        setContributionsCount(list.length);
        const proofsTotal =
          typeof b.totalPendingProofs === "number"
            ? b.totalPendingProofs
            : list.reduce((acc: number, item: { pendingProofsCount?: number }) => acc + (item.pendingProofsCount ?? 0), 0);
        setPendingProofsCount(proofsTotal);
      });
    fetch("/api/admin/payment-issues")
      .then((r) => r.json())
      .then((b) => setPaymentIssueCount((b.issues ?? []).filter((i: { status: string }) => i.status !== "REFUNDED").length));
    fetch("/api/admin/users")
      .then((r) => r.json())
      .then((b) => setTotalUsersCount(typeof b.total === "number" ? b.total : (b.users ?? []).length));
    fetch("/api/chat/unread-count")
      .then((r) => r.json())
      .then((b) => setSupportCount(typeof b.unread === "number" ? b.unread : 0))
      .catch(() => { });
    fetch("/api/admin/payout-claims")
      .then((r) => r.json())
      .then((b) => setFoodRequestCount((b.claims ?? []).filter((c: { status: string }) => c.status !== "CONFIRMED").length))
      .catch(() => { });
    fetch("/api/admin/disbursement-methods")
      .then((r) => r.json())
      .then((b) =>
        setPendingDisbursementCount(
          (b.methods ?? []).filter((m: { status?: string }) => m.status === "PENDING" || !m.status).length,
        ),
      )
      .catch(() => { });
    fetch("/api/admin/private-tontines")
      .then((r) => r.json())
      .then((b) => setPendingPrivateTontinesCount(typeof b.pendingCount === "number" ? b.pendingCount : 0))
      .catch(() => { });
  }, []);

  return (
    <main className="px-container-padding pt-stack-gap-lg pb-32 max-w-4xl mx-auto w-full flex flex-col gap-section-margin">
      <div>
        <div className="inline-flex items-center gap-2 bg-secondary-fixed-dim/20 text-on-secondary-fixed-variant px-3 py-1 rounded-full font-label-sm text-label-sm mb-2">
          <span className="material-symbols-outlined text-[16px]">shield</span>
          {t("adminControlCenter")}
        </div>
        <p className="text-on-surface-variant font-body-lg">{t("adminDashboardSubtitle")}</p>
      </div>

      {!!pendingProofsCount && pendingProofsCount > 0 && (
        <Link
          href="/admin/contributions"
          className="w-full p-4 rounded-xl bg-amber-50 border-2 border-amber-400 text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm hover:bg-amber-100/70 transition-colors"
        >
          <div className="flex items-center gap-3">
            <span className="material-symbols-outlined text-amber-600 text-2xl flex-shrink-0">
              add_photo_alternate
            </span>
            <span className="font-label-md text-sm font-bold">
              {t("pendingProofsAlertBanner", { count: String(pendingProofsCount) })}
            </span>
          </div>
          <span className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold self-start sm:self-center flex-shrink-0">
            {t("viewAndValidateProofsAction", { count: String(pendingProofsCount) })}
          </span>
        </Link>
      )}

      <div className="flex flex-col gap-3">
        <Link
          href="/admin/sessions/new"
          className="w-full flex items-center justify-center gap-2 py-4 rounded-xl bg-primary text-on-primary font-title-sm text-title-sm hover:opacity-90 active:scale-[0.99] transition-all shadow-[0px_8px_30px_rgba(30,41,59,0.12)]"
        >
          <span className="material-symbols-outlined">add_circle</span>
          {t("createAndPublishNewCotisation")}
        </Link>
        <AdminQrCodeButton lang={lang} />
        <AdminWalletTransferButton lang={lang} />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-stack-gap-md">
        <DashboardCard
          href="/admin/support"
          icon="support_agent"
          iconImage="/icons/support-client.png?v=2"
          title={t("messages")}
          body={lang === "fr" ? "Messages et questions des membres en attente de réponse." : "Member messages awaiting admin response."}
          count={supportCount}
        />
        <DashboardCard
          href="/admin/disbursement-methods"
          icon="verified_user"
          title={t("adminNavDisbursementMethods")}
          body={
            lang === "fr"
              ? "Valider ou refuser les numéros MTN et Orange Money enregistrés par les membres."
              : "Approve or reject MTN & Orange Money payout numbers registered by members."
          }
          count={pendingDisbursementCount}
        />
        <DashboardCard
          href="/admin/private-tontines"
          icon="lock"
          title={t("adminNavPrivateTontines")}
          body={
            lang === "fr"
              ? "Approuver les demandes de cotisations privées pour activer leur lien d'invitation."
              : "Approve private cotisation requests to activate their unique invite link."
          }
          count={pendingPrivateTontinesCount}
        />
        <DashboardCard
          href="/admin/membership-requests"
          icon="group_add"
          title={t("cotisationMembershipRequestsCard")}
          body={t("cotisationMembershipRequestsCardBody")}
          count={membershipCount}
        />
        <DashboardCard
          href="/admin/food-requests"
          icon="restaurant"
          title={t("foodTurnTab")}
          body={lang === "fr" ? "Virements des bénéficiaires et tours de table à régler." : "Beneficiary payouts and turn claims to process."}
          count={foodRequestCount}
        />
        <DashboardCard
          href="/admin/contributions"
          icon="account_balance"
          title={t("myCotisationsCard")}
          body={t("myCotisationsCardBody")}
          count={pendingProofsCount}
          stat={contributionsCount}
        />
        <DashboardCard
          href="/admin/payment-issues"
          icon="shield_person"
          title={t("paymentIssuesCard")}
          body={t("paymentIssuesCardBody")}
          count={paymentIssueCount}
        />
        <DashboardCard
          href="/admin/users"
          icon="group"
          title={t("allUsersCard")}
          body={t("allUsersCardBody")}
          count={null}
          stat={totalUsersCount}
        />
      </div>
    </main>
  );
}
