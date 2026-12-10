"use client";

import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { bootstrapLegacySessionToSupabaseAction } from "@/lib/supabase/bootstrap-action";

export const SB_ACCESS_COOKIE = "sb-access-token";
export const SB_REFRESH_COOKIE = "sb-refresh-token";
const ONE_YEAR_SECONDS = 400 * 24 * 60 * 60;
const SYNC_MARKER_KEY = "diva_http_session_synced";

function readDocumentCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const prefix = `${name}=`;
  const parts = document.cookie.split(";");
  for (const raw of parts) {
    const trimmed = raw.trim();
    if (trimmed.startsWith(prefix)) {
      try {
        return decodeURIComponent(trimmed.slice(prefix.length));
      } catch {
        return trimmed.slice(prefix.length);
      }
    }
  }
  return null;
}

export function writeBrowserSupabaseCookies(session: Pick<Session, "access_token" | "refresh_token">) {
  if (typeof document === "undefined") return;
  const secureFlag = window.location.protocol === "https:" ? "; secure" : "";
  document.cookie = `${SB_ACCESS_COOKIE}=${encodeURIComponent(session.access_token)}; path=/; max-age=${ONE_YEAR_SECONDS}; samesite=lax${secureFlag}`;
  if (session.refresh_token) {
    document.cookie = `${SB_REFRESH_COOKIE}=${encodeURIComponent(session.refresh_token)}; path=/; max-age=${ONE_YEAR_SECONDS}; samesite=lax${secureFlag}`;
  }
}

export function clearBrowserSupabaseCookies() {
  if (typeof document === "undefined") return;
  const secureFlag = window.location.protocol === "https:" ? "; secure" : "";
  document.cookie = `${SB_ACCESS_COOKIE}=; path=/; max-age=0; samesite=lax${secureFlag}`;
  document.cookie = `${SB_REFRESH_COOKIE}=; path=/; max-age=0; samesite=lax${secureFlag}`;
}

function hasBrowserSupabaseCookies(): boolean {
  return Boolean(
    readDocumentCookie(SB_ACCESS_COOKIE) || readDocumentCookie(SB_REFRESH_COOKIE),
  );
}

function isExplicitSignedOutUrl(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return new URLSearchParams(window.location.search).get("signedOut") === "1";
  } catch {
    return false;
  }
}

let syncInFlight: Promise<void> | null = null;

export async function syncServerSessionCookies(
  session: Pick<Session, "access_token" | "refresh_token">,
  force = false,
): Promise<void> {
  if (typeof window === "undefined" || !session?.access_token) return;
  if (isExplicitSignedOutUrl()) return;

  const sig = session.access_token.slice(-16);
  try {
    const raw = sessionStorage.getItem(SYNC_MARKER_KEY);
    if (!force && raw) {
      const parsed = JSON.parse(raw) as { sig?: string; ts?: number };
      if (parsed.sig === sig && parsed.ts && Date.now() - parsed.ts < 30 * 60 * 1000) {
        return;
      }
    }
  } catch {}

  if (syncInFlight) return syncInFlight;

  syncInFlight = fetch("/api/auth/sync-session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      accessToken: session.access_token,
      refreshToken: session.refresh_token || "",
    }),
    keepalive: true,
  })
    .then((res) => {
      if (res.ok) {
        try {
          sessionStorage.setItem(SYNC_MARKER_KEY, JSON.stringify({ sig, ts: Date.now() }));
        } catch {}
      }
    })
    .catch(() => {})
    .finally(() => {
      syncInFlight = null;
    });

  return syncInFlight;
}

/**
 * Browser singleton Supabase client shared across Auth, Realtime listeners
 * (chat, notifications, KYC verification, Mobile Money payment status) and
 * direct Edge Function / PostgREST calls.
 *
 * Persists and auto-refreshes the Supabase JWT directly in the browser while
 * syncing first-party HTTP cookies (`sb-access-token`, `sb-refresh-token`,
 * and `diva-session-anchor`) so signed-in mobile users are never unexpectedly
 * disconnected.
 */
let browserClient: SupabaseClient | null = null;
let bootstrapPromise: Promise<Session | null> | null = null;

