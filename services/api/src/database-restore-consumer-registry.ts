import { randomUUID } from 'node:crypto';
import type { DatabaseClient, Prisma } from '@vibecore/database';
import { lockRestoreAdmissionScope } from './database-restore-admission.js';
import { DatabaseRestoreError, type RestoreScope } from './database-restore-contract.js';

export type ManagedConsumerScope = Pick<RestoreScope, 'instanceId' | 'projectId' | 'organizationId' | 'environment'>;
export type RegisteredRestoreConsumer = {
  id: string;
  instanceId: string;
  targetRef: string | null;
  bindingVersion: number;
  kind: 'api' | 'workload';
  uid: string;
  generation: string;
  state: 'ACTIVE' | 'DRAIN_REQUESTED' | 'DRAINED';
  leaseUntil: Date;
  drainRestoreId: string | null;
  drainAttemptToken: string | null;
};

/** Internal admission service. No route or production capability is enabled.
 * All managed connection/workload creation must use this gate BEFORE opening.
 * An unknown consumer outside this registry still blocks global quiescence.
 */
export class RestoreConsumerRegistry {
  constructor(private readonly prisma: DatabaseClient) {}

  private async scope(tx: Prisma.TransactionClient, scope: ManagedConsumerScope) {
    await lockRestoreAdmissionScope(tx, scope.projectId, scope.instanceId);
    const rows = await tx.$queryRaw<Array<{ bindingVersion: number; targetRef: string | null }>>`
      SELECT i."bindingVersion", i."activeTargetRef" AS "targetRef" FROM "DatabaseInstance" i JOIN "Project" p ON p.id=i."projectId"
      WHERE i.id=${scope.instanceId} AND i."projectId"=${scope.projectId}
      AND i."organizationId"=${scope.organizationId} AND p."organizationId"=${scope.organizationId}
      AND i.environment=${scope.environment} AND i.status='ACTIVE'
      AND p."deletedAt" IS NULL AND p."runtimeDeletionPending"=false`;
    if (rows.length !== 1) throw new DatabaseRestoreError('RESTORE_INSTANCE_CHANGED');
    return rows[0];
  }

  private async owner(tx: Prisma.TransactionClient, scope: RestoreScope) {
    const rows = await tx.$queryRaw<Array<{ restoreId: string }>>`
      SELECT e."restoreId" FROM "DatabaseRestoreExecution" e
      JOIN "DatabaseRestore" r ON r.id=e."restoreId"
      WHERE e."restoreId"=${scope.operationId} AND r."databaseInstanceId"=${scope.instanceId}
      AND e."activeLock"=${scope.instanceId} AND e."runnerToken"=${scope.attemptToken}
      AND EXISTS (SELECT 1 FROM "DatabaseInstance" i WHERE i.id=e."activeLock"
        AND i."bindingVersion"=e."expectedBindingVersion" AND i."activeTargetRef" IS NOT DISTINCT FROM e."sourceTargetRef")
      AND e.phase='QUIESCING' AND cardinality(e."pendingFenceTokens")=0 FOR UPDATE OF e`;
    if (rows.length !== 1) throw new DatabaseRestoreError('RESTORE_ATTEMPT_STALE');
  }

  async admit(
    scope: ManagedConsumerScope,
    input: {
      targetRef: string | null;
      bindingVersion: number;
      kind: 'api' | 'workload';
      uid: string;
      generation: string;
      leaseUntil: Date;
    },
  ): Promise<RegisteredRestoreConsumer> {
    if (
      !input.uid ||
      !input.generation ||
      !['api', 'workload'].includes(input.kind) ||
      input.uid.length > 256 ||
      input.generation.length > 256 ||
      !Number.isSafeInteger(input.bindingVersion) ||
      input.bindingVersion < 0 ||
      !Number.isFinite(input.leaseUntil.getTime()) ||
      input.leaseUntil.getTime() <= Date.now()
    ) {
      throw new DatabaseRestoreError('RESTORE_CONSUMER_IDENTITY_INVALID');
    }
    return this.prisma.$transaction(async (tx) => {
      const binding = await this.scope(tx, scope);
      if (binding.bindingVersion !== input.bindingVersion || binding.targetRef !== input.targetRef)
        throw new DatabaseRestoreError('RESTORE_CONSUMER_BINDING_MISMATCH');
      const active = await tx.$queryRaw<Array<{ restoreId: string }>>`
        SELECT "restoreId" FROM "DatabaseRestoreExecution" WHERE "activeLock"=${scope.instanceId}`;
      if (active.length) throw new DatabaseRestoreError('RESTORE_ALREADY_RUNNING');
      // Immutable UID cannot be reused, including after drainage or a crash.
      const rows = await tx.$queryRaw<RegisteredRestoreConsumer[]>`
        INSERT INTO "DatabaseRestoreConsumer" (id,"instanceId","bindingVersion","targetRef",kind,uid,generation,"leaseUntil")
        VALUES (${randomUUID()},${scope.instanceId},${binding.bindingVersion},${binding.targetRef},${input.kind},${input.uid},${input.generation},${input.leaseUntil})
        ON CONFLICT ("instanceId",kind,uid) DO NOTHING RETURNING *`;
      if (rows.length !== 1) throw new DatabaseRestoreError('RESTORE_CONSUMER_UID_REUSED');
      return rows[0];
    });
  }

