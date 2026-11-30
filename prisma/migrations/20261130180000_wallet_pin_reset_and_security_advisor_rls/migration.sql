-- AlterTable
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "walletPinResetStatus" TEXT DEFAULT 'NONE';
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "walletPinResetRequestedAt" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "walletPinResetApprovedAt" TIMESTAMP(3);

-- Supabase Pro Security Advisor Hardening (RLS on public tables)
ALTER TABLE "private_emergency_funds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "private_emergency_fund_contributions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notification_clicks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "loans" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "wallet_withdrawals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "wallet_transactions" ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'service_role_all' AND tablename = 'private_emergency_funds') THEN
    CREATE POLICY "service_role_all" ON "private_emergency_funds" FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'service_role_all' AND tablename = 'private_emergency_fund_contributions') THEN
    CREATE POLICY "service_role_all" ON "private_emergency_fund_contributions" FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'service_role_all' AND tablename = 'notification_clicks') THEN
    CREATE POLICY "service_role_all" ON "notification_clicks" FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'service_role_all' AND tablename = 'loans') THEN
    CREATE POLICY "service_role_all" ON "loans" FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'service_role_all' AND tablename = 'wallet_withdrawals') THEN
    CREATE POLICY "service_role_all" ON "wallet_withdrawals" FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'service_role_all' AND tablename = 'wallet_transactions') THEN
    CREATE POLICY "service_role_all" ON "wallet_transactions" FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;

