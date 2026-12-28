CREATE TABLE "DatabaseInstance" (id text PRIMARY KEY);
CREATE TABLE "DatabaseSnapshot" (id text PRIMARY KEY, "databaseInstanceId" text, kind text);
CREATE TABLE "DatabaseBackupProvenance" ("snapshotId" text UNIQUE,"instanceId" text,"projectId" text,"organizationId" text,
  environment text,"bindingVersion" integer,"sourceUid" text);
INSERT INTO "DatabaseInstance" VALUES ('one'),('other');
