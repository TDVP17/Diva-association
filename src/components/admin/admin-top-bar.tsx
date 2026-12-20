import Link from "next/link";
import { LanguageToggle } from "@/components/language-toggle";
import { QuickSearch } from "@/components/quick-search";
import { NotificationBell } from "@/components/notification-bell";
import { TopRightMenu, type TopRightMenuItem } from "@/components/top-right-menu";
import { SignOutButton } from "@/components/sign-out-button";
import { signOutToLoginAction } from "@/lib/auth-actions";
import { translate, type Lang } from "@/lib/i18n/translations";
import { prisma } from "@/lib/prisma";

import { getUnreadInAppNotificationCount } from "@/lib/notifications/unread";

export async function AdminTopBar({
  userId,
  userName,
  isPresident,
  lang,
}: {
  userId: string;
  userName: string;
  isPresident: boolean;
  lang: Lang;
}) {
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);
  const [
    unreadMessages,
    unreadNotifications,
    pendingMemberships,
    pendingFoodRequests,
    pendingDisbursements,
    pendingPrivateTontines,
  ] = await Promise.all([
    prisma.chatMessage.count({
      where: {
        OR: [
          { receiverId: userId },
          { receiver: { role: { in: ["ADMIN", "PRESIDENT"] } } },
        ],
        readAt: null,
      },
    }),
    getUnreadInAppNotificationCount(userId),
    prisma.membership.count({ where: { status: "PENDING" } }),
    prisma.payout.count({ where: { status: { not: "CONFIRMED" } } }),
    prisma.savedPaymentMethod.count({ where: { status: "PENDING" } }).catch(() => 0),
    prisma.tontineSession
      .count({ where: { isPrivate: true, privateApprovalStatus: "PENDING_ADMIN" } })
      .catch(() => 0),
  ]);

  const menuItems: TopRightMenuItem[] = [
    { href: "/admin/contributions", label: t("contributionsNavItem"), icon: "account_balance" },
    { href: "/admin/sessions/new", label: t("addContributionNav"), icon: "add_circle" },
    { href: "/admin/disbursement-methods", label: t("adminNavDisbursementMethods"), icon: "verified_user", badge: pendingDisbursements },
    { href: "/admin/private-tontines", label: t("adminNavPrivateTontines"), icon: "lock", badge: pendingPrivateTontines },
    { href: "/admin/membership-requests", label: t("joinRequestsNav"), icon: "group_add", badge: pendingMemberships },
    { href: "/admin/food-requests", label: t("foodRequestsNav"), icon: "restaurant", badge: pendingFoodRequests },
    { href: "/admin/loans", label: t("adminNavLoans"), icon: "workspace_premium" },
    { href: "/admin/withdrawals", label: t("adminNavWithdrawals"), icon: "payments" },
    { href: "/admin/users", label: t("allUsersCard"), icon: "group" },
    { href: "/admin/support", label: t("customerSupport"), icon: "chat", badge: unreadMessages },
  ];

  return (
    <header className="w-full top-0 sticky bg-primary text-on-primary flex items-center justify-between px-container-padding h-16 z-40 shadow-md">
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/new-logo.png?v=2" alt="DIVA Asso" className="w-8 h-8 sm:w-9 sm:h-9 object-contain flex-shrink-0" />
        <div className="min-w-0">
          <p className="font-title-sm sm:font-title-md font-bold leading-none truncate text-white">
            {isPresident ? (lang === "fr" ? "Présidence" : "Presidency") : "Administration"}
          </p>
          <p className="font-label-sm text-label-sm text-on-primary/70 leading-none mt-1 truncate">
            {userName}
            {isPresident ? ` · ${t("presidentBadgeLabel")}` : ""}
          </p>
        </div>
      </div>
      <nav className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
        <QuickSearch lang={lang} dark />
        <LanguageToggle currentLang={lang} dark />
        <Link
          href="/admin/support"
          aria-label={t("messages")}
          className="relative w-10 h-10 flex items-center justify-center rounded-full hover:bg-white/10 transition-colors"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/support-client.png?v=2" alt={t("messages")} className="w-7 h-7 object-contain" />
          {unreadMessages > 0 && (
            <span className="absolute top-1 right-1 min-w-[18px] h-[18px] px-1 bg-error text-on-error rounded-full font-label-sm text-[10px] font-bold flex items-center justify-center leading-none">
              {unreadMessages}
            </span>
          )}
        </Link>
        <NotificationBell lang={lang} unreadCount={unreadNotifications} href="/admin/notifications" dark />
        <SignOutButton lang={lang} onLogout={signOutToLoginAction} variant="topbar" />
        <TopRightMenu
          lang={lang}
          items={menuItems}
          dark
          onLogout={signOutToLoginAction}
        />
      </nav>
    </header>
  );
}
