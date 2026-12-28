import { randomUUID } from 'node:crypto';
import { requireBackupAdmission, type DatabaseClient, type Prisma } from '@vibecore/database';
import type { DatabaseInstanceRecord } from './store.js';

type Scope = Pick<DatabaseInstanceRecord, 'id' | 'projectId' | 'organizationId' | 'environment' | 'bindingVersion'>;
export interface DailyAttemptJournal {
  observed(id: string): Promise<{ phase: string; attempt: number; claimedAt: Date } | undefined>;
  completeLegacy?(id: string, scope: Scope, uid: string, verify: () => Promise<boolean>): Promise<void>;
  complete(id: string, scope: Scope, uid: string): Promise<void>;
  claim(
    scope: Scope,
    ids: string[],
    uid: string,
    expiresAt: string,
    retry?: { id: string; attempt: number },
  ): Promise<{ id: string; ticket: string }>;
  refuse(id: string, ticket: string, scope: Scope): Promise<void>;
}

async function lockAdmission(tx: Prisma.TransactionClient, scope: Scope) {
  const [guards] = await tx.$queryRaw<{ active: boolean }[]>`SELECT count(*)=3 AS active FROM pg_trigger
    WHERE tgenabled IN ('O','A') AND NOT tgisinternal AND
    ((tgrelid='"DatabaseSnapshot"'::regclass AND tgname IN ('daily_attempt_auto','daily_attempt_prune'))
    OR (tgrelid='"DatabaseBackupProvenance"'::regclass AND tgname='daily_attempt_intent'))`;

  if (!guards?.active) {
    throw new Error('DAILY_ATTEMPT_GUARDS_UNAVAILABLE');
  }

  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${scope.projectId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "DatabaseInstance" WHERE id = ${scope.id} FOR UPDATE`;

  const instance = await tx.databaseInstance.findFirst({
    where: {
      id: scope.id,
      projectId: scope.projectId,
      organizationId: scope.organizationId,
      environment: scope.environment,
      bindingVersion: scope.bindingVersion,
      status: 'ACTIVE',
      activeTargetRef: null,
      project: { organizationId: scope.organizationId, deletedAt: null, runtimeDeletionPending: false },
    },
  });

  if (
    !instance ||
    scope.bindingVersion === undefined ||
    (await tx.databaseRestoreExecution.findUnique({ where: { activeLock: scope.id } }))
  ) {
    throw new Error('DAILY_ADMISSION_CHANGED');
  }

  await requireBackupAdmission(tx, {
    projectId: scope.projectId,
    instanceId: scope.id,
    environment: scope.environment,
  });
}

/** Explicit bench injection. No production factory enables this journal. */
export class PrismaDailyAttemptJournal implements DailyAttemptJournal {
  constructor(readonly db: DatabaseClient) {}

  async observed(id: string) {
    const [row] = await this.db.$queryRaw<
      Array<{ phase: string; attempt: number; claimedAt: Date }>
    >`SELECT phase,attempt,"claimedAt" FROM "DailyBackupAttempt" WHERE "snapshotId"=${id}`;
    return row;
  }

  async completeLegacy(id: string, scope: Scope, uid: string, verify: () => Promise<boolean>) {
    const where = {
      snapshotId: id,
      instanceId: scope.id,
      projectId: scope.projectId,
      organizationId: scope.organizationId,
      environment: scope.environment,
      bindingVersion: scope.bindingVersion,
      sourceUid: uid,
    };
    const proof = await this.db.databaseBackupProvenance.findFirst({ where });
    if (!proof?.backupUid || !(await verify())) throw new Error('DAILY_LEGACY_UNCONFIRMED');

    await this.db.$transaction(async (tx) => {
      await lockAdmission(tx, scope);
      const changed =
        await tx.$executeRaw`INSERT INTO "DailyLegacyCompletion" ("snapshotId","provenanceId","backupUid","sourceUid")
        SELECT s.id,p.id,p."backupUid",p."sourceUid" FROM "DatabaseSnapshot" s
        JOIN "DatabaseBackupProvenance" p ON p."snapshotId"=s.id AND p."instanceId"=s."databaseInstanceId"
        WHERE s.id=${id} AND s.kind='auto' AND s."databaseInstanceId"=${scope.id}
        AND p.id=${proof.id} AND p."backupUid"=${proof.backupUid} AND p."sourceUid"=${uid}
        AND p."projectId"=${scope.projectId} AND p."organizationId"=${scope.organizationId}
        AND p.environment=${scope.environment} AND p."bindingVersion"=${scope.bindingVersion}
        AND NOT EXISTS (SELECT FROM "DailyBackupAttempt" a WHERE a."snapshotId"=s.id)
        ON CONFLICT ("snapshotId") DO NOTHING`;
      if (
        !changed &&
        !(
          await tx.$queryRaw<{ ok: number }[]>`SELECT 1 AS ok FROM "DailyLegacyCompletion"
        WHERE "snapshotId"=${id} AND "provenanceId"=${proof.id} AND "backupUid"=${proof.backupUid} AND "sourceUid"=${uid}`
        ).length
      )
        throw new Error('DAILY_LEGACY_UNCONFIRMED');
    });
  }

  async complete(id: string, scope: Scope, uid: string) {
    await this.db.$transaction(async (tx) => {
      await lockAdmission(tx, scope);

      const changed = await tx.$executeRaw`UPDATE "DailyBackupAttempt" a SET phase='COMPLETED'
      WHERE a."snapshotId"=${id} AND a.phase='INTENT' AND a."instanceId"=${scope.id}
      AND a."sourceUid"=${uid} AND a."bindingVersion"=${scope.bindingVersion} AND a."projectId"=${scope.projectId}
      AND a."organizationId"=${scope.organizationId} AND a.environment=${scope.environment}
      AND EXISTS (SELECT FROM "DatabaseBackupProvenance" p WHERE p."snapshotId"=a."snapshotId"
        AND p."instanceId"=a."instanceId" AND p."sourceUid"=a."sourceUid" AND p."backupUid" IS NOT NULL)`;

      if (changed !== 1) {
        throw new Error('DAILY_ATTEMPT_HELD');
      }
    });
  }

  claim(scope: Scope, ids: string[], uid: string, expiresAt: string, retry?: { id: string; attempt: number }) {
    return this.db.$transaction(async (tx) => {
      await lockAdmission(tx, scope);

      const current = await tx.databaseSnapshot.findMany({
        where: { databaseInstanceId: scope.id },
        select: { id: true },
      });

      if (current.length !== ids.length || current.some((row) => !ids.includes(row.id))) {
        throw new Error('DAILY_ADMISSION_CHANGED');
      }

      const ticket = randomUUID();

      if (retry) {
        const retryId = retry.id;

        // Retention locks the snapshot before its attempt in the DELETE trigger.
        const snapshots = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "DatabaseSnapshot"
          WHERE id=${retryId} AND "databaseInstanceId"=${scope.id} AND kind='auto' FOR UPDATE`;

        if (snapshots.length !== 1) {
          throw new Error('DAILY_ATTEMPT_HELD');
        }

        const changed =
          await tx.$executeRaw`UPDATE "DailyBackupAttempt" SET phase='CLAIMED', attempt=attempt+1, "claimedAt"=clock_timestamp(), ticket=${ticket}::uuid
          WHERE "snapshotId"=${retryId} AND "instanceId"=${scope.id} AND "sourceUid"=${uid} AND "bindingVersion"=${scope.bindingVersion}
          AND "organizationId"=${scope.organizationId} AND "projectId"=${scope.projectId} AND environment=${scope.environment}
          AND phase='REFUSED_BEFORE_INTENT' AND attempt=${retry.attempt} AND NOT EXISTS (SELECT FROM "DatabaseBackupProvenance" WHERE "snapshotId"=${retryId})`;

        if (changed !== 1) {
          throw new Error('DAILY_ATTEMPT_HELD');
        }

        await tx.databaseSnapshot.updateMany({
          where: { id: retryId, databaseInstanceId: scope.id, kind: 'auto', expiresAt: { lt: new Date(expiresAt) } },
          data: { expiresAt: new Date(expiresAt) },
        });

        return { id: retryId, ticket };
      }

      const row = await tx.databaseSnapshot.create({
        data: { databaseInstanceId: scope.id, kind: 'auto', expiresAt: new Date(expiresAt) },
      });
      await tx.$executeRaw`INSERT INTO "DailyBackupAttempt" ("snapshotId","instanceId","projectId","organizationId",environment,"bindingVersion","sourceUid",ticket)
        VALUES (${row.id},${scope.id},${scope.projectId},${scope.organizationId},${scope.environment},${scope.bindingVersion},${uid},${ticket}::uuid)`;

      return { id: row.id, ticket };
    });
  }

  async refuse(id: string, ticket: string, scope: Scope) {
    await this.db.$transaction(async (tx) => {
      await lockAdmission(tx, scope);

      const changed = await tx.$executeRaw`UPDATE "DailyBackupAttempt" SET phase='REFUSED_BEFORE_INTENT'
      WHERE "snapshotId"=${id} AND "instanceId"=${scope.id} AND "bindingVersion"=${scope.bindingVersion} AND ticket=${ticket}::uuid AND phase='CLAIMED'
      AND NOT EXISTS (SELECT FROM "DatabaseBackupProvenance" WHERE "snapshotId"=${id})`;

      if (changed !== 1) {
        throw new Error('DAILY_ATTEMPT_HELD');
      }
    });
  }
}
