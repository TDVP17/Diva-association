"use client";

import { Capacitor } from "@capacitor/core";
import type { BiometryType } from "@capgo/capacitor-native-biometric";

export type NativePlatform = "ios" | "android" | "web";

/**
 * True only when running inside the compiled Capacitor iOS or Android app
 * (false on Safari, Chrome, and installed web PWAs).
 */
export function isNativeApp(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function getNativePlatform(): NativePlatform {
  if (!isNativeApp()) return "web";
  const p = Capacitor.getPlatform();
  if (p === "ios" || p === "android") return p;
  return "web";
}

let socialLoginInitialized = false;

async function ensureSocialLoginInitialized() {
  const { SocialLogin } = await import("@capgo/capacitor-social-login");
  if (socialLoginInitialized) return SocialLogin;

  const webClientId = process.env.NEXT_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim();
  const iOSClientId = process.env.NEXT_PUBLIC_GOOGLE_IOS_CLIENT_ID?.trim();
  const appleClientId =
    process.env.NEXT_PUBLIC_APPLE_CLIENT_ID?.trim() || "com.divaasso.web";

  await SocialLogin.initialize({
    google: {
      ...(webClientId ? { webClientId } : {}),
      ...(iOSClientId ? { iOSClientId } : {}),
      ...(webClientId ? { iOSServerClientId: webClientId } : {}),
      mode: "online",
    },
    apple: {
      clientId: appleClientId,
      redirectUrl: "https://divaasso.com/auth/callback",
    },
  });

  socialLoginInitialized = true;
  return SocialLogin;
}

async function generateNoncePair(): Promise<{ rawNonce: string; hashedNonce: string }> {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const rawNonce = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawNonce));
  const hashedNonce = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return { rawNonce, hashedNonce };
}

/**
 * Runs native Google Sign-In inside the Capacitor iOS/Android shell (bypasses
 * Google's `disallowed_useragent` WebView block) and returns an OIDC `idToken`
 * ready for `supabase.auth.signInWithIdToken({ provider: "google", token })`.
 */
export async function nativeGoogleSignIn(): Promise<{
  idToken: string;
  cancelled?: boolean;
} | null> {
  if (!isNativeApp()) return null;
  try {
    const SocialLogin = await ensureSocialLoginInitialized();
    const res = await SocialLogin.login({
      provider: "google",
      options: {
        scopes: ["email", "profile"],
      },
    });
    if (res.result.responseType === "online" && res.result.idToken) {
      return { idToken: res.result.idToken };
    }
    return null;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === "USER_CANCELLED") {
      return { idToken: "", cancelled: true };
    }
    throw err;
  }
}

/**
 * Runs native Sign in with Apple inside the Capacitor iOS (or Android) shell
 * and returns the identity token plus the raw nonce required by Supabase.
 */
export async function nativeAppleSignIn(): Promise<{
  idToken: string;
  rawNonce: string;
  cancelled?: boolean;
} | null> {
  if (!isNativeApp()) return null;
  try {
    const SocialLogin = await ensureSocialLoginInitialized();
    const { rawNonce, hashedNonce } = await generateNoncePair();
    const res = await SocialLogin.login({
      provider: "apple",
      options: {
        scopes: ["email", "name"],
        nonce: hashedNonce,
      },
    });
    if (res.result.idToken) {
      return { idToken: res.result.idToken, rawNonce };
    }
    return null;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === "USER_CANCELLED") {
      return { idToken: "", rawNonce: "", cancelled: true };
    }
    throw err;
  }
}

export async function checkNativeBiometric(): Promise<{
  available: boolean;
  type: "face_id" | "touch_id" | "fingerprint";
}> {
  if (!isNativeApp()) {
    return { available: false, type: "fingerprint" };
  }
  try {
    const { NativeBiometric, BiometryType: BT } = await import(
      "@capgo/capacitor-native-biometric"
    );
    const res = await NativeBiometric.isAvailable({ useFallback: true });
    let type: "face_id" | "touch_id" | "fingerprint" = "fingerprint";
    const bt: BiometryType = res.biometryType;
    if (bt === BT.FACE_ID || bt === BT.FACE_AUTHENTICATION) {
      type = "face_id";
    } else if (bt === BT.TOUCH_ID) {
      type = "touch_id";
    }
    return { available: Boolean(res.isAvailable), type };
  } catch {
    return { available: false, type: "fingerprint" };
  }
}

export async function verifyNativeBiometric(
  reason = "Déverrouiller votre espace DIVA Asso",
): Promise<{ success: boolean; error?: string }> {
  if (!isNativeApp()) {
    return { success: false, error: "Not running in native app." };
  }
  try {
    const { NativeBiometric } = await import("@capgo/capacitor-native-biometric");
    await NativeBiometric.verifyIdentity({
      reason,
      title: "DIVA Asso",
      subtitle: reason,
      useFallback: true,
    });
    return { success: true };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { success: false, error: msg || "Authentification biométrique annulée." };
  }
}

let nativePushRegistered = false;

/**
 * Registers the native iOS (APNs) / Android (FCM) push listener once per app
 * launch, posts the token to `/api/push/subscribe`, and routes notification taps.
 */
export async function setupNativePushNotifications(
  onNavigate?: (url: string) => void,
): Promise<boolean> {
  if (!isNativeApp() || nativePushRegistered) return false;
  const platform = getNativePlatform();
  if (platform !== "ios" && platform !== "android") return false;

  try {
    const { PushNotifications } = await import("@capacitor/push-notifications");

    const perm = await PushNotifications.checkPermissions();
    let receive = perm.receive;
    if (receive === "prompt" || receive === "prompt-with-rationale") {
      const requested = await PushNotifications.requestPermissions();
      receive = requested.receive;
    }
    if (receive !== "granted") {
      return false;
    }

    nativePushRegistered = true;

    await PushNotifications.addListener("registration", async (token) => {
      if (!token?.value) return;
      try {
        await fetch("/api/push/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            nativeToken: token.value,
            platform,
          }),
        });
      } catch (err) {
        console.warn("[native-push] failed to persist token:", err);
      }
    });

    await PushNotifications.addListener("registrationError", (err) => {
      console.warn("[native-push] registration error:", err);
    });

    await PushNotifications.addListener("pushNotificationActionPerformed", (action) => {
      const targetUrl = action.notification?.data?.url;
      if (typeof targetUrl === "string" && targetUrl.startsWith("/") && onNavigate) {
        onNavigate(targetUrl);
      }
    });

    if (platform === "android") {
      await PushNotifications.createChannel({
        id: "diva_alerts",
        name: "Alertes DIVA Asso",
        description: "Notifications de cotisations, tours et portefeuille",
        importance: 5,
        visibility: 1,
        sound: "default",
        vibration: true,
      }).catch(() => {});
    }

    await PushNotifications.register();
    return true;
  } catch (err) {
    console.warn("[native-push] setup failed:", err);
    return false;
  }
}