export function getSupabaseBrowserClient(): SupabaseClient | null {
  if (typeof window === "undefined") return null;
  if (browserClient) return browserClient;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;

  const client = createClient(url, anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });

  client.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT") {
      clearBrowserSupabaseCookies();
      try {
        sessionStorage.removeItem(SYNC_MARKER_KEY);
      } catch {}
      client.realtime.setAuth("");
      return;
    }
    if (session?.access_token && !isExplicitSignedOutUrl()) {
      writeBrowserSupabaseCookies(session);
      client.realtime.setAuth(session.access_token);
      if (event === "SIGNED_IN" || event === "TOKEN_REFRESHED" || event === "INITIAL_SESSION") {
        void syncServerSessionCookies(session, event === "SIGNED_IN" || event === "TOKEN_REFRESHED");
      }
    }
  });

  // Keep browser localStorage and server cookies in sync without ever
  // wiping an active session on missing JS cookies (e.g. Safari ITP).
  void client.auth.getSession().then(({ data }) => {
    if (isExplicitSignedOutUrl()) return;

    const cookieAccess = readDocumentCookie(SB_ACCESS_COOKIE);
    const cookieRefresh = readDocumentCookie(SB_REFRESH_COOKIE);

    if (data.session?.access_token) {
      writeBrowserSupabaseCookies(data.session);
      client.realtime.setAuth(data.session.access_token);
      void syncServerSessionCookies(data.session);
      return;
    }
    if (cookieAccess && cookieRefresh) {
      void client.auth
        .setSession({
          access_token: cookieAccess,
          refresh_token: cookieRefresh,
        })
        .then(({ data: restored }) => {
          if (restored.session) {
            void syncServerSessionCookies(restored.session);
          }
        });
    }
  });

  browserClient = client;
  return browserClient;
}

/**
 * Ensures the browser holds a valid Supabase Auth session matching `expectedEmail`
 * (or silently mints/upgrades via server session anchor with zero friction).
 */
export async function ensureBrowserSupabaseSession(expectedEmail?: string): Promise<Session | null> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;

  const { data } = await supabase.auth.getSession();
  let session = data.session;

  if (!session && hasBrowserSupabaseCookies()) {
    const cookieAccess = readDocumentCookie(SB_ACCESS_COOKIE);
    const cookieRefresh = readDocumentCookie(SB_REFRESH_COOKIE);
    if (cookieAccess && cookieRefresh) {
      const restored = await supabase.auth.setSession({
        access_token: cookieAccess,
        refresh_token: cookieRefresh,
      });
      session = restored.data.session;
    }
  }

  const normalizedExpected = expectedEmail?.trim().toLowerCase();
  const matchesExpected =
    !normalizedExpected || session?.user?.email?.trim().toLowerCase() === normalizedExpected;

  if (session && matchesExpected) {
    const expiresAtMs = session.expires_at ? session.expires_at * 1000 : 0;
    let refreshedNow = false;
    if (expiresAtMs > 0 && expiresAtMs - Date.now() < 60_000) {
      const { data: refreshed } = await supabase.auth.refreshSession();
      if (refreshed.session) {
        session = refreshed.session;
        refreshedNow = true;
      }
    }
    writeBrowserSupabaseCookies(session);
    supabase.realtime.setAuth(session.access_token);
    void syncServerSessionCookies(session, refreshedNow);
    return session;
  }

  if (!bootstrapPromise) {
    bootstrapPromise = (async () => {
      try {
        const res = await bootstrapLegacySessionToSupabaseAction();
        if (!res.ok || !res.accessToken || !res.refreshToken) {
          return null;
        }
        const upgraded = await supabase.auth.setSession({
          access_token: res.accessToken,
          refresh_token: res.refreshToken,
        });
        if (upgraded.data.session) {
          writeBrowserSupabaseCookies(upgraded.data.session);
          supabase.realtime.setAuth(upgraded.data.session.access_token);
          return upgraded.data.session;
        }
        return null;
      } catch {
        return null;
      } finally {
        bootstrapPromise = null;
      }
    })();
  }

  return bootstrapPromise;
}

/**
 * Returns a fresh Supabase `Bearer` access token for calling Supabase Edge
 * Functions (`fapshi-pay`, etc.), automatically refreshing if near expiry or
 * upgrading a legacy session on the fly.
 */
export async function getSupabaseAccessToken(): Promise<string | null> {
  const session = await ensureBrowserSupabaseSession();
  return session?.access_token ?? null;
}

/**
 * Builds the URL of the `fapshi-pay` Supabase Edge Function (`initiate`,
 * `relative`, `bulk`, `bulk-quote`, `fine`, `fine-quote`, `quote`, `status`).
 */
export function getFapshiEdgeUrl(subPath?: string): string {
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const cleanSub = (subPath ?? "").replace(/^\/+/, "");
  return cleanSub ? `${base}/functions/v1/fapshi-pay/${cleanSub}` : `${base}/functions/v1/fapshi-pay`;
}
