"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { translate, type Lang } from "@/lib/i18n/translations";
import { ShareAppSection } from "@/components/share-app-section";
import { SignOutButton } from "@/components/sign-out-button";
import { applyThemeMode, getStoredThemeMode, type ThemeMode } from "@/lib/theme";

export interface TopRightMenuItem {
  href: string;
  label: string;
  icon: string;
  iconImage?: string;
  badge?: number;
}

const subscribeToTheme = (onStoreChange: () => void) => {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("diva-theme-change", onStoreChange);
  window.addEventListener("storage", onStoreChange);
  return () => {
    window.removeEventListener("diva-theme-change", onStoreChange);
    window.removeEventListener("storage", onStoreChange);
  };
};

export function TopRightMenu({
  lang,
  items,
  onLogout,
  dark,
}: {
  lang: Lang;
  items: TopRightMenuItem[];
  onLogout: () => Promise<void>;
  /** Use on a dark/primary-colored background (e.g. the admin top bar). */
  dark?: boolean;
}) {
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);
  const [open, setOpen] = useState(false);
  const themeMode = useSyncExternalStore(
    subscribeToTheme,
    getStoredThemeMode,
    () => "light" as ThemeMode,
  );
  const ref = useRef<HTMLDivElement>(null);

  function handleToggleTheme() {
    const next: ThemeMode = themeMode === "dark" ? "light" : "dark";
    applyThemeMode(next);
  }

  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label={t("openMenu")}
        aria-expanded={open}
        className={
          dark
            ? "relative w-10 h-10 flex items-center justify-center rounded-full hover:bg-white/10 transition-colors"
            : "relative w-10 h-10 flex items-center justify-center rounded-full hover:bg-surface-container-low transition-colors"
        }
      >
        <span className={`material-symbols-outlined ${dark ? "text-on-primary" : "text-on-surface"}`}>menu</span>
      </button>

      {open && (
        <div className="absolute right-0 top-12 z-[60] w-64 max-h-[calc(100dvh-11.5rem)] md:max-h-[calc(100dvh-5.5rem)] flex flex-col bg-surface-container-lowest text-on-surface rounded-xl shadow-lg border border-outline-variant overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain flex flex-col py-1">
            {items.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setOpen(false)}
                className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-surface-container-low transition-colors"
              >
                <span className="flex items-center gap-3">
                  {item.iconImage ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.iconImage} alt="" className="w-6 h-6 -mx-0.5 object-contain flex-shrink-0" />
                  ) : (
                    <span className="material-symbols-outlined text-on-surface-variant text-[20px]">{item.icon}</span>
                  )}
                  <span className="font-label-md text-label-md text-on-surface">{item.label}</span>
                </span>
                {!!item.badge && (
                  <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-error text-on-error font-label-sm text-label-sm">
                    {item.badge}
                  </span>
                )}
              </Link>
            ))}
            <div className="border-t border-outline-variant/60">
              <button
                type="button"
                role="switch"
                aria-checked={themeMode === "dark"}
                onClick={handleToggleTheme}
                className="w-full flex items-center justify-between gap-3 px-4 py-3 hover:bg-surface-container-low transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-3">
                  <span className="material-symbols-outlined text-on-surface-variant text-[20px]">
                    {themeMode === "dark" ? "light_mode" : "dark_mode"}
                  </span>
                  <span className="font-label-md text-label-md text-on-surface">
                    {themeMode === "dark"
                      ? lang === "fr"
                        ? "Mode clair"
                        : "Light mode"
                      : lang === "fr"
                        ? "Mode sombre"
                        : "Dark mode"}
                  </span>
                </span>
                <span
                  className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                    themeMode === "dark" ? "bg-emerald-600" : "bg-slate-300"
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                      themeMode === "dark" ? "translate-x-4.5" : "translate-x-1"
                    }`}
                  />
                </span>
              </button>
              <ShareAppSection lang={lang} variant="menuItem" />
            </div>
          </div>
          <SignOutButton
            lang={lang}
            onLogout={onLogout}
            variant="menu"
            onBeforeSignOut={() => setOpen(false)}
          />
        </div>
      )}
    </div>
  );
}
