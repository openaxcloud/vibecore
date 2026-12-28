-- Inside the existing project/instance lock transaction, after validating current
-- active instance, inventory and latest snapshot. Initial CLAIMED row is inserted
-- with snapshot creation. Never infer refusal or insert a row for an old snapshot.
UPDATE "DailyBackupAttempt" a
SET phase = CASE WHEN $8 = 'claim' THEN 'CLAIMED' ELSE 'REFUSED_BEFORE_INTENT' END,
    attempt = attempt + CASE WHEN $8 = 'claim' THEN 1 ELSE 0 END
WHERE a."snapshotId" = $1 AND a."instanceId" = $2 AND a."projectId" = $3
  AND a."organizationId" = $4 AND a.environment = $5 AND a."bindingVersion" = $6
  AND a."sourceUid" = $7 AND a.attempt = $9
  AND (($8 = 'claim' AND a.phase = 'REFUSED_BEFORE_INTENT')
    OR ($8 = 'refuse' AND a.phase = 'CLAIMED'))
  AND EXISTS (SELECT 1 FROM "DatabaseInstance" i
    JOIN "DatabaseSnapshot" s ON s."databaseInstanceId" = i.id
    JOIN "Project" project ON project.id = i."projectId"
    WHERE i.id = a."instanceId" AND s.id = a."snapshotId" AND s.kind = 'auto'
      AND i."activeTargetRef" IS NULL AND i.status = 'ACTIVE'
      AND i."projectId" = a."projectId" AND i."organizationId" = a."organizationId"
      AND project."organizationId" = a."organizationId" AND project."deletedAt" IS NULL
      AND project."runtimeDeletionPending" = false
      AND i.environment = a.environment AND i."bindingVersion" = a."bindingVersion")
  AND NOT EXISTS (SELECT 1 FROM "DatabaseBackupProvenance" p
    WHERE p."projectId" = a."projectId" AND p.environment = a.environment AND p."snapshotId" = a."snapshotId")
RETURNING attempt;
