"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { translate, type Lang } from "@/lib/i18n/translations";
import { SignOutButton } from "@/components/sign-out-button";

const BASE_ITEMS = [
  { href: "/admin", label: "adminNavDashboard", icon: "space_dashboard" },
  { href: "/admin/membership-requests", label: "cotisationMembershipRequestsCard", icon: "group_add" },
  { href: "/admin/private-tontines", label: "adminNavPrivateTontines", icon: "lock" },
  { href: "/admin/disbursement-methods", label: "adminNavDisbursementMethods", icon: "verified_user" },
  { href: "/admin/users", label: "allUsersCard", icon: "group" },
  { href: "/admin/contributions", label: "myCotisationsCard", icon: "account_balance" },
  { href: "/admin/withdrawals", label: "adminNavWithdrawals", icon: "payments" },
  { href: "/admin/loans", label: "adminNavLoans", icon: "workspace_premium" },
  { href: "/admin/notifications", label: "adminNavNotifications", icon: "notifications" },
  { href: "/admin/support", label: "adminNavSupport", icon: "support_agent" },
  { href: "/admin/payment-issues", label: "paymentIssuesCard", icon: "shield_person" },
  { href: "/admin/security", label: "adminNavSecurity", icon: "shield" },
  { href: "/admin/audit-logs", label: "auditLogsNavTitle", icon: "history_edu" },
  { href: "/admin/marketing", label: "adminNavMarketing", icon: "campaign" },
] as const;
const PRESIDENT_ITEM = { href: "/admin/analytics", label: "adminNavAnalytics", icon: "monitoring" } as const;
const SETTINGS_ITEM = { href: "/admin/settings", label: "adminNavSettings", icon: "settings" } as const;

export interface AdminNavCounts {
  support?: number;
  notifications?: number;
  paymentIssues?: number;
  membershipRequests?: number;
  pendingProofs?: number;
  pendingWithdrawals?: number;
  overdueLoans?: number;
  pendingDisbursements?: number;
  pendingPrivateTontines?: number;
}

export function AdminSidebar({
  lang,
  isPresident,
  counts,
  onLogout,
}: {
  lang: Lang;
  isPresident: boolean;
  counts?: AdminNavCounts;
  onLogout: () => Promise<void>;
}) {
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);
  const pathname = usePathname();
  const items = [...BASE_ITEMS, ...(isPresident ? [PRESIDENT_ITEM] : []), SETTINGS_ITEM];

  return (
    <nav className="hidden md:flex flex-col fixed top-16 left-0 bottom-0 w-60 bg-primary text-on-primary px-3 py-4 z-30">
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1 pr-0.5">
      {items.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        const badge =
          item.href === "/admin/support"
            ? counts?.support
            : item.href === "/admin/notifications"
              ? counts?.notifications
              : item.href === "/admin/payment-issues"
                ? counts?.paymentIssues
                : item.href === "/admin/membership-requests"
                  ? counts?.membershipRequests
                  : item.href === "/admin/contributions"
                    ? counts?.pendingProofs
                    : item.href === "/admin/withdrawals"
                      ? counts?.pendingWithdrawals
                      : item.href === "/admin/loans"
                        ? counts?.overdueLoans
                        : item.href === "/admin/disbursement-methods"
                          ? counts?.pendingDisbursements
                          : item.href === "/admin/private-tontines"
                            ? counts?.pendingPrivateTontines
                            : undefined;

        return (
          <Link
            key={item.href}
            href={item.href}
            className={
              active
                ? "flex items-center justify-between px-3 py-2.5 rounded-lg bg-white/15 font-label-md text-label-md font-semibold transition-colors"
                : "flex items-center justify-between px-3 py-2.5 rounded-lg text-on-primary/80 hover:bg-white/10 font-label-md text-label-md transition-colors"
            }
          >
            <div className="flex items-center gap-3 min-w-0">
              {item.href === "/admin/support" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src="/icons/support-client.png?v=2" alt="" className="w-7 h-7 object-contain flex-shrink-0" />
              ) : (
                <span className="material-symbols-outlined flex-shrink-0">{item.icon}</span>
              )}
              <span className="truncate">{t(item.label)}</span>
            </div>
            {!!badge && badge > 0 && (
              <span className="bg-error text-on-error font-bold text-xs px-2 py-0.5 rounded-full min-w-[20px] text-center leading-none ml-2">
                {badge}
              </span>
            )}
          </Link>
        );
      })}
      </div>
      <SignOutButton lang={lang} onLogout={onLogout} variant="sidebar" />
    </nav>
  );
}
