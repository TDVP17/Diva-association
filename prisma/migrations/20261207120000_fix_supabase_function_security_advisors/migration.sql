-- Fix Supabase Security Advisor function warnings:
-- 1. Lock search_path on mutable SECURITY DEFINER / trigger functions
-- 2. Revoke direct authenticated RPC execution on unused public SECURITY DEFINER helpers

ALTER FUNCTION public.prevent_audit_log_mutation() SET search_path = '';
ALTER FUNCTION private.run_daily_cleanup() SET search_path = '';

REVOKE ALL ON FUNCTION public.lookup_member_by_code(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_support_admins() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_session_roster_names(text) FROM PUBLIC, anon, authenticated;
