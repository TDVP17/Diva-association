import webpush from "web-push";
import { prisma } from "@/lib/prisma";
import { isFcmConfigured, sendFcmNotification } from "@/lib/push/fcm";

let configured = false;

function ensureWebPushConfigured(): boolean {
  if (configured) return true;
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) {
    return false;
  }
  webpush.setVapidDetails(subject, publicKey, privateKey);
  configured = true;
  return true;
}

export interface PushPayload {
  title: string;
  body: string;
  /** Client-side navigation target on tap — same convention as Notification.actionUrl. */
  url?: string;
  /** Current unread count at send time, so the service worker / APNs can set the app badge directly. */
  badgeCount?: number;
}

function extractNativeFcmToken(endpoint: string): string | null {
  if (!endpoint.startsWith("fcm:")) return null;
  const parts = endpoint.split(":");
  if (parts.length < 3) return null;
  return parts.slice(2).join(":") || null;
}

/**
 * Sends one push message to every device this user has subscribed on:
 *  - Web Push (PWA / desktop browsers) via VAPID
 *  - Native iOS (APNs) & Android push via Firebase Cloud Messaging HTTP v1
 *
 * Best-effort per subscription: dead/expired subscriptions (410/404 or FCM
 * UNREGISTERED) are automatically deleted. Never throws.
 */
export async function sendPushToUser(
  userId: string,
  payload: PushPayload,
): Promise<{ sent: number; failed: number }> {
  const webPushReady = ensureWebPushConfigured();
  const fcmReady = isFcmConfigured();
  if (!webPushReady && !fcmReady) return { sent: 0, failed: 0 };

  const subscriptions = await prisma.pushSubscription.findMany({ where: { userId } });
  if (subscriptions.length === 0) return { sent: 0, failed: 0 };

  let sent = 0;
  let failed = 0;
  const body = JSON.stringify(payload);

  await Promise.all(
    subscriptions.map(async (sub) => {
      const fcmToken = extractNativeFcmToken(sub.endpoint);
      if (fcmToken) {
        if (!fcmReady) return;
        try {
          const res = await sendFcmNotification(fcmToken, payload);
          if (res.ok) {
            sent++;
          } else {
            failed++;
            if (res.shouldDeleteToken) {
              await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
            }
          }
        } catch (err) {
          failed++;
          console.error(`[push/fcm] delivery failed for subscription ${sub.id}:`, err);
        }
        return;
      }

      if (!webPushReady) return;
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          body,
        );
        sent++;
      } catch (err) {
        failed++;
        const statusCode = (err as { statusCode?: number }).statusCode;
        if (statusCode === 404 || statusCode === 410) {
          await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
        } else {
          console.error(`[push] delivery failed for subscription ${sub.id}:`, err);
        }
      }
    }),
  );

  return { sent, failed };
}
