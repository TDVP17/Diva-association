import { NextResponse } from "next/server";
import { runAutoWalletContributionsSweep } from "@/lib/auto-wallet-contribution";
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

  const url = new URL(request.url);
  const force = url.searchParams.get("force") === "true";

  // Automatically sweeps every active session whose due date is tomorrow (J-1 >= 08:00 Cameroon time)
  const result = await runAutoWalletContributionsSweep({ force });
  const cycleFines = await runCycleFinesLifecycleSweep().catch((err) => {
    console.error("[crons/auto-wallet-contributions] cycleFines sweep error:", err);
    return null;
  });
  const stars = await evaluateSixMonthStarsSweep().catch(() => null);

  return NextResponse.json({ ok: true, ...result, cycleFines, stars });
}

export async function POST(request: Request) {
  return GET(request);
}
