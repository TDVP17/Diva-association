-- Add wallet-to-wallet transfer transaction types
ALTER TYPE "WalletTransactionType" ADD VALUE IF NOT EXISTS 'TRANSFER_IN';
ALTER TYPE "WalletTransactionType" ADD VALUE IF NOT EXISTS 'TRANSFER_OUT';
