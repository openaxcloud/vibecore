-- Only an EMPTY bench can remove this schema; preserve all recorded outcomes on rollback.
BEGIN;
DO $$ BEGIN
  IF current_setting('vibecore.synthetic_daily_bench', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'SYNTHETIC_DAILY_BENCH_REQUIRED';
  END IF;
END $$;
LOCK TABLE "DatabaseSnapshot", "DailyBackupAttempt" IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT FROM "DailyBackupAttempt") OR EXISTS (SELECT FROM "DatabaseSnapshot" WHERE kind='auto') THEN RAISE EXCEPTION 'DAILY_ATTEMPTS_REQUIRE_RETENTION'; END IF;
END $$;
DROP TRIGGER daily_attempt_auto ON "DatabaseSnapshot";
DROP FUNCTION daily_attempt_before_auto();
DROP TRIGGER daily_attempt_prune ON "DatabaseSnapshot";
DROP TRIGGER daily_attempt_intent ON "DatabaseBackupProvenance";
DROP FUNCTION daily_attempt_before_prune();
DROP FUNCTION daily_attempt_before_intent();
DROP TABLE "DailyLegacyCompletion";
DROP TABLE "DailyBackupAttempt";
COMMIT;
