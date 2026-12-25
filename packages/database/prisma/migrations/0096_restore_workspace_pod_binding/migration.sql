-- Existing consumers have no observed pod identity. Never infer one during drainage.
ALTER TABLE "DatabaseRestoreConsumer" ADD COLUMN "workspacePodBinding" JSONB;
CREATE FUNCTION protect_restore_workspace_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."workspacePodBinding" IS NOT NULL AND NEW."workspacePodBinding" IS DISTINCT FROM OLD."workspacePodBinding" THEN
    RAISE EXCEPTION 'Workspace pod binding is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER protect_restore_workspace_binding BEFORE UPDATE OF "workspacePodBinding" ON "DatabaseRestoreConsumer"
FOR EACH ROW EXECUTE FUNCTION protect_restore_workspace_binding();

-- Parent purge only. Keep tombstones through soft deletion, ordinary restore,
-- workspace termination and direct instance deletion. The restrictive FKs remain
-- the backstop: any unresolved child aborts the entire parent DELETE.
CREATE FUNCTION purge_terminal_restore_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."activeTargetRef" IS NOT NULL OR EXISTS (SELECT 1 FROM "Project" WHERE id = OLD."projectId") THEN
    RETURN OLD;
  END IF;

  IF EXISTS (SELECT 1 FROM "DatabaseRestoreExecution" e
             JOIN "DatabaseRestore" r ON r.id = e."restoreId"
             WHERE r."databaseInstanceId" = OLD.id AND
               (e."activeLock" IS NOT NULL OR e.phase NOT IN ('COMPLETED','FAILED') OR cardinality(e."pendingFenceTokens") <> 0))
     OR EXISTS (SELECT 1 FROM "DatabaseRestoreAdmittedWork" WHERE "instanceId" = OLD.id AND "settledAt" IS NULL)
     OR EXISTS (SELECT 1 FROM "DatabaseRestoreConsumer" WHERE "instanceId" = OLD.id AND
                (state <> 'DRAINED' OR "drainedAt" IS NULL OR "drainRestoreId" IS NULL OR "drainAttemptToken" IS NULL))
  THEN
    RETURN OLD;
  END IF;

  DELETE FROM "DatabaseRestoreConsumerFreeze" f
    WHERE f."instanceId" = OLD.id AND EXISTS (
      SELECT 1 FROM "DatabaseRestore" r JOIN "DatabaseRestoreExecution" e ON e."restoreId" = r.id
      WHERE r.id = f."operationId" AND r."databaseInstanceId" = OLD.id AND e.phase IN ('COMPLETED','FAILED')
        AND e."activeLock" IS NULL AND cardinality(e."pendingFenceTokens") = 0
    );
  DELETE FROM "DatabaseRestoreConsumer" c WHERE c."instanceId" = OLD.id AND EXISTS (
    SELECT 1 FROM "DatabaseRestore" r JOIN "DatabaseRestoreExecution" e ON e."restoreId" = r.id
    WHERE r.id = c."drainRestoreId" AND r."databaseInstanceId" = OLD.id AND e.phase IN ('COMPLETED','FAILED')
      AND e."activeLock" IS NULL AND cardinality(e."pendingFenceTokens") = 0
  );
  DELETE FROM "DatabaseRestoreAdmittedWork"
    WHERE "instanceId" = OLD.id AND "projectId" = OLD."projectId"
      AND "organizationId" = OLD."organizationId" AND "settledAt" IS NOT NULL;
  RETURN OLD;
END;
$$;
CREATE TRIGGER purge_terminal_restore_evidence BEFORE DELETE ON "DatabaseInstance"
FOR EACH ROW EXECUTE FUNCTION purge_terminal_restore_evidence();