  /**
   * Trusted lifecycle observer supplies the incarnation it actually observed.
   * Renewal only extends admission. It cannot acknowledge work or drainage.
   */
  async renew(
    scope: ManagedConsumerScope,
    consumer: RegisteredRestoreConsumer,
    observe: () => Promise<{ uid: string; generation: string; state: 'running' | 'terminated' | 'unknown' }>,
    leaseUntil: Date,
  ): Promise<RegisteredRestoreConsumer> {
    const expected = { ...consumer };
    const ownerScope = { ...scope };
    const deadline = new Date(leaseUntil.getTime());
    const observation = await observe();

    if (
      !Number.isFinite(deadline.getTime()) ||
      observation.state !== 'running' ||
      observation.uid !== expected.uid ||
      observation.generation !== expected.generation ||
      expected.instanceId !== ownerScope.instanceId
    ) {
      throw new DatabaseRestoreError('RESTORE_CONSUMER_RENEWAL_REFUSED');
    }

    return this.prisma.$transaction(async (tx) => {
      const binding = await this.scope(tx, ownerScope);

      if (binding.bindingVersion !== expected.bindingVersion || binding.targetRef !== expected.targetRef) {
        throw new DatabaseRestoreError('RESTORE_CONSUMER_BINDING_MISMATCH');
      }

      const rows = await tx.$queryRaw<RegisteredRestoreConsumer[]>`
        UPDATE "DatabaseRestoreConsumer" SET "leaseUntil"=${deadline}
        WHERE id=${expected.id} AND "instanceId"=${ownerScope.instanceId}
          AND kind=${expected.kind} AND uid=${expected.uid} AND generation=${expected.generation}
          AND "bindingVersion"=${binding.bindingVersion} AND "targetRef" IS NOT DISTINCT FROM ${binding.targetRef}
          AND state='ACTIVE' AND "leaseUntil" > clock_timestamp() AND "leaseUntil" < ${deadline}
          AND NOT EXISTS (SELECT 1 FROM "DatabaseRestoreExecution" WHERE "activeLock"=${ownerScope.instanceId})
        RETURNING *`;

      if (rows.length !== 1) {
        throw new DatabaseRestoreError('RESTORE_CONSUMER_RENEWAL_REFUSED');
      }

      return rows[0];
    });
  }

  // Store the observation with its original ownership scope. The database prevents replacement.
  async bindWorkspacePod(scope: ManagedConsumerScope, consumer: RegisteredRestoreConsumer, podUid: string) {
    const row = { ...consumer };
    const { projectId, instanceId, organizationId, environment } = scope;
    const owner = { projectId, instanceId, organizationId, environment };

    if (!podUid || row.instanceId !== instanceId || row.kind !== 'workload') {
      throw new DatabaseRestoreError('RESTORE_CONSUMER_HANDLE_MISMATCH');
    }

    const evidence = JSON.stringify({
      ...owner,
      consumerId: row.id,
      uid: row.uid,
      generation: row.generation,
      bindingVersion: row.bindingVersion,
      targetRef: row.targetRef,
      podUid,
    });
    await this.prisma.$transaction(async (tx) => {
      const binding = await this.scope(tx, owner);

      if (binding.bindingVersion !== row.bindingVersion || binding.targetRef !== row.targetRef) {
        throw new DatabaseRestoreError('RESTORE_CONSUMER_BINDING_MISMATCH');
      }

      const changed = await tx.$executeRaw`UPDATE "DatabaseRestoreConsumer" SET "workspacePodBinding"=${evidence}::jsonb
        WHERE id=${row.id} AND "instanceId"=${instanceId} AND uid=${row.uid} AND generation=${row.generation}
          AND kind='workload' AND "bindingVersion"=${row.bindingVersion} AND "targetRef" IS NOT DISTINCT FROM ${row.targetRef}
          AND state='ACTIVE' AND "leaseUntil">clock_timestamp()
          AND ("workspacePodBinding" IS NULL OR "workspacePodBinding"=${evidence}::jsonb)
          AND NOT EXISTS (SELECT 1 FROM "DatabaseRestoreExecution" WHERE "activeLock"=${instanceId})`;

      if (changed !== 1) {
        throw new DatabaseRestoreError('RESTORE_CONSUMER_HANDLE_MISMATCH');
      }
    });
  }

