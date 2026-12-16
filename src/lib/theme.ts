export type ThemeMode = "light" | "dark";

export const THEME_COOKIE = "diva_theme";
export const THEME_STORAGE_KEY = "diva_theme";

export function getStoredThemeMode(): ThemeMode {
  if (typeof window === "undefined") return "light";
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "dark" || stored === "light") return stored;
  } catch {
    // ignore storage restrictions
  }
  try {
    const match = document.cookie.match(/(?:^|;\s*)diva_theme=(dark|light)/);
    if (match?.[1] === "dark" || match?.[1] === "light") return match[1];
  } catch {
    // ignore
  }
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function applyThemeMode(mode: ThemeMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // ignore
  }
  try {
    document.cookie = `${THEME_COOKIE}=${mode}; path=/; max-age=31536000; SameSite=Lax`;
  } catch {
    // ignore
  }
  document.documentElement.classList.toggle("dark", mode === "dark");
  document.documentElement.style.colorScheme = mode;
  window.dispatchEvent(new CustomEvent<ThemeMode>("diva-theme-change", { detail: mode }));
}
