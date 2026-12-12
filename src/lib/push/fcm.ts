import crypto from "crypto";

interface ServiceAccountCreds {
  project_id: string;
  client_email: string;
  private_key: string;
}

let cachedAccessToken: { token: string; expiresAtMs: number } | null = null;

function loadFirebaseCredentials(): ServiceAccountCreds | null {
  const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as Partial<ServiceAccountCreds>;
      if (parsed.project_id && parsed.client_email && parsed.private_key) {
        return {
          project_id: parsed.project_id,
          client_email: parsed.client_email,
          private_key: parsed.private_key.replace(/\\n/g, "\n"),
        };
      }
    } catch (err) {
      console.error("[fcm] Invalid FIREBASE_SERVICE_ACCOUNT_JSON:", err);
    }
  }

  const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n").trim();

  if (projectId && clientEmail && privateKey) {
    return {
      project_id: projectId,
      client_email: clientEmail,
      private_key: privateKey,
    };
  }

  return null;
}

export function isFcmConfigured(): boolean {
  return loadFirebaseCredentials() !== null;
}

function base64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function getGoogleAccessToken(creds: ServiceAccountCreds): Promise<string | null> {
  if (cachedAccessToken && cachedAccessToken.expiresAtMs > Date.now() + 60_000) {
    return cachedAccessToken.token;
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(
    JSON.stringify({
      iss: creds.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );

  const unsigned = `${header}.${claim}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const signature = base64Url(signer.sign(creds.private_key));
  const assertion = `${unsigned}.${signature}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    cache: "no-store",
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    console.error("[fcm] OAuth2 token exchange failed:", res.status, text);
    return null;
  }

  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) return null;

  cachedAccessToken = {
    token: data.access_token,
    expiresAtMs: Date.now() + (data.expires_in ?? 3500) * 1000,
  };
  return cachedAccessToken.token;
}

export interface FcmSendResult {
  ok: boolean;
  shouldDeleteToken: boolean;
}

/**
 * Sends a native mobile push notification (iOS via APNs relay + Android) using
 * Firebase Cloud Messaging HTTP v1 API with zero extra runtime dependencies.
 */
export async function sendFcmNotification(
  deviceToken: string,
  payload: { title: string; body: string; url?: string; badgeCount?: number },
): Promise<FcmSendResult> {
  const creds = loadFirebaseCredentials();
  if (!creds) {
    return { ok: false, shouldDeleteToken: false };
  }

  const accessToken = await getGoogleAccessToken(creds);
  if (!accessToken) {
    return { ok: false, shouldDeleteToken: false };
  }

  const message = {
    message: {
      token: deviceToken,
      notification: {
        title: payload.title,
        body: payload.body,
      },
      data: {
        url: payload.url || "/dashboard",
        ...(typeof payload.badgeCount === "number"
          ? { badgeCount: String(payload.badgeCount) }
          : {}),
      },
      android: {
        priority: "HIGH",
        notification: {
          sound: "default",
          channel_id: "diva_alerts",
        },
      },
      apns: {
        headers: {
          "apns-priority": "10",
        },
        payload: {
          aps: {
            sound: "default",
            ...(typeof payload.badgeCount === "number" ? { badge: payload.badgeCount } : {}),
          },
        },
      },
    },
  };

  const res = await fetch(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(creds.project_id)}/messages:send`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(message),
      cache: "no-store",
    },
  );

  if (res.ok) {
    return { ok: true, shouldDeleteToken: false };
  }

  const errBody = await res.text().catch(() => "");
  const isDeadToken =
    res.status === 404 ||
    errBody.includes("UNREGISTERED") ||
    errBody.includes("registration-token-not-registered");

  if (!isDeadToken) {
    console.error("[fcm] delivery failed:", res.status, errBody);
  }

  return { ok: false, shouldDeleteToken: isDeadToken };
}
