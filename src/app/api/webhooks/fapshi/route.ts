import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { settlePendingFapshiDeposit } from "@/lib/wallet-reconcile";
import { processFapshiTransaction } from "@/lib/process-fapshi-transaction";
import { settleOrRefundFapshiWithdrawal } from "@/lib/wallet-withdrawal-reconcile";

/**
 * Fapshi Webhook receiver.
 * Triggered automatically by Fapshi upon payment or payout completion (SUCCESSFUL / FAILED / EXPIRED).
 * Handles withdrawals (disbursements), wallet topups, contributions, bulk payments, fines, and loan repayments.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ error: "Empty payload" }, { status: 400 });
    }

    const externalId = (body.externalId || body.external_id)?.toString()?.trim() || "";
    const transId = (body.transId || body.trans_id || externalId)?.toString()?.trim();
    if (!transId && !externalId) {
      return NextResponse.json({ ok: false, error: "Missing transId" }, { status: 400 });
    }

    // 1. Check if it's a Fapshi Disbursement withdrawal
    if (externalId.startsWith("wdr-") || (transId && transId.startsWith("wdr-"))) {
      const result = await settleOrRefundFapshiWithdrawal({ transId, externalId });
      return NextResponse.json({ ok: true, type: "withdrawal", result });
    }
    if (transId) {
      const withdrawalMatch = await prisma.walletWithdrawal.findFirst({
        where: { fapshiTransId: transId },
        select: { id: true },
      });
      if (withdrawalMatch) {
        const result = await settleOrRefundFapshiWithdrawal({
          withdrawalId: withdrawalMatch.id,
          transId,
        });
        return NextResponse.json({ ok: true, type: "withdrawal", result });
      }
    }

    // 2. Check if it's a wallet deposit transaction
    const walletTx = await prisma.walletTransaction.findFirst({
      where: { fapshiTxRef: transId },
      select: { id: true },
    });

    if (walletTx) {
      const result = await settlePendingFapshiDeposit(transId);
      return NextResponse.json({ ok: true, type: "wallet", result });
    }

    // 3. Otherwise process contribution, fine, or bulk payment
    const origin = process.env.NEXTAUTH_URL || "https://divaasso.com";
    const result = await processFapshiTransaction(transId, origin);
    return NextResponse.json({ ok: true, type: "transaction", result });
  } catch (err) {
    console.error("[webhooks/fapshi POST] error:", err);
    return NextResponse.json({ error: "Internal webhook error" }, { status: 500 });
  }
}
