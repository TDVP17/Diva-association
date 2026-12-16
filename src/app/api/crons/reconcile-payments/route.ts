import { NextResponse } from "next/server";
import { reconcilePendingPayments } from "@/lib/reconcile-pending-payments";

function isAuthorizedCron(req: Request): boolean {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret) return false;
  const authHeader = req.headers.get("authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  return token === cronSecret || req.headers.get("x-cron-secret")?.trim() === cronSecret;
}

export async function POST(req: Request) {
  if (!isAuthorizedCron(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const result = await reconcilePendingPayments({ maxAgeHours: 72 });
  return NextResponse.json({ ok: true, ...result });
}
