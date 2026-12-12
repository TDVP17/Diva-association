import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * Apple App Site Association (`/.well-known/apple-app-site-association`)
 * Required by iOS for:
 *  - `webcredentials`: native Face ID / Touch ID Passkeys on `divaasso.com`
 *  - `applinks`: Universal Links opening `https://divaasso.com/...` directly in the iOS app
 *
 * Set `APPLE_TEAM_ID` (10-character Apple Developer Team ID) in Vercel env vars
 * once your Apple Developer account is active.
 */
export function GET() {
  const teamId = process.env.APPLE_TEAM_ID?.trim();
  const bundleId = process.env.MOBILE_BUNDLE_ID?.trim() || "com.divaasso.app";
  const appIds = teamId ? [`${teamId}.${bundleId}`] : [];

  const body = {
    applinks: {
      apps: [],
      details: appIds.map((appID) => ({
        appID,
        appIDs: [appID],
        paths: [
          "/dashboard",
          "/sessions",
          "/sessions/*",
          "/join/*",
          "/pay",
          "/pay/*",
          "/contribute-for-relative",
          "/wallet",
          "/private-tontines",
          "/notifications",
          "/chat",
          "/auth/callback",
        ],
      })),
    },
    webcredentials: {
      apps: appIds,
    },
  };

  return NextResponse.json(body, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
