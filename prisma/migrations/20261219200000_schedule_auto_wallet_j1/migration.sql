-- Schedule hourly J-1 auto-wallet sweep from 08:00 to 23:00 Cameroon time (07:00-22:00 UTC)
-- so any member holding wallet funds (> 0) the day before due date is automatically debited
-- (or notified if balance is insufficient) even if they topped up after 08:00 WAT.

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN SELECT jobid FROM cron.job WHERE jobname = 'tontine-auto-wallet-j1' LOOP
    PERFORM cron.unschedule(r.jobid);
  END LOOP;
END;
$$;

SELECT cron.schedule(
  'tontine-auto-wallet-j1',
  '0 7-22 * * *',
  $$SELECT private.invoke_tontine_cron('auto-wallet')$$
);
