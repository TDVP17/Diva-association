import { NextResponse, type NextRequest } from "next/server";
import { ADMIN_PATH_PREFIX, PROTECTED_PATH_PREFIXES, isAdminRole } from "@/lib/constants";
import {
  PERSIST_COOKIE_MAX_AGE,
  SESSION_ANCHOR_COOKIE,
  verifySessionAnchorToken,
} from "@/lib/supabase/session-anchor";

const SB_ACCESS_COOKIE = "sb-access-token";
const SB_REFRESH_COOKIE = "sb-refresh-token";

function matchesPrefix(pathname: string, prefixes: readonly string[]) {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

interface DecodedSupabaseClaims {
  sub?: string;
  exp?: number;
  app_metadata?: {
    role?: string;
    is_banned?: boolean;
  };
}

/**
 * Lightweight local JWT payload inspection (0 network calls, 0 DB calls) for
 * fast route-level redirects in Next.js 16 `proxy.ts`. Full cryptographic
 * verification and DB `isBanned` checks happen in `auth()` inside layouts.
 */
function decodeJwtPayload(token: string): DecodedSupabaseClaims | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const json = atob(padded);
    return JSON.parse(json) as DecodedSupabaseClaims;
  } catch {
    return null;
  }
}

async function tryRefreshSupabaseTokens(
  refreshToken: string,
): Promise<{ access_token: string; refresh_token: string } | null> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, "");
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) return null;

  try {
    const res = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: {
        apikey: anonKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ refresh_token: refreshToken }),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
    };
    if (!json?.access_token) return null;
    return {
      access_token: json.access_token,
      refresh_token: json.refresh_token || refreshToken,
    };
  } catch {
    return null;
  }
}

