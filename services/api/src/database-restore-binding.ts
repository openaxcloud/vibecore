import type { Prisma } from '@vibecore/database';
import { DatabaseRestoreError } from './database-restore-contract.js';

/** Caller holds the Project row lock, shared with restore admission/cutover. */
export async function guardProjectRestoreMutation(
  tx: Prisma.TransactionClient,
  projectId: string,
  requiresTargetLifecycle = false,
) {
  const active = await tx.databaseRestoreExecution.findFirst({
    where: { activeLock: { not: null }, restore: { databaseInstance: { projectId } } },
    select: { restoreId: true },
  });

  if (active) {
    throw new DatabaseRestoreError('RESTORE_PROJECT_LOCKED');
  }

  const work = await tx.databaseRestoreAdmittedWork.count({ where: { projectId, settledAt: null } });

  if (work !== 0) {
    throw new DatabaseRestoreError('RESTORE_WORK_DRAIN_UNCONFIRMED');
  }

  if (requiresTargetLifecycle) {
    const restored = await tx.databaseInstance.findFirst({
      where: { projectId, activeTargetRef: { not: null } },
      select: { id: true },
    });

    if (restored) {
      throw new DatabaseRestoreError('RESTORE_TARGET_LIFECYCLE_UNAVAILABLE', 503);
    }
  }
}

/**
 * Under the same Project lock as consumer/work admission. Check before marking the
 * project closed: the FK/0096 trigger runs only after external teardown.
 */
export async function guardProjectDeletion(tx: Prisma.TransactionClient, projectId: string, permanent: boolean) {
  await guardProjectRestoreMutation(tx, projectId, permanent);

  const blocked = await tx.$queryRaw<Array<{ id: string }>>`
    WITH instances AS (SELECT id, "organizationId" FROM "DatabaseInstance" WHERE "projectId"=${projectId}),
    executions AS (
      SELECT r.id, i.id AS instance, (e.phase IN ('COMPLETED','FAILED') AND e."activeLock" IS NULL
        AND cardinality(e."pendingFenceTokens")=0) AS terminal
      FROM instances i JOIN "DatabaseRestore" r ON r."databaseInstanceId"=i.id
      JOIN "DatabaseRestoreExecution" e ON e."restoreId"=r.id
    )
    SELECT i.id FROM instances i WHERE
      EXISTS (SELECT 1 FROM "DatabaseRestoreConsumer" c WHERE c."instanceId"=i.id AND
        (c.state <> 'DRAINED' OR c."drainedAt" IS NULL OR c."drainRestoreId" IS NULL OR c."drainAttemptToken" IS NULL
         OR (${permanent} AND NOT EXISTS (SELECT 1 FROM executions e
           WHERE e.instance=i.id AND e.id=c."drainRestoreId" AND e.terminal))))
      OR (${permanent} AND (
        EXISTS (SELECT 1 FROM "DatabaseRestoreConsumerFreeze" f WHERE f."instanceId"=i.id
          AND NOT EXISTS (SELECT 1 FROM executions e WHERE e.instance=i.id AND e.id=f."operationId" AND e.terminal))
        OR EXISTS (SELECT 1 FROM "DatabaseRestoreAdmittedWork" w WHERE w."instanceId"=i.id
          AND (w."projectId"<>${projectId} OR w."organizationId"<>i."organizationId" OR w."settledAt" IS NULL))
        OR (EXISTS (SELECT 1 FROM executions e WHERE e.instance=i.id AND NOT e.terminal)
          AND (EXISTS (SELECT 1 FROM "DatabaseRestoreConsumer" c WHERE c."instanceId"=i.id)
            OR EXISTS (SELECT 1 FROM "DatabaseRestoreConsumerFreeze" f WHERE f."instanceId"=i.id)
            OR EXISTS (SELECT 1 FROM "DatabaseRestoreAdmittedWork" w WHERE w."instanceId"=i.id)))
      )) LIMIT 1`;

  if (blocked.length) {
    throw new DatabaseRestoreError('RESTORE_CONSUMERS_NOT_DRAINED');
  }
}

/** Same lock order as cutover: project, instance, then the mutation. */
export async function guardDatabaseBindingMutation(tx: Prisma.TransactionClient, projectId: string, key: string) {
  if (key !== 'DATABASE_URL' && key !== 'PROD_DATABASE_URL') {
    return;
  }

  const environment = key === 'PROD_DATABASE_URL' ? 'production' : 'development';
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "DatabaseInstance" WHERE "projectId" = ${projectId} AND environment = ${environment} FOR UPDATE`;

  const active = await tx.databaseRestoreExecution.findFirst({
    where: {
      activeLock: { not: null },
      restore: { databaseInstance: { projectId, environment } },
    },
    select: { restoreId: true },
  });

  if (active) {
    throw new DatabaseRestoreError('RESTORE_BINDING_LOCKED');
  }

  const work = await tx.databaseRestoreAdmittedWork.count({ where: { projectId, environment, settledAt: null } });

  if (work !== 0) {
    throw new DatabaseRestoreError('RESTORE_WORK_DRAIN_UNCONFIRMED');
  }
}
