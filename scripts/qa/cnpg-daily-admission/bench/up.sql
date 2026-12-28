-- Standalone candidate; only the synthetic harness opts in. No historical backfill.
BEGIN;
DO $$ BEGIN
  IF current_setting('vibecore.synthetic_daily_bench', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'SYNTHETIC_DAILY_BENCH_REQUIRED';
  END IF;
END $$;
CREATE TABLE "DailyBackupAttempt" (
  "snapshotId" text PRIMARY KEY REFERENCES "DatabaseSnapshot"(id) ON DELETE CASCADE,
  "instanceId" text NOT NULL REFERENCES "DatabaseInstance"(id) ON DELETE RESTRICT,
  "projectId" text NOT NULL,
  "organizationId" text NOT NULL,
  environment text NOT NULL,
  "bindingVersion" integer NOT NULL,
  "sourceUid" text NOT NULL CHECK ("sourceUid" <> ''),
  ticket uuid UNIQUE NOT NULL,
  "claimedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempt integer NOT NULL DEFAULT 1 CHECK (attempt > 0),
  phase text NOT NULL DEFAULT 'CLAIMED' CHECK (phase IN ('CLAIMED','REFUSED_BEFORE_INTENT','INTENT','COMPLETED'))
);
CREATE UNIQUE INDEX daily_attempt_unresolved ON "DailyBackupAttempt" ("instanceId") WHERE phase <> 'COMPLETED';
-- A legacy snapshot is unresolved by default, including a row with no provenance.
-- Only a fresh positive observation may record a completion; no historical backfill.
CREATE TABLE "DailyLegacyCompletion" (
  "snapshotId" text PRIMARY KEY REFERENCES "DatabaseSnapshot"(id) ON DELETE CASCADE,
  "provenanceId" text NOT NULL, "backupUid" text NOT NULL, "sourceUid" text NOT NULL
);
CREATE FUNCTION daily_attempt_before_auto() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind = 'auto' AND EXISTS (
    SELECT FROM "DatabaseSnapshot" s
    LEFT JOIN "DailyBackupAttempt" a ON a."snapshotId"=s.id
    LEFT JOIN "DailyLegacyCompletion" c ON c."snapshotId"=s.id
    WHERE s."databaseInstanceId"=NEW."databaseInstanceId" AND s.kind='auto'
      AND a.phase IS DISTINCT FROM 'COMPLETED' AND c."snapshotId" IS NULL
  ) THEN
    RAISE EXCEPTION 'DAILY_ATTEMPT_HELD';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER daily_attempt_auto BEFORE INSERT ON "DatabaseSnapshot"
  FOR EACH ROW EXECUTE FUNCTION daily_attempt_before_auto();
CREATE FUNCTION daily_attempt_before_intent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tracked "DailyBackupAttempt"%ROWTYPE;
BEGIN
  SELECT * INTO tracked FROM "DailyBackupAttempt" WHERE "snapshotId" = NEW."snapshotId" FOR UPDATE;
  IF NOT FOUND THEN
    IF NULLIF(current_setting('vibecore.daily_ticket',true),'') IS NOT NULL THEN RAISE EXCEPTION 'DAILY_ATTEMPT_MISSING'; END IF;
    RETURN NEW;
  END IF;
  IF tracked.phase <> 'CLAIMED' OR tracked.ticket::text IS DISTINCT FROM current_setting('vibecore.daily_ticket',true)
    OR (tracked."projectId",tracked."organizationId",tracked."instanceId",tracked.environment,tracked."bindingVersion",tracked."sourceUid")
      IS DISTINCT FROM (NEW."projectId",NEW."organizationId",NEW."instanceId",NEW.environment,NEW."bindingVersion",NEW."sourceUid") THEN
    RAISE EXCEPTION 'DAILY_ATTEMPT_HELD';
  END IF;
  UPDATE "DailyBackupAttempt" SET phase='INTENT' WHERE "snapshotId"=NEW."snapshotId";
  RETURN NEW;
END $$;
CREATE TRIGGER daily_attempt_intent BEFORE INSERT ON "DatabaseBackupProvenance"
  FOR EACH ROW EXECUTE FUNCTION daily_attempt_before_intent();
CREATE FUNCTION daily_attempt_before_prune() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.kind='auto'
     AND NOT EXISTS (SELECT FROM "DailyBackupAttempt" WHERE "snapshotId"=OLD.id AND phase='COMPLETED')
     AND NOT EXISTS (SELECT FROM "DailyLegacyCompletion" WHERE "snapshotId"=OLD.id)
  THEN RETURN NULL; END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER daily_attempt_prune BEFORE DELETE ON "DatabaseSnapshot"
  FOR EACH ROW EXECUTE FUNCTION daily_attempt_before_prune();
COMMIT;
