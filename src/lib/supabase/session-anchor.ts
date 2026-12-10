export const SESSION_ANCHOR_COOKIE = "diva-session-anchor";
export const PERSIST_COOKIE_MAX_AGE = 400 * 24 * 60 * 60; // 400 days (browser maximum persistent lifetime)

export interface SessionAnchorPayload {
  uid: string;
  role: string;
  iat: number;
}

function getSecret(): string {
  return (
    process.env.AUTH_SECRET ||
    process.env.NEXTAUTH_SECRET ||
    "diva_association_secret_token_2026"
  );
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const base64 = input.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function importHmacKey(): Promise<CryptoKey> {
  const keyBytes = new TextEncoder().encode(getSecret());
  return crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/**
 * Mints an HttpOnly HMAC-SHA256 persistent session anchor token (`Edge + Node`
 * compatible) so signed-in mobile users stay authenticated across restarts and
 * periods of inactivity until they explicitly click "Sign out".
 */
export async function createSessionAnchorToken(userId: string, role: string): Promise<string> {
  const payload: SessionAnchorPayload = {
    uid: userId,
    role,
    iat: Math.floor(Date.now() / 1000),
  };
  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
  const payloadB64 = toBase64Url(payloadBytes);
  const key = await importHmacKey();
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64));
  const sigB64 = toBase64Url(new Uint8Array(sig));
  return `${payloadB64}.${sigB64}`;
}

/**
 * Verifies a persistent session anchor cookie locally (0 DB calls, 0 network).
 */
export async function verifySessionAnchorToken(
  token: string | undefined | null,
): Promise<SessionAnchorPayload | null> {
  if (!token) return null;
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return null;

  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;

  const sigBytes = fromBase64Url(sigB64);
  if (!sigBytes) return null;

  try {
    const key = await importHmacKey();
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      sigBytes as BufferSource,
      new TextEncoder().encode(payloadB64),
    );
    if (!valid) return null;

    const payloadBytes = fromBase64Url(payloadB64);
    if (!payloadBytes) return null;
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as Partial<SessionAnchorPayload>;
    if (!parsed?.uid || typeof parsed.uid !== "string") return null;

    return {
      uid: parsed.uid,
      role: typeof parsed.role === "string" ? parsed.role : "MEMBER",
      iat: typeof parsed.iat === "number" ? parsed.iat : 0,
    };
  } catch {
    return null;
  }
}
