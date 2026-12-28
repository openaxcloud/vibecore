-- Review-only additive table. Not on the migration path. No backfill.
CREATE TABLE "DailyBackupAttempt" (
  "snapshotId" text PRIMARY KEY REFERENCES "DatabaseSnapshot"(id) ON DELETE RESTRICT,
  "instanceId" text NOT NULL REFERENCES "DatabaseInstance"(id) ON DELETE RESTRICT,
  "projectId" text NOT NULL,
  "organizationId" text NOT NULL,
  environment text NOT NULL,
  "bindingVersion" integer NOT NULL,
  "sourceUid" text NOT NULL CHECK ("sourceUid" <> ''),
  attempt integer NOT NULL DEFAULT 1 CHECK (attempt > 0),
  phase text NOT NULL DEFAULT 'CLAIMED' CHECK (phase IN ('CLAIMED','REFUSED_BEFORE_INTENT'))
);
