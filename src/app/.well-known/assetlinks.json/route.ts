import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * Android Digital Asset Links (`/.well-known/assetlinks.json`)
 * Required by Google Play TWA (Trusted Web Activity) and Android App Links so
 * Chrome/Android opens `https://divaasso.com` full-screen with no browser bar
 * and links WebAuthn / credentials seamlessly to the native Android package.
 *
 * Set `ANDROID_SHA256_FINGERPRINTS` in Vercel env vars (comma-separated SHA-256
 * fingerprints from Google Play App Signing and/or your local upload keystore).
 */
export function GET() {
  const packageName = process.env.ANDROID_PACKAGE_NAME?.trim() || "com.divaasso.app";
  const fingerprints = (process.env.ANDROID_SHA256_FINGERPRINTS || "")
    .split(",")
    .map((fp) => fp.trim())
    .filter(Boolean);

  const body =
    fingerprints.length > 0
      ? [
          {
            relation: [
              "delegate_permission/common.handle_all_urls",
              "delegate_permission/common.get_login_creds",
            ],
            target: {
              namespace: "android_app",
              package_name: packageName,
              sha256_cert_fingerprints: fingerprints,
            },
          },
        ]
      : [];

  return NextResponse.json(body, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
