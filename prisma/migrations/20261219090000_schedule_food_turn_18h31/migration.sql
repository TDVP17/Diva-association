-- Reschedule tontine-food-turn from 17:30 UTC (18:30 WAT) to 17:31 UTC (18:31 WAT)
-- so cutoffPassed (now >= 18:31:00 WAT) is strictly true when partial payouts run.

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN SELECT jobid FROM cron.job WHERE jobname = 'tontine-food-turn' LOOP
    PERFORM cron.unschedule(r.jobid);
  END LOOP;
END;
$$;

SELECT cron.schedule(
  'tontine-food-turn',
  '31 17 * * *',
  $$SELECT private.invoke_tontine_cron('food-turn')$$
);
