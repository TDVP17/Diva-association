import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";

const webPushSchema = z.object({
  endpoint: z.string().min(1),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
});

const nativePushSchema = z.object({
  nativeToken: z.string().min(10),
  platform: z.enum(["ios", "android"]),
});

const bodySchema = z.union([webPushSchema, nativePushSchema]);

/**
 * Upserts by endpoint (unique) rather than by userId — supports both Web Push
 * subscriptions and native Capacitor mobile tokens (`fcm:<platform>:<token>`).
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const record =
    "nativeToken" in parsed.data
      ? {
          endpoint: `fcm:${parsed.data.platform}:${parsed.data.nativeToken}`,
          p256dh: "native-fcm",
          auth: parsed.data.platform,
        }
      : {
          endpoint: parsed.data.endpoint,
          p256dh: parsed.data.keys.p256dh,
          auth: parsed.data.keys.auth,
        };

  try {
    await prisma.pushSubscription.upsert({
      where: { endpoint: record.endpoint },
      create: {
        userId: session.user.id,
        endpoint: record.endpoint,
        p256dh: record.p256dh,
        auth: record.auth,
        userAgent: request.headers.get("user-agent") ?? undefined,
      },
      update: {
        userId: session.user.id,
        p256dh: record.p256dh,
        auth: record.auth,
        userAgent: request.headers.get("user-agent") ?? undefined,
      },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[push/subscribe] unexpected error:", err);
    return NextResponse.json({ error: "Could not save push subscription" }, { status: 500 });
  }
}
