import { prisma } from "@/lib/prisma";

const WALLET_WITHDRAWAL_BLOCKS_ID = "wallet_withdrawal_blocks";

export interface WalletWithdrawalBlockEntry {
  blockedAt: string;
  reason: string | null;
  blockedByAdminId: string;
}

export async function getWalletWithdrawalBlocks(): Promise<
  Record<string, WalletWithdrawalBlockEntry>
> {
  try {
    const row = await prisma.associationRules.findUnique({
      where: { id: WALLET_WITHDRAWAL_BLOCKS_ID },
      select: { content: true },
    });
    if (!row?.content) return {};
    const parsed = JSON.parse(row.content) as Record<string, WalletWithdrawalBlockEntry>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed;
  } catch {
    return {};
  }
}

export async function isUserWalletWithdrawalBlocked(
  userId: string,
): Promise<WalletWithdrawalBlockEntry | null> {
  const blocks = await getWalletWithdrawalBlocks();
  return blocks[userId] ?? null;
}

export async function setUserWalletWithdrawalBlock(params: {
  userId: string;
  blocked: boolean;
  reason?: string | null;
  adminId: string;
}): Promise<Record<string, WalletWithdrawalBlockEntry>> {
  const blocks = await getWalletWithdrawalBlocks();
  if (params.blocked) {
    blocks[params.userId] = {
      blockedAt: new Date().toISOString(),
      reason: params.reason?.trim() || null,
      blockedByAdminId: params.adminId,
    };
  } else {
    delete blocks[params.userId];
  }

  await prisma.associationRules.upsert({
    where: { id: WALLET_WITHDRAWAL_BLOCKS_ID },
    create: {
      id: WALLET_WITHDRAWAL_BLOCKS_ID,
      content: JSON.stringify(blocks),
      updatedByAdminId: params.adminId,
    },
    update: {
      content: JSON.stringify(blocks),
      updatedByAdminId: params.adminId,
    },
  });

  return blocks;
}