export default async function proxy(req: NextRequest) {
  const { nextUrl, cookies } = req;
  const path = nextUrl.pathname;

  // Never intercept OAuth callback route
  if (path.startsWith("/auth/callback")) {
    return NextResponse.next();
  }

  let sbAccess = cookies.get(SB_ACCESS_COOKIE)?.value;
  let sbRefresh = cookies.get(SB_REFRESH_COOKIE)?.value;
  const anchorRaw = cookies.get(SESSION_ANCHOR_COOKIE)?.value;
  const anchorPayload = anchorRaw ? await verifySessionAnchorToken(anchorRaw) : null;

  const hasLegacyCookie =
    cookies.has("authjs.session-token") ||
    cookies.has("__Secure-authjs.session-token") ||
    cookies.has("next-auth.session-token") ||
    cookies.has("__Secure-next-auth.session-token");

  let claims = sbAccess ? decodeJwtPayload(sbAccess) : null;
  let isBannedClaim = Boolean(claims?.app_metadata?.is_banned);
  const nowSec = Math.floor(Date.now() / 1000);
  // Refresh proactively if expired or within 2 minutes of expiry so Server
  // Components receive valid tokens and NEVER consume single-use refresh tokens
  // during render (where cookies cannot be mutated).
  let hasValidAccess = Boolean(claims?.sub && !isBannedClaim && (!claims.exp || claims.exp > nowSec + 120));

  let refreshedPair: { access_token: string; refresh_token: string } | null = null;
  const isExplicitSignOut = path === "/login" && nextUrl.searchParams.get("signedOut") === "1";

  if (!hasValidAccess && !isBannedClaim && sbRefresh && !isExplicitSignOut) {
    refreshedPair = await tryRefreshSupabaseTokens(sbRefresh);
    if (refreshedPair) {
      sbAccess = refreshedPair.access_token;
      sbRefresh = refreshedPair.refresh_token;
      claims = decodeJwtPayload(sbAccess);
      isBannedClaim = Boolean(claims?.app_metadata?.is_banned);
      hasValidAccess = Boolean(claims?.sub && !isBannedClaim && (!claims.exp || claims.exp > nowSec));
    }
  }

  const hasStrictlyValidAccess = Boolean(
    claims?.sub && !isBannedClaim && (!claims.exp || claims.exp > nowSec),
  );
  const hasSupabaseSession = Boolean(hasStrictlyValidAccess || sbRefresh);
  const isAuthenticated = Boolean(hasSupabaseSession || anchorPayload || hasLegacyCookie);
  const role = claims?.app_metadata?.role ?? anchorPayload?.role ?? null;

  const bypassLoginAutoRedirect =
    nextUrl.searchParams.has("signedOut") ||
    nextUrl.searchParams.has("expired") ||
    nextUrl.searchParams.has("authRequired") ||
    nextUrl.searchParams.has("error");

  const isProd = process.env.NODE_ENV === "production";

  const applySessionCookies = (res: NextResponse): NextResponse => {
    if (refreshedPair) {
      res.cookies.set(SB_ACCESS_COOKIE, refreshedPair.access_token, {
        httpOnly: false,
        sameSite: "lax",
        secure: isProd,
        path: "/",
        maxAge: PERSIST_COOKIE_MAX_AGE,
      });
      res.cookies.set(SB_REFRESH_COOKIE, refreshedPair.refresh_token, {
        httpOnly: false,
        sameSite: "lax",
        secure: isProd,
        path: "/",
        maxAge: PERSIST_COOKIE_MAX_AGE,
      });
    }
    // Slide forward the HttpOnly persistent anchor cookie on active visits so
    // the browser never forgets a signed-in user unless they sign out.
    if (anchorRaw && anchorPayload && !isExplicitSignOut) {
      res.cookies.set(SESSION_ANCHOR_COOKIE, anchorRaw, {
        httpOnly: true,
        sameSite: "lax",
        secure: isProd,
        path: "/",
        maxAge: PERSIST_COOKIE_MAX_AGE,
      });
    }
    return res;
  };

  // Redirect already-signed-in users away from /login or / directly to their home area
  if ((hasStrictlyValidAccess || anchorPayload) && !bypassLoginAutoRedirect && (path === "/login" || path === "/")) {
    const rawCallback = path === "/login" ? nextUrl.searchParams.get("callbackUrl") : null;
    if (rawCallback && rawCallback.startsWith("/") && !rawCallback.startsWith("//") && !rawCallback.startsWith("/login")) {
      return applySessionCookies(NextResponse.redirect(new URL(rawCallback, nextUrl)));
    }
    const target = isAdminRole(role) ? "/admin" : "/dashboard";
    return applySessionCookies(NextResponse.redirect(new URL(target, nextUrl)));
  }

  // Marketing posters are strictly reserved for administrators
  if (path.startsWith("/posters")) {
    if (!isAuthenticated) {
      return NextResponse.redirect(new URL("/login", nextUrl));
    }
    if (role && !isAdminRole(role)) {
      return applySessionCookies(NextResponse.redirect(new URL("/dashboard", nextUrl)));
    }
  }

  if (!matchesPrefix(path, PROTECTED_PATH_PREFIXES)) {
    const res = NextResponse.next();
    return applySessionCookies(res);
  }

  if (!isAuthenticated) {
    const loginUrl = new URL("/login", nextUrl);
    const fullTarget = `${path}${nextUrl.search}`;
    loginUrl.searchParams.set("callbackUrl", fullTarget);
    if (path.startsWith("/pay") || path.startsWith("/contribute-for-relative")) {
      loginUrl.searchParams.set("authRequired", "1");
    }
    return NextResponse.redirect(loginUrl);
  }

  if (path.startsWith(ADMIN_PATH_PREFIX) && role && !isAdminRole(role)) {
    return applySessionCookies(NextResponse.redirect(new URL("/dashboard", nextUrl)));
  }

  // Forward refreshed cookies inside the incoming request headers so Server Components
  // reading `cookies()` during this same render pass see the new access token immediately.
  if (refreshedPair) {
    req.cookies.set(SB_ACCESS_COOKIE, refreshedPair.access_token);
    req.cookies.set(SB_REFRESH_COOKIE, refreshedPair.refresh_token);
    const requestHeaders = new Headers(req.headers);
    requestHeaders.set(
      "cookie",
      req.cookies
        .getAll()
        .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
        .join("; "),
    );
    return applySessionCookies(
      NextResponse.next({
        request: { headers: requestHeaders },
      }),
    );
  }

  return applySessionCookies(NextResponse.next());
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/|\\.well-known/).*)"],
};