  async readWorkspaceDrainPod(scope: RestoreScope, consumer: RegisteredRestoreConsumer) {
    const attempt = { ...scope };
    const row = { ...consumer };

    return this.prisma.$transaction(async (tx) => {
      const binding = await this.scope(tx, attempt);
      await this.owner(tx, attempt);

      const expected = JSON.stringify({
        projectId: attempt.projectId,
        instanceId: attempt.instanceId,
        organizationId: attempt.organizationId,
        environment: attempt.environment,
        consumerId: row.id,
        uid: row.uid,
        generation: row.generation,
        bindingVersion: binding.bindingVersion,
        targetRef: binding.targetRef,
      });
      const rows = await tx.$queryRaw<Array<{ podUid: string }>>`
        SELECT "workspacePodBinding"->>'podUid' AS "podUid" FROM "DatabaseRestoreConsumer"
        WHERE id=${row.id} AND "instanceId"=${attempt.instanceId} AND kind='workload'
          AND uid=${row.uid} AND generation=${row.generation} AND "bindingVersion"=${binding.bindingVersion}
          AND "targetRef" IS NOT DISTINCT FROM ${binding.targetRef} AND "workspacePodBinding" @> ${expected}::jsonb
          AND "drainRestoreId"=${attempt.operationId} AND "drainAttemptToken"=${attempt.attemptToken}
          AND state IN ('DRAIN_REQUESTED','DRAINED') AND "leaseUntil">clock_timestamp()`;

      if (!rows[0]?.podUid) {
        throw new DatabaseRestoreError('RESTORE_CONSUMER_HANDLE_MISMATCH');
      }

      return rows[0].podUid;
    });
  }

  async freeze(scope: RestoreScope): Promise<RegisteredRestoreConsumer[]> {
    return this.prisma.$transaction(async (tx) => {
      await this.scope(tx, scope);
      await this.owner(tx, scope);
      await tx.$executeRaw`INSERT INTO "DatabaseRestoreConsumerFreeze"
        ("operationId","attemptToken","instanceId","bindingVersion","targetRef","expectedIds")
        SELECT ${scope.operationId}, ${scope.attemptToken}, i.id, i."bindingVersion", i."activeTargetRef",
          ARRAY(SELECT id FROM "DatabaseRestoreConsumer" WHERE "instanceId"=i.id AND state<>'DRAINED' ORDER BY id)
        FROM "DatabaseInstance" i WHERE i.id=${scope.instanceId}
        ON CONFLICT ("operationId","attemptToken") DO NOTHING`;
      // Include stale bindings and expired leases: neither proves a stopped process.
      await tx.$executeRaw`UPDATE "DatabaseRestoreConsumer"
        SET state='DRAIN_REQUESTED',"drainRestoreId"=${scope.operationId},"drainAttemptToken"=${scope.attemptToken}
        WHERE "instanceId"=${scope.instanceId} AND state<>'DRAINED'`;
      return tx.$queryRaw<RegisteredRestoreConsumer[]>`
        SELECT * FROM "DatabaseRestoreConsumer" WHERE "instanceId"=${scope.instanceId}
          AND "drainRestoreId"=${scope.operationId} AND "drainAttemptToken"=${scope.attemptToken} ORDER BY id`;
    });
  }

