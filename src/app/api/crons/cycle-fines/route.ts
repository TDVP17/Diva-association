import { NextResponse } from "next/server";
import { runCycleFinesLifecycleSweep } from "@/lib/cycle-fines-lifecycle";
import { evaluateSixMonthStarsSweep } from "@/lib/stars";

function isAuthorizedCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true;
  const header = request.headers.get("authorization");
  return header === `Bearer ${secret}`;
}

export async function GET(request: Request) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const summary = await runCycleFinesLifecycleSweep();
  const stars = await evaluateSixMonthStarsSweep().catch(() => null);
  return NextResponse.json({ ok: true, ...summary, stars });
}

export async function POST(request: Request) {
  return GET(request);
}
