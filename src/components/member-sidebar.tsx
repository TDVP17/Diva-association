"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { translate, type Lang } from "@/lib/i18n/translations";

const ITEMS = [
  { href: "/dashboard", label: "navHome", icon: "home" },
  { href: "/wallet", label: "navWallet", icon: "account_balance_wallet" },
  { href: "/loans", label: "navLoans", icon: "workspace_premium" },
  { href: "/sessions", label: "navTontines", icon: "groups" },
  { href: "/private-tontines", label: "navPrivateTontines", icon: "lock" },
  { href: "/fines", label: "finesNavItem", icon: "receipt_long" },
  { href: "/chat", label: "customerSupport", icon: "chat" },
  { href: "/contribute-for-relative", label: "contributeForRelativeNav", icon: "volunteer_activism" },
  { href: "/notifications", label: "myNotificationsNav", icon: "notifications" },
  { href: "/profile", label: "navProfile", icon: "person" },
] as const;

/**
 * Desktop-only fixed sidebar mirroring AdminSidebar's exact pattern —
 * BottomNav stays for mobile (md:hidden), this covers md and up so the
 * member area doesn't feel like a stretched mobile layout on desktop.
 */
export function MemberSidebar({ lang, badges }: { lang: Lang; badges?: Record<string, number> }) {
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);
  const pathname = usePathname();

  return (
    <nav className="hidden md:flex flex-col fixed top-16 left-0 bottom-0 w-60 bg-primary text-on-primary px-3 py-4 gap-1 z-30 overflow-y-auto">
      {ITEMS.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        const badgeCount = badges?.[item.href] ?? 0;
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
            <span className="flex items-center gap-3">
              {item.href === "/chat" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src="/icons/support-client.png?v=2" alt="" className="w-7 h-7 object-contain flex-shrink-0" />
              ) : item.href === "/contribute-for-relative" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src="/icons/contribute-relative.png" alt="" className="w-7 h-7 object-contain flex-shrink-0" />
              ) : (
                <span className="material-symbols-outlined">{item.icon}</span>
              )}
              {t(item.label)}
            </span>
            {badgeCount > 0 && (
              <span className={`inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full font-bold text-[10px] leading-none shadow-sm ${item.href === "/sessions" ? "bg-white/90 text-primary" : "bg-red-600 text-white"}`}>
                {badgeCount > 99 ? "99+" : badgeCount}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
