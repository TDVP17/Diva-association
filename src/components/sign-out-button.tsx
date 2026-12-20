"use client";

import { translate, type Lang } from "@/lib/i18n/translations";
import { clearBrowserSupabaseCookies, getSupabaseBrowserClient } from "@/lib/supabase/client";

export interface SignOutButtonProps {
  lang: Lang;
  onLogout: () => Promise<void>;
  variant?: "menu" | "sidebar" | "outline" | "topbar";
  onBeforeSignOut?: () => void;
}

/**
 * Shared sign-out form button that clears Supabase browser cookies/session
 * before invoking the server-side NextAuth signOut action.
 */
export function SignOutButton({
  lang,
  onLogout,
  variant = "menu",
  onBeforeSignOut,
}: SignOutButtonProps) {
  const label = translate(lang, "signOut");

  async function handleAction() {
    onBeforeSignOut?.();
    await getSupabaseBrowserClient()?.auth.signOut().catch(() => {});
    clearBrowserSupabaseCookies();
    await onLogout();
  }

  if (variant === "topbar") {
    return (
      <form action={handleAction} className="hidden sm:flex items-center">
        <button
          type="submit"
          aria-label={label}
          title={label}
          className="h-9 px-2.5 inline-flex items-center gap-1.5 rounded-full bg-white/10 hover:bg-white/20 text-on-primary font-label-sm text-xs font-semibold transition-colors cursor-pointer"
        >
          <span className="material-symbols-outlined text-[18px]">logout</span>
          <span className="hidden lg:inline">{label}</span>
        </button>
      </form>
    );
  }

  if (variant === "sidebar") {
    return (
      <form action={handleAction} className="pt-2 mt-2 border-t border-white/15 shrink-0">
        <button
          type="submit"
          className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-red-200 hover:bg-red-500/20 hover:text-white font-label-md text-label-md font-semibold transition-colors cursor-pointer"
        >
          <span className="material-symbols-outlined flex-shrink-0 text-[20px]">logout</span>
          <span className="truncate">{label}</span>
        </button>
      </form>
    );
  }

  if (variant === "outline") {
    return (
      <form action={handleAction}>
        <button
          type="submit"
          className="w-full py-3 rounded-xl border-2 border-error text-error font-label-md text-label-md font-semibold flex items-center justify-center gap-2 hover:bg-error/5 active:scale-95 transition-all cursor-pointer"
        >
          <span className="material-symbols-outlined text-[20px]">logout</span>
          <span>{label}</span>
        </button>
      </form>
    );
  }

  return (
    <form action={handleAction} className="border-t border-outline-variant shrink-0 bg-surface-container-lowest">
      <button
        type="submit"
        className="w-full flex items-center gap-3 px-4 py-3 text-error hover:bg-error/5 transition-colors cursor-pointer"
      >
        <span className="material-symbols-outlined text-[20px]">logout</span>
        <span className="font-label-md text-label-md font-semibold">{label}</span>
      </button>
    </form>
  );
}
