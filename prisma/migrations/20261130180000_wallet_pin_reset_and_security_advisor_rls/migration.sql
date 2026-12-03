-- AlterTable
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "walletPinResetStatus" TEXT DEFAULT 'NONE';
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "walletPinResetRequestedAt" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "walletPinResetApprovedAt" TIMESTAMP(3);

-- Supabase Pro Security Advisor Hardening (RLS + least-privilege on remaining public tables)
REVOKE ALL ON TABLE
  public.private_emergency_funds,
  public.private_emergency_fund_contributions,
  public.notification_clicks,
  public.loans,
  public.wallet_withdrawals,
  public.wallet_transactions
FROM PUBLIC, anon;

REVOKE ALL ON TABLE
  public.private_emergency_funds,
  public.private_emergency_fund_contributions,
  public.notification_clicks,
  public.loans,
  public.wallet_withdrawals,
  public.wallet_transactions
FROM authenticated;

GRANT SELECT ON TABLE
  public.private_emergency_funds,
  public.private_emergency_fund_contributions,
  public.notification_clicks,
  public.loans,
  public.wallet_withdrawals,
  public.wallet_transactions
TO authenticated;

ALTER TABLE public.private_emergency_funds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.private_emergency_fund_contributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_clicks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;

-- notification_clicks: admin-only read access
DROP POLICY IF EXISTS "service_role_all" ON public.notification_clicks;
DROP POLICY IF EXISTS notification_clicks_select_admin ON public.notification_clicks;
CREATE POLICY notification_clicks_select_admin ON public.notification_clicks
  FOR SELECT TO authenticated
  USING ((SELECT private.is_admin()));

-- loans: own loans or admin
DROP POLICY IF EXISTS "service_role_all" ON public.loans;
DROP POLICY IF EXISTS loans_select_own_or_admin ON public.loans;
CREATE POLICY loans_select_own_or_admin ON public.loans
  FOR SELECT TO authenticated
  USING (
    "userId" = (SELECT private.current_app_user_id())
    OR (SELECT private.is_admin())
  );

-- wallet_withdrawals: own withdrawals or admin
DROP POLICY IF EXISTS "service_role_all" ON public.wallet_withdrawals;
DROP POLICY IF EXISTS wallet_withdrawals_select_own_or_admin ON public.wallet_withdrawals;
CREATE POLICY wallet_withdrawals_select_own_or_admin ON public.wallet_withdrawals
  FOR SELECT TO authenticated
  USING (
    "userId" = (SELECT private.current_app_user_id())
    OR (SELECT private.is_admin())
  );

-- wallet_transactions: own wallet transactions or admin
DROP POLICY IF EXISTS "service_role_all" ON public.wallet_transactions;
DROP POLICY IF EXISTS wallet_transactions_select_own_or_admin ON public.wallet_transactions;
CREATE POLICY wallet_transactions_select_own_or_admin ON public.wallet_transactions
  FOR SELECT TO authenticated
  USING (
    "userId" = (SELECT private.current_app_user_id())
    OR (SELECT private.is_admin())
  );

-- private_emergency_funds: members/creator of the private session or admin
DROP POLICY IF EXISTS "service_role_all" ON public.private_emergency_funds;
DROP POLICY IF EXISTS private_emergency_funds_select_member_or_admin ON public.private_emergency_funds;
CREATE POLICY private_emergency_funds_select_member_or_admin ON public.private_emergency_funds
  FOR SELECT TO authenticated
  USING (
    (SELECT private.is_admin())
    OR EXISTS (
      SELECT 1
      FROM public.tontine_sessions ts
      WHERE ts.id = private_emergency_funds."tontineSessionId"
        AND (
          ts."creatorId" = (SELECT private.current_app_user_id())
          OR EXISTS (
            SELECT 1
            FROM public.memberships m
            WHERE m."tontineSessionId" = ts.id
              AND m."userId" = (SELECT private.current_app_user_id())
              AND m.status = 'APPROVED'
          )
        )
    )
  );

-- private_emergency_fund_contributions: own contributions, private session creator, or admin
DROP POLICY IF EXISTS "service_role_all" ON public.private_emergency_fund_contributions;
DROP POLICY IF EXISTS private_emergency_fund_contributions_select_own_or_creator_or_admin ON public.private_emergency_fund_contributions;
CREATE POLICY private_emergency_fund_contributions_select_own_or_creator_or_admin ON public.private_emergency_fund_contributions
  FOR SELECT TO authenticated
  USING (
    "userId" = (SELECT private.current_app_user_id())
    OR (SELECT private.is_admin())
    OR EXISTS (
      SELECT 1
      FROM public.private_emergency_funds pef
      JOIN public.tontine_sessions ts ON ts.id = pef."tontineSessionId"
      WHERE pef.id = private_emergency_fund_contributions."fundId"
        AND ts."creatorId" = (SELECT private.current_app_user_id())
    )
  );
