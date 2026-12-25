CREATE TABLE "DatabaseRestoreConsumer" (
  "id" TEXT PRIMARY KEY,
  "instanceId" TEXT NOT NULL REFERENCES "DatabaseInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "targetRef" TEXT,
  "bindingVersion" INTEGER NOT NULL CHECK ("bindingVersion" >= 0),
  "kind" TEXT NOT NULL CHECK ("kind" IN ('api', 'workload')),
  "uid" TEXT NOT NULL,
  "generation" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'ACTIVE' CHECK ("state" IN ('ACTIVE', 'DRAIN_REQUESTED', 'DRAINED')),
  "leaseUntil" TIMESTAMP(3) NOT NULL,
  "drainRestoreId" TEXT,
  "drainAttemptToken" TEXT,
  "drainedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "DatabaseRestoreConsumer_instanceId_kind_uid_key" ON "DatabaseRestoreConsumer"("instanceId", "kind", "uid");
CREATE INDEX "DatabaseRestoreConsumer_instanceId_state_idx" ON "DatabaseRestoreConsumer"("instanceId", "state");

-- Keep the exact expected set, including an explicitly empty set, across retries.
CREATE TABLE "DatabaseRestoreConsumerFreeze" (
  "operationId" TEXT NOT NULL,
  "attemptToken" TEXT NOT NULL,
  "instanceId" TEXT NOT NULL REFERENCES "DatabaseInstance"("id") ON DELETE RESTRICT,
  "bindingVersion" INTEGER NOT NULL,
  "targetRef" TEXT,
  "expectedIds" TEXT[] NOT NULL,
  PRIMARY KEY ("operationId", "attemptToken")
);
