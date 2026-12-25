import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import type { DatabaseClient } from '@vibecore/database';
import { expect, it } from 'vitest';
import { RestoreConsumerRegistry } from '../database-restore-consumer-registry.js';
import {
  bindWorkspaceConsumer,
  drainWorkspaceConsumer,
  type WorkspaceLifecyclePort,
} from '#test-source/database-restore-workspace-lifecycle';
import { drainRegisteredWorkload } from '../database-restore-consumer-drain.js';

async function withRegistry(
  run: (db: PGlite, registry: RestoreConsumerRegistry, recreate: () => RestoreConsumerRegistry) => Promise<void>,
) {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE "Project" (id text primary key, "organizationId" text, "deletedAt" timestamp, "runtimeDeletionPending" boolean);
      CREATE TABLE "DatabaseInstance" (id text primary key, "projectId" text, "organizationId" text, environment text, status text, "bindingVersion" int, "activeTargetRef" text);
      CREATE TABLE "DatabaseRestore" (id text, "databaseInstanceId" text);
      CREATE TABLE "DatabaseRestoreExecution" ("restoreId" text, "activeLock" text, "runnerToken" text, phase text, "pendingFenceTokens" text[], "expectedBindingVersion" int, "sourceTargetRef" text);
      INSERT INTO "Project" VALUES ('p','org',null,false);
      INSERT INTO "DatabaseInstance" VALUES ('i','p','org','development','ACTIVE',3,'source');
    `);

    for (const migration of [
      '0094_database_restore_admitted_work',
      '0095_database_restore_consumers',
      '0096_restore_workspace_pod_binding',
    ]) {
      await db.exec(
        await readFile(
          new URL('../../../../packages/database/prisma/migrations/' + migration + '/migration.sql', import.meta.url),
          'utf8',
        ),
      );
    }
    // Execute the registry's actual parameterized SQL in an isolated WASM database.
    const client = {
      $transaction: (callback: (tx: unknown) => Promise<unknown>) =>
        db.transaction(async (tx) => {
          const query = (parts: TemplateStringsArray, ...values: unknown[]) =>
            tx.query(
              parts.reduce((sql, part, i) => sql + (i ? '$' + i : '') + part, ''),
              values,
            );
          return callback({
            $queryRaw: async (...args: Parameters<typeof query>) => (await query(...args)).rows,
            $executeRaw: async (...args: Parameters<typeof query>) => (await query(...args)).affectedRows,
          });
        }),
    };
    const registry = new RestoreConsumerRegistry(client as unknown as DatabaseClient);
    await run(db, registry, () => new RestoreConsumerRegistry(client as unknown as DatabaseClient));
  } finally {
    await db.close();
  }
}

it('freezes two admitted workloads and requires both bound receipts and settled work', async () => {
  await withRegistry(async (db, registry) => {
    const scope = {
      operationId: 'op',
      instanceId: 'i',
      projectId: 'p',
      organizationId: 'org',
      environment: 'development',
      attemptToken: 'try',
    } as const;
    const input = {
      bindingVersion: 3,
      targetRef: 'source',
      kind: 'workload',
      generation: 'g',
      leaseUntil: new Date(Date.now() + 60000),
    } as const;
    for (const uid of ['first', 'second']) {
      const consumer = await registry.admit(scope, { ...input, uid });
      if (uid === 'second') {
        await db.query(
          `UPDATE "DatabaseRestoreConsumer" SET "leaseUntil"=clock_timestamp() - interval '1 second' WHERE id=$1`,
          [consumer.id],
        );
        await expect(
          registry.renew(
            scope,
            consumer,
            async () => ({ uid, generation: consumer.generation, state: 'running' }),
            new Date(input.leaseUntil.getTime() + 60_000),
          ),
        ).rejects.toMatchObject({ code: 'RESTORE_CONSUMER_RENEWAL_REFUSED' });
        expect(
          (await db.query('SELECT state,"drainedAt" FROM "DatabaseRestoreConsumer" WHERE id=$1', [consumer.id])).rows,
        ).toEqual([{ state: 'ACTIVE', drainedAt: null }]);
        await expect(registry.assertCanServe(scope, consumer)).rejects.toThrow('QUIESCED');
        await db.query('UPDATE "DatabaseRestoreConsumer" SET "leaseUntil"=$1 WHERE id=$2', [
          input.leaseUntil,
          consumer.id,
        ]);
      }
      await registry.assertCanServe(scope, consumer);
    }
    await db.exec(`INSERT INTO "DatabaseRestore" VALUES ('op','i');
      INSERT INTO "DatabaseRestoreExecution" VALUES ('op','i','try','QUIESCING','{}',3,'source');
      INSERT INTO "DatabaseRestoreAdmittedWork" (id,"instanceId","projectId","organizationId",environment,"bindingVersion","ownerIncarnation") VALUES ('w','i','p','org','development',3,'owner');`);
    await expect(registry.assertRegisteredConsumersDrained(scope)).rejects.toThrow('NOT_FROZEN');
    const rows = await registry.freeze(scope);
    expect(rows).toHaveLength(2);
    await expect(registry.admit(scope, { ...input, uid: 'queued' })).rejects.toThrow('ALREADY_RUNNING');
    for (const row of rows) {
      const driver = {
        excludeStarts: async () => ({
          ...scope,
          uid: row.uid,
          generation: row.generation,
          bindingVersion: row.bindingVersion,
          targetRef: row.targetRef,
          startsExcluded: true as const,
        }),
        observe: async () => 'terminated' as const,
        stop: async () => {
          throw new Error('already stopped');
        },
      };
      await expect(
        drainRegisteredWorkload(registry, scope, row, { ...driver, observe: async () => 'unknown' }),
      ).rejects.toThrow('STOP_UNCONFIRMED');
      await expect(registry.confirmDrained(scope, { ...row, targetRef: 'other' })).rejects.toThrow('DRAIN_MISMATCH');
      await drainRegisteredWorkload(registry, scope, row, driver);
      if (row === rows[0])
        await expect(registry.assertRegisteredConsumersDrained(scope)).rejects.toThrow('NOT_DRAINED');
    }
    await expect(registry.assertRegisteredConsumersDrained(scope)).rejects.toThrow('WORK_PENDING');
    await db.exec(`UPDATE "DatabaseRestoreAdmittedWork" SET "settledAt"=CURRENT_TIMESTAMP WHERE id='w'`);
    expect(await registry.freeze(scope)).toHaveLength(2);
    const receipt = await registry.assertRegisteredConsumersDrained(scope);
    expect(receipt).toMatchObject({ ...scope, bindingVersion: 3, targetRef: 'source', globalQuiescenceProven: false });
    expect(receipt.consumers).toEqual(
      rows.map((row) =>
        expect.objectContaining({
          id: row.id,
          uid: row.uid,
          generation: 'g',
          instanceId: 'i',
          drainRestoreId: 'op',
          drainAttemptToken: 'try',
          bindingVersion: 3,
          targetRef: 'source',
          state: 'DRAINED',
        }),
      ),
    );
  });
}, 30000);

it('keeps both instance receipts and their work debts independent while A is frozen', async () => {
  await withRegistry(async (db, registry, recreate) => {
    const a = {
      instanceId: 'i',
      projectId: 'p',
      organizationId: 'org',
      environment: 'development',
      operationId: 'restore-a',
      attemptToken: 'attempt-a',
    } as const;
    const b = {
      ...a,
      instanceId: 'i-b',
      environment: 'production',
      operationId: 'restore-b',
      attemptToken: 'attempt-b',
    } as const;
    type Scope = typeof a | typeof b;
    const first = {
      bindingVersion: 3,
      targetRef: 'source',
      uid: 'worker-a',
      generation: 'gen-a',
      kind: 'workload',
      leaseUntil: new Date(Date.now() + 300_000),
    } as const;
    const second = {
      ...first,
      bindingVersion: 7,
      targetRef: 'source-b',
      uid: 'worker-b',
      generation: 'gen-b',
    } as const;
    await db.query(`INSERT INTO "DatabaseInstance" VALUES ($1,$2,$3,$4,'ACTIVE',$5,$6)`, [
      b.instanceId,
      b.projectId,
      b.organizationId,
      b.environment,
      second.bindingVersion,
      second.targetRef,
    ]);

    // Synthetic journal, work-owner and lifecycle observations. Registry decisions use its actual SQL.
    async function beginFreeze(scope: Scope, binding: typeof first | typeof second) {
      await db.query('INSERT INTO "DatabaseRestore" VALUES ($1,$2)', [scope.operationId, scope.instanceId]);
      await db.query(`INSERT INTO "DatabaseRestoreExecution" VALUES ($1,$2,$3,'QUIESCING','{}',$4,$5)`, [
        scope.operationId,
        scope.instanceId,
        scope.attemptToken,
        binding.bindingVersion,
        binding.targetRef,
      ]);
      return registry.freeze(scope);
    }
    async function recordWork(id: string, scope: Scope, binding: typeof first | typeof second) {
      await db.query(
        `INSERT INTO "DatabaseRestoreAdmittedWork"
        (id,"instanceId","projectId","organizationId",environment,"bindingVersion","targetRef","ownerIncarnation")
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          id,
          scope.instanceId,
          scope.projectId,
          scope.organizationId,
          scope.environment,
          binding.bindingVersion,
          binding.targetRef,
          binding.uid,
        ],
      );
    }
    async function settle(id: string, scope: Scope) {
      const result = await db.query(
        `UPDATE "DatabaseRestoreAdmittedWork" SET "settledAt"=CURRENT_TIMESTAMP
        WHERE id=$1 AND "instanceId"=$2 AND "settledAt" IS NULL RETURNING id`,
        [id, scope.instanceId],
      );
      expect(result.rows).toEqual([{ id }]);
    }
    async function outstanding() {
      const result = await db.query<{ id: string }>(
        'SELECT id FROM "DatabaseRestoreAdmittedWork" WHERE "settledAt" IS NULL ORDER BY id',
      );
      return result.rows.map((row) => row.id);
    }

    const admittedA = await registry.admit(a, first);
    const aliveA = { uid: first.uid, generation: first.generation, state: 'running' as const };
    const nextLease = new Date(first.leaseUntil.getTime() + 60_000);

    for (const observation of [
      { ...aliveA, state: 'unknown' as const },
      { ...aliveA, generation: 'retired' },
    ]) {
      await expect(registry.renew(a, admittedA, async () => observation, nextLease)).rejects.toMatchObject({
        code: 'RESTORE_CONSUMER_RENEWAL_REFUSED',
      });
    }

    const retired = { ...admittedA, generation: 'retired' };
    await expect(
      registry.renew(a, retired, async () => ({ ...aliveA, generation: retired.generation }), nextLease),
    ).rejects.toMatchObject({ code: 'RESTORE_CONSUMER_RENEWAL_REFUSED' });

    const workerA = await registry.renew(a, admittedA, async () => aliveA, nextLease);
    expect(workerA).toMatchObject({ ...admittedA, leaseUntil: nextLease });
    await registry.assertCanServe(a, workerA);

    const labels = {
      'vibecore.ai/workspace-id': workerA.uid,
      'vibecore.ai/org-id': a.organizationId,
      'vibecore.ai/project-id': a.projectId,
    };
    const pod = {
      admissionGeneration: workerA.generation,
      metadata: { uid: 'synthetic-pod-a', labels },
      state: 'running' as 'running' | 'terminated' | 'unknown',
    };

    let replacementsExcluded = false;
    let stops = 0;

    const lifecycle: WorkspaceLifecyclePort = {
      observe: async () => pod,
      excludeStarts: async (uid, generation, podUid, scope) => ({
        ...scope,
        uid,
        generation,
        podUid,
        startsExcluded: true,
        replacementsExcluded,
      }),
      stop: async (podUid, attempt) => {
        expect(podUid).toBe(pod.metadata.uid);
        expect(attempt).toEqual(a);
        stops++;
        pod.state = 'terminated';
      },
    };
    await bindWorkspaceConsumer(registry, a, workerA, lifecycle);
    await bindWorkspaceConsumer(registry, a, workerA, lifecycle);
    pod.metadata.uid = 'replacement-pod';
    await expect(bindWorkspaceConsumer(registry, a, workerA, lifecycle)).rejects.toMatchObject({
      code: 'RESTORE_CONSUMER_HANDLE_MISMATCH',
    });
    pod.metadata.uid = 'synthetic-pod-a';
    await recordWork('a-held', a, first);
    expect((await beginFreeze(a, first)).map((row) => row.id)).toEqual([workerA.id]);

    await expect(
      registry.renew(a, workerA, async () => aliveA, new Date(nextLease.getTime() + 1)),
    ).rejects.toMatchObject({
      code: 'RESTORE_CONSUMER_RENEWAL_REFUSED',
    });

    const admittedB = await registry.admit(b, second);

    const workerB = await registry.renew(
      b,
      admittedB,
      async () => ({ uid: second.uid, generation: second.generation, state: 'running' }),
      nextLease,
    );
    await registry.assertCanServe(b, workerB);
    await recordWork('b-held', b, second);
    await recordWork('b-completed', b, second);
    await settle('b-completed', b);
    expect(await outstanding()).toEqual(['a-held', 'b-held']);

    const restartedRegistry = recreate();
    const [frozenA] = await restartedRegistry.freeze(a);
    const drain = () => drainWorkspaceConsumer(restartedRegistry, a, frozenA, { ...lifecycle });
    await expect(restartedRegistry.confirmDrained(a, frozenA)).rejects.toMatchObject({
      code: 'RESTORE_CONSUMER_DRAIN_MISMATCH',
    });
    await expect(drain()).rejects.toMatchObject({ code: 'RESTORE_WORKLOAD_START_FENCE_UNCONFIRMED' });
    replacementsExcluded = true;
    pod.metadata.uid = 'replacement-pod';
    await expect(drain()).rejects.toMatchObject({ code: 'RESTORE_WORKLOAD_STOP_UNCONFIRMED' });
    pod.metadata.uid = 'synthetic-pod-a';
    pod.state = 'unknown';
    await expect(drain()).rejects.toMatchObject({ code: 'RESTORE_WORKLOAD_STOP_UNCONFIRMED' });
    expect(stops).toBe(0);
    pod.state = 'running';
    await expect(drain()).rejects.toMatchObject({ code: 'RESTORE_ADMITTED_WORK_PENDING' });
    expect(await outstanding()).toEqual(['a-held', 'b-held']);
    await settle('a-held', a);

    const { podUid, consumerId, ...receiptA } = await drain();
    expect({ podUid, consumerId, stops }).toEqual({ podUid: 'synthetic-pod-a', consumerId: workerA.id, stops: 1 });
    expect(await outstanding()).toEqual(['b-held']);
    await registry.assertCanServe(b, workerB);
    expect((await beginFreeze(b, second)).map((row) => row.id)).toEqual([workerB.id]);
    await registry.confirmDrained(b, workerB);
    await expect(registry.assertRegisteredConsumersDrained(b)).rejects.toMatchObject({
      code: 'RESTORE_ADMITTED_WORK_PENDING',
    });
    await settle('b-held', b);
    const receiptB = await registry.assertRegisteredConsumersDrained(b);
    for (const [scope, worker, receipt] of [
      [a, workerA, receiptA],
      [b, workerB, receiptB],
    ] as const) {
      expect(receipt).toMatchObject({
        ...scope,
        bindingVersion: worker.bindingVersion,
        targetRef: worker.targetRef,
        registeredConsumersDrained: true,
        globalQuiescenceProven: false,
      });
      expect(receipt.consumers).toEqual([
        expect.objectContaining({
          id: worker.id,
          uid: worker.uid,
          generation: worker.generation,
          instanceId: worker.instanceId,
          bindingVersion: worker.bindingVersion,
          targetRef: worker.targetRef,
          kind: worker.kind,
          drainedAt: expect.any(Date),
          state: 'DRAINED',
          drainRestoreId: scope.operationId,
          drainAttemptToken: scope.attemptToken,
        }),
      ]);
    }
    expect(await registry.assertRegisteredConsumersDrained(a)).toEqual(receiptA);
    expect(await outstanding()).toEqual([]);
  });
}, 30000);
