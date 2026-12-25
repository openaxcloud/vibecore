import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

const migration = (name: string) =>
  readFile(
    new URL('../../../../packages/database/prisma/migrations/' + name + '/migration.sql', import.meta.url),
    'utf8',
  );

/*
 * SQL effects of workspace termination, project soft deletion/restoration and final project/organization deletion.
 * Use only fixture tables; the parent foreign keys come from the actual migration files.
 */
it.each([false, true])(
  'checks scoped parent cleanup with 0096 installed = %s',
  async (installed) => {
    const db = new PGlite();

    try {
      await db.exec(`
      CREATE TABLE "Organization" (id text PRIMARY KEY);
      CREATE TABLE "Project" (id text PRIMARY KEY, "organizationId" text, "deletedAt" timestamp);
      CREATE TABLE "Workspace" (id text PRIMARY KEY, "projectId" text, status text);
      CREATE TABLE "DatabaseInstance" (id text PRIMARY KEY, "projectId" text, "organizationId" text, "activeTargetRef" text);
      CREATE TABLE "DatabaseRestore" (id text PRIMARY KEY, "databaseInstanceId" text REFERENCES "DatabaseInstance" ON DELETE CASCADE);
      CREATE TABLE "DatabaseRestoreExecution" ("restoreId" text REFERENCES "DatabaseRestore" ON DELETE CASCADE, "activeLock" text, phase text, "pendingFenceTokens" text[]);
    `);

      const init = await migration('0001_init');
      const scaffold = await migration('0040_database_pitr_scaffold');

      for (const [ddl, constraint] of [
        [init, 'Project_organizationId_fkey'],
        [init, 'Workspace_projectId_fkey'],
        [scaffold, 'DatabaseInstance_projectId_fkey'],
      ]) {
        const statement = ddl.match(new RegExp('ALTER TABLE "[^"]+"\\s+ADD CONSTRAINT "' + constraint + '"[^;]+;'));
        expect(statement).toBeTruthy();
        await db.exec(statement![0]);
      }

      for (const m of ['0094_database_restore_admitted_work', '0095_database_restore_consumers']) {
        await db.exec(await migration(m));
      }

      for (const id of ['a', 'b']) {
        await db.query('INSERT INTO "Organization" VALUES ($1)', [id]);
        await db.query('INSERT INTO "Project" VALUES ($1,$1,NULL)', [id]);
        await db.query('INSERT INTO "Workspace" VALUES ($1,$1,\'ACTIVE\')', [id]);
        await db.query('INSERT INTO "DatabaseInstance" VALUES ($1,$1,$1,NULL)', [id]);
        await db.query('INSERT INTO "DatabaseRestore" VALUES ($1,$1)', [id]);
        await db.query(`INSERT INTO "DatabaseRestoreExecution" VALUES ($1,$1,'QUIESCING','{}')`, [id]);
        await db.query(
          `INSERT INTO "DatabaseRestoreConsumer" (id,"instanceId","bindingVersion",kind,uid,generation,"leaseUntil","drainRestoreId","drainAttemptToken") VALUES ($1,$1,0,'workload',$1,'gen',CURRENT_TIMESTAMP,$1,'attempt')`,
          [id],
        );
        await db.query(`INSERT INTO "DatabaseRestoreConsumerFreeze" VALUES ($1,'attempt',$1,0,NULL,ARRAY[$1])`, [id]);
        await db.query(
          `INSERT INTO "DatabaseRestoreAdmittedWork" (id,"instanceId","projectId","organizationId",environment,"bindingVersion","ownerIncarnation") VALUES ($1,$1,$1,$1,'development',0,'worker')`,
          [id],
        );
      }

      if (installed) {
        await db.exec(await migration('0096_restore_workspace_pod_binding'));
        await db.exec(`UPDATE "DatabaseRestoreConsumer" SET "workspacePodBinding"='{"podUid":"pod-a"}' WHERE id='a'`);
        await expect(
          db.exec(`UPDATE "DatabaseRestoreConsumer" SET "workspacePodBinding"=NULL WHERE id='a'`),
        ).rejects.toThrow('immutable');
      }

      await db.exec(`UPDATE "Workspace" SET status='DELETED' WHERE id='a';
`);

      const counts = async (id: string) =>
        Promise.all(
          ['DatabaseRestoreConsumer', 'DatabaseRestoreConsumerFreeze', 'DatabaseRestoreAdmittedWork'].map(
            async (table) => (await db.query('SELECT 1 FROM "' + table + '" WHERE "instanceId"=$1', [id])).rows.length,
          ),
        );
      expect(await counts('a')).toEqual([1, 1, 1]);

      for (const [id, parent] of [
        ['a', 'Project'],
        ['b', 'Organization'],
      ]) {
        const remove = () => db.query('DELETE FROM "' + parent + '" WHERE id=$1', [id]);
        await expect(remove()).rejects.toMatchObject({ code: '23503' });
        await db.query(
          `UPDATE "DatabaseRestoreConsumer" SET state='DRAINED',"drainedAt"=CURRENT_TIMESTAMP WHERE id=$1`,
          [id],
        );
        await db.query(
          `UPDATE "DatabaseRestoreExecution" SET "activeLock"=NULL,phase='COMPLETED' WHERE "restoreId"=$1`,
          [id],
        );
        await expect(remove()).rejects.toMatchObject({ code: '23503' }); // Open work still blocks the final delete.
        await db.query(`UPDATE "DatabaseRestoreAdmittedWork" SET "settledAt"=CURRENT_TIMESTAMP WHERE id=$1`, [id]);
        expect(await counts(id)).toEqual([1, 1, 1]); // Completing a restore alone never deletes history.
        await db.query('UPDATE "Project" SET "deletedAt"=CURRENT_TIMESTAMP WHERE id=$1', [id]);
        await db.query('UPDATE "Project" SET "deletedAt"=NULL WHERE id=$1', [id]);
        expect(await counts(id)).toEqual([1, 1, 1]);
        await expect(db.query('DELETE FROM "DatabaseInstance" WHERE id=$1', [id])).rejects.toMatchObject({
          code: '23503',
        });

        if (installed) {
          await db.query(
            `UPDATE "DatabaseRestoreExecution" SET "pendingFenceTokens"=ARRAY['pending'] WHERE "restoreId"=$1`,
            [id],
          );
          await expect(remove()).rejects.toMatchObject({ code: '23503' });
          await db.query(`UPDATE "DatabaseRestoreExecution" SET "pendingFenceTokens"='{}' WHERE "restoreId"=$1`, [id]);
          expect(await counts(id)).toEqual([1, 1, 1]);
        }

        if (installed && id === 'a') {
          // A logical data replay inserts the saved row, including its bound UID.
          await db.exec(`CREATE TEMP TABLE saved_consumer AS SELECT * FROM "DatabaseRestoreConsumer" WHERE id='a'`);
        }

        if (installed) {
          await remove();
        } else {
          await expect(remove()).rejects.toMatchObject({ code: '23503' });

          // Existing synthetic repository cleanup explicitly deletes scoped children before the parent.
          for (const table of [
            'DatabaseRestoreConsumerFreeze',
            'DatabaseRestoreConsumer',
            'DatabaseRestoreAdmittedWork',
          ]) {
            await db.query('DELETE FROM "' + table + '" WHERE "instanceId"=$1', [id]);
          }
          await remove();
        }

        expect(await counts(id)).toEqual([0, 0, 0]);
        expect((await db.query('SELECT id FROM "Workspace" WHERE id=$1', [id])).rows).toEqual([]);

        if (installed && id === 'a') {
          await db.exec(`INSERT INTO "Project" VALUES ('a','a',NULL);
            INSERT INTO "DatabaseInstance" VALUES ('a','a','a',NULL);
            INSERT INTO "DatabaseRestoreConsumer" SELECT * FROM saved_consumer`);
          expect(
            (
              await db.query(
                `SELECT "workspacePodBinding"->>'podUid' AS uid FROM "DatabaseRestoreConsumer" WHERE id='a'`,
              )
            ).rows,
          ).toEqual([{ uid: 'pod-a' }]);
        }

        if (id === 'a') {
          expect(await counts('b')).toEqual([1, 1, 1]);
        }
      }
    } finally {
      await db.close();
    }
  },
  60000,
);