  /** Startup must recheck after connecting and before exposing any query handle. */
  async assertCanServe(scope: ManagedConsumerScope, consumer: RegisteredRestoreConsumer) {
    return this.prisma.$transaction(async (tx) => {
      const binding = await this.scope(tx, scope);
      if (binding.bindingVersion !== consumer.bindingVersion || binding.targetRef !== consumer.targetRef)
        throw new DatabaseRestoreError('RESTORE_CONSUMER_BINDING_MISMATCH');
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT c.id FROM "DatabaseRestoreConsumer" c
        WHERE c.id=${consumer.id} AND c."instanceId"=${scope.instanceId} AND c.uid=${consumer.uid}
        AND c.generation=${consumer.generation} AND c.state='ACTIVE' AND c."leaseUntil" > clock_timestamp()
        AND c."bindingVersion"=${binding.bindingVersion} AND c."targetRef" IS NOT DISTINCT FROM ${binding.targetRef}
        AND NOT EXISTS (SELECT 1 FROM "DatabaseRestoreExecution" WHERE "activeLock"=${scope.instanceId})`;
      if (rows.length !== 1) throw new DatabaseRestoreError('RESTORE_APPLICATION_QUIESCED');
    });
  }

  /** Only trusted drain drivers may acknowledge. A stop request or lease expiry is insufficient. */
  async assertDrainRequested(scope: RestoreScope, consumer: RegisteredRestoreConsumer) {
    return this.prisma.$transaction(async (tx) => {
      await this.scope(tx, scope);
      await this.owner(tx, scope);
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "DatabaseRestoreConsumer"
        WHERE id=${consumer.id} AND "instanceId"=${scope.instanceId} AND uid=${consumer.uid}
        AND kind=${consumer.kind} AND "targetRef" IS NOT DISTINCT FROM ${consumer.targetRef} AND generation=${consumer.generation} AND "bindingVersion"=${consumer.bindingVersion}
        AND "drainRestoreId"=${scope.operationId} AND "drainAttemptToken"=${scope.attemptToken}
        AND "leaseUntil" > clock_timestamp() AND state IN ('DRAIN_REQUESTED','DRAINED')`;
      if (rows.length !== 1) throw new DatabaseRestoreError('RESTORE_CONSUMER_DRAIN_MISMATCH');
    });
  }

  async confirmDrained(
    scope: RestoreScope,
    consumer: Pick<RegisteredRestoreConsumer, 'id' | 'uid' | 'generation' | 'bindingVersion' | 'targetRef' | 'kind'>,
    observedPodUid?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.scope(tx, scope);
      await this.owner(tx, scope);
      const changed =
        await tx.$executeRaw`UPDATE "DatabaseRestoreConsumer" SET state='DRAINED',"drainedAt"=CURRENT_TIMESTAMP
        WHERE id=${consumer.id} AND "instanceId"=${scope.instanceId} AND uid=${consumer.uid} AND kind=${consumer.kind}
        AND "targetRef" IS NOT DISTINCT FROM ${consumer.targetRef} AND generation=${consumer.generation} AND "bindingVersion"=${consumer.bindingVersion}
        AND ("workspacePodBinding" IS NULL OR "workspacePodBinding"->>'podUid'=${observedPodUid ?? null})
        AND "drainRestoreId"=${scope.operationId} AND "drainAttemptToken"=${scope.attemptToken}
        AND "leaseUntil" > clock_timestamp() AND state IN ('DRAIN_REQUESTED','DRAINED')`;
      if (changed !== 1) throw new DatabaseRestoreError('RESTORE_CONSUMER_DRAIN_MISMATCH');
    });
  }

  async assertRegisteredConsumersDrained(scope: RestoreScope) {
    return this.prisma.$transaction(async (tx) => {
      await this.scope(tx, scope);
      await this.owner(tx, scope);
      const freezes = await tx.$queryRaw<
        Array<{ expectedIds: string[]; bindingVersion: number; targetRef: string | null }>
      >`
        SELECT "expectedIds","bindingVersion","targetRef" FROM "DatabaseRestoreConsumerFreeze"
        WHERE "operationId"=${scope.operationId} AND "attemptToken"=${scope.attemptToken} AND "instanceId"=${scope.instanceId}`;
      const freeze = freezes[0];
      if (!freeze) throw new DatabaseRestoreError('RESTORE_CONSUMERS_NOT_FROZEN');
      const consumers = await tx.$queryRaw<RegisteredRestoreConsumer[]>`
        SELECT * FROM "DatabaseRestoreConsumer" WHERE "instanceId"=${scope.instanceId}
        AND ("drainRestoreId"=${scope.operationId} AND "drainAttemptToken"=${scope.attemptToken} OR state<>'DRAINED')
        ORDER BY id`;
      if (
        consumers.length !== freeze.expectedIds.length ||
        consumers.some(
          (row, index) =>
            row.id !== freeze.expectedIds[index] ||
            row.state !== 'DRAINED' ||
            row.bindingVersion !== freeze.bindingVersion ||
            row.targetRef !== freeze.targetRef ||
            row.drainRestoreId !== scope.operationId ||
            row.drainAttemptToken !== scope.attemptToken,
        )
      )
        throw new DatabaseRestoreError('RESTORE_CONSUMERS_NOT_DRAINED');
      const debt = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "DatabaseRestoreAdmittedWork"
        WHERE "instanceId"=${scope.instanceId} AND "settledAt" IS NULL LIMIT 1`;
      if (debt.length) throw new DatabaseRestoreError('RESTORE_ADMITTED_WORK_PENDING');
      return {
        ...scope,
        bindingVersion: freeze.bindingVersion,
        targetRef: freeze.targetRef,
        consumers,
        registeredConsumersDrained: true as const,
        globalQuiescenceProven: false as const,
      };
    });
  }
}
