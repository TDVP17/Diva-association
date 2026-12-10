import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSupabaseAuthClient } from "@/lib/supabase-auth";
import { setServerSupabaseCookies } from "@/lib/supabase/auth-cookies";

/**
 * Mirrors an active browser Supabase Auth session onto first-party HTTP
 * `Set-Cookie` headers (`sb-access-token`, `sb-refresh-token`, and the
 * `HttpOnly` 400-day `diva-session-anchor` cookie) so mobile browsers never
 * lose authentication due to client-side cookie eviction or token rotation.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      accessToken?: string;
      refreshToken?: string;
    };

    const accessToken = body.accessToken?.trim();
    const refreshToken = body.refreshToken?.trim() ?? "";

    if (!accessToken) {
      return NextResponse.json({ ok: false, error: "missing_token" }, { status: 400 });
    }

    const supabase = getSupabaseAuthClient();
    const { data, error } = await supabase.auth.getUser(accessToken);
    if (error || !data?.user) {
      return NextResponse.json({ ok: false, error: "invalid_token" }, { status: 401 });
    }

    const emailLower = data.user.email?.trim().toLowerCase();
    const dbUser = await prisma.user.findFirst({
      where: {
        OR: [
          { authUserId: data.user.id },
          ...(emailLower ? [{ email: { equals: emailLower, mode: "insensitive" as const } }] : []),
        ],
      },
      select: { id: true, role: true, isBanned: true },
    });

    if (!dbUser || dbUser.isBanned) {
      return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 403 });
    }

    await setServerSupabaseCookies(accessToken, refreshToken, {
      userId: dbUser.id,
      role: dbUser.role,
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[sync-session] error:", err);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
