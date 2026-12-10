import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { getContributionTotal } from "@/lib/tontine-engine";
import { resolveDueDateForSlot } from "@/lib/initiate-slot-payment";
import { assertPriorCyclePaidOut } from "@/lib/round-robin-lock";

const TONTINE_LABELS: Record<string, string> = {
  HEBDO_SUNDAY: "Weekly Tontine",
  MONTHLY_28: "Monthly Tontine (28th)",
  MONTHLY_25: "Monthly Tontine (25th)",
};

// Lists a member's active contribution memberships for the relative payment flow.
// Strictly requires an authenticated user session.
export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json(
      { error: "Veuillez vous connecter ou vous inscrire pour cotiser pour un proche." },
      { status: 401 },
    );
  }

  const { code: rawCode } = await params;
  const code = rawCode.trim().toUpperCase();

  const user = await prisma.user.findUnique({ where: { memberCode: code }, select: { id: true } });
  if (!user) {
    return NextResponse.json({ error: "No member found with this code" }, { status: 404 });
  }

  const memberships = await prisma.membership.findMany({
    where: {
      userId: user.id,
      status: "APPROVED",
      tontineSession: {
        status: { in: ["ACTIVE", "DRAWING"] },
        softDeletedAt: null,
        OR: [
          { isPrivate: false },
          { isPrivate: true, privateApprovalStatus: "APPROVED" },
        ],
      },
    },
    include: {
      tontineSession: true,
      slots: { where: { officialPosition: { not: null } } },
    },
  });

  const rows = [];
  for (const m of memberships) {
    if (m.tontineSession.isPaused) continue;
    const { amount, fee } = getContributionTotal({
      amount: Number(m.tontineSession.amount),
      fee: Number(m.tontineSession.fee),
    });

    for (const slot of m.slots) {
      if (!m.tontineSession.isPrivate && slot.ballDrawn === null) continue;
      const dueDate = await resolveDueDateForSlot(slot.id, m.tontineSession);
      const contribution = await prisma.contribution.findUnique({
        where: { membershipSlotId_dueDate: { membershipSlotId: slot.id, dueDate } },
        select: { status: true },
      });
      // Do not expose already paid slots or their receipts to relatives,
      // and do not expose next-cycle slots locked awaiting prior payout.
      if (contribution?.status === "PAID") {
        continue;
      }
      const lockCheck = await assertPriorCyclePaidOut(
        m.tontineSession.id,
        m.tontineSession.type,
        dueDate,
        m.tontineSession.startDate,
      );
      if (!lockCheck.ok) {
        continue;
      }
      rows.push({
        slotId: slot.id,
        beneficiaryName: slot.beneficiaryName,
        tontineSessionId: m.tontineSession.id,
        tontineSessionTitle:
          m.tontineSession.title || TONTINE_LABELS[m.tontineSession.type] || m.tontineSession.type,
        isPrivate: Boolean(m.tontineSession.isPrivate),
        amount: amount + fee,
        alreadyPaid: false,
        receiptUrl: null,
      });
    }
  }

  return NextResponse.json({ memberCode: code, slots: rows });
}
