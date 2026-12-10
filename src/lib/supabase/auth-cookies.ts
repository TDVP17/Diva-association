import { cookies } from "next/headers";
import {
  PERSIST_COOKIE_MAX_AGE,
  SESSION_ANCHOR_COOKIE,
  createSessionAnchorToken,
} from "@/lib/supabase/session-anchor";

export const SB_ACCESS_COOKIE = "sb-access-token";
export const SB_REFRESH_COOKIE = "sb-refresh-token";

/**
 * Writes the Supabase Auth `access_token` and `refresh_token` cookies plus the
 * HttpOnly persistent session anchor (`diva-session-anchor`, 400 days) from a
 * Server Action or Route Handler.
 *
 * First-party `Set-Cookie` headers with `maxAge: 400 days` survive iOS/Android
 * Safari 7-day JS cookie eviction so logged-in mobile users stay signed in until
 * they explicitly click "Sign out".
 */
export async function setServerSupabaseCookies(
  accessToken: string,
  refreshToken: string,
  anchor?: { userId: string; role: string },
) {
  const cookieStore = await cookies();
  const isProd = process.env.NODE_ENV === "production";

  cookieStore.set(SB_ACCESS_COOKIE, accessToken, {
    httpOnly: false,
    sameSite: "lax",
    secure: isProd,
    path: "/",
    maxAge: PERSIST_COOKIE_MAX_AGE,
  });

  if (refreshToken) {
    cookieStore.set(SB_REFRESH_COOKIE, refreshToken, {
      httpOnly: false,
      sameSite: "lax",
      secure: isProd,
      path: "/",
      maxAge: PERSIST_COOKIE_MAX_AGE,
    });
  }

  if (anchor?.userId) {
    const anchorToken = await createSessionAnchorToken(anchor.userId, anchor.role);
    cookieStore.set(SESSION_ANCHOR_COOKIE, anchorToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: isProd,
      path: "/",
      maxAge: PERSIST_COOKIE_MAX_AGE,
    });
  }
}

/**
 * Clears Supabase Auth cookies, the persistent HttpOnly session anchor, AND any
 * legacy NextAuth session cookies so an explicit sign-out logs out cleanly.
 */
export async function clearServerAuthCookies() {
  const cookieStore = await cookies();
  const namesToClear = [
    SB_ACCESS_COOKIE,
    SB_REFRESH_COOKIE,
    SESSION_ANCHOR_COOKIE,
    "authjs.session-token",
    "__Secure-authjs.session-token",
    "next-auth.session-token",
    "__Secure-next-auth.session-token",
  ];
  for (const name of namesToClear) {
    try {
      cookieStore.delete(name);
    } catch {
      // Ignore if cookie not present or called outside mutable context
    }
  }
}
