import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { runCycleFinesLifecycleSweep } from "@/lib/cycle-fines-lifecycle";
import { evaluateSixMonthStarsSweep } from "@/lib/stars";
import { maybeAutoCreditPayoutForCycle } from "@/lib/execute-wallet-payout";
import {
  getCutoffInstant,
  getCycleDateForRound,
  getSessionActiveRoundAndDueDate,
} from "@/lib/tontine-engine";

function isAuthorizedCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true;
  const header = request.headers.get("authorization");
  return header === `Bearer ${secret}`;
}

async function sweepDuePayouts(now: Date): Promise<{ triggeredCount: number }> {
  const activeSessions = await prisma.tontineSession.findMany({
    where: {
      status: "ACTIVE",
      isPaused: false,
      softDeletedAt: null,
    },
    select: {
      id: true,
      type: true,
      startDate: true,
      isPrivate: true,
      privateApprovalStatus: true,
      payouts: { select: { dueDate: true, releasedAt: true, status: true } },
      memberships: {
        where: { status: "APPROVED" },
        select: { slots: { select: { id: true } } },
      },
    },
  });

  let triggeredCount = 0;
  for (const s of activeSessions) {
    if (s.isPrivate && s.privateApprovalStatus !== "APPROVED") continue;
    const totalSlots = s.memberships.reduce((sum, m) => sum + m.slots.length, 0);
    if (totalSlots === 0 || !s.startDate) continue;

    const releasedDates = s.payouts
      .filter((p) => p.releasedAt || p.status === "CONFIRMED" || p.status === "RELEASED")
      .map((p) => p.dueDate);

    const { round } = getSessionActiveRoundAndDueDate({
      type: s.type,
      startDate: s.startDate,
      maxPosition: totalSlots,
      releasedPayoutDates: releasedDates,
      now,
    });

    for (let r = 1; r <= round; r++) {
      const rDueDate = getCycleDateForRound(s.type, s.startDate, r);
      if (now.getTime() < getCutoffInstant(rDueDate).getTime()) continue;
      const res = await maybeAutoCreditPayoutForCycle(s.id, rDueDate, now).catch(() => ({
        triggered: false,
      }));
      if (res.triggered) triggeredCount++;
    }
  }
  return { triggeredCount };
}

export async function GET(request: Request) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const now = new Date();
  const payouts = await sweepDuePayouts(now).catch(() => ({ triggeredCount: 0 }));
  const summary = await runCycleFinesLifecycleSweep({ now });
  const stars = await evaluateSixMonthStarsSweep().catch(() => null);
  return NextResponse.json({ ok: true, payouts, ...summary, stars });
}

export async function POST(request: Request) {
  return GET(request);
}
