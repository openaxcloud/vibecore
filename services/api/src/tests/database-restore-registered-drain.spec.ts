import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import type { DatabaseClient } from '@vibecore/database';
import { expect, it } from 'vitest';
import { RestoreConsumerRegistry } from '../database-restore-consumer-registry.js';
import { drainRegisteredWorkload } from '../database-restore-consumer-drain.js';

it('freezes two admitted workloads and requires both bound receipts and settled work', async () => {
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
    for (const migration of ['0094_database_restore_admitted_work', '0095_database_restore_consumers']) {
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
  } finally {
    await db.close();
  }
}, 30000);
