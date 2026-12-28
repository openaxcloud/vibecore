import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Invoke with the installed PGlite module URL. No connection string is accepted.
const { PGlite } = await import(process.argv[2]);
const db = new PGlite();
const sql = (file) => readFile(new URL(file, import.meta.url), 'utf8');

try {
  await db.exec(`CREATE TABLE "Project" (id text PRIMARY KEY, "organizationId" text, "deletedAt" timestamp, "runtimeDeletionPending" boolean);
    CREATE TABLE "DatabaseSnapshot" (id text PRIMARY KEY, "databaseInstanceId" text, kind text);
    CREATE TABLE "DatabaseInstance" (id text PRIMARY KEY, "projectId" text, "organizationId" text, environment text, "bindingVersion" integer, "activeTargetRef" text, status text);
    CREATE TABLE "DatabaseBackupProvenance" ("projectId" text, environment text, "snapshotId" text);
    INSERT INTO "Project" VALUES ('project','org',NULL,false);
    INSERT INTO "DatabaseInstance" VALUES ('instance','project','org','production',7,NULL,'ACTIVE');
    INSERT INTO "DatabaseSnapshot" VALUES ('new','instance','auto'),('legacy','instance','auto');`);
  await db.exec(await sql('proposed.sql'));

  const statement = await sql('transition.sql');
  const scope = ['new', 'instance', 'project', 'org', 'production', 7, 'uid'];

  const change = async (action, attempt, overrides = {}) => {
    const tuple = Object.assign([...scope], overrides);
    const result = await db.transaction((tx) => tx.query(statement, [...tuple, action, attempt]));

    return result.rows.map((row) => row.attempt);
  };
  await db.query(
    `INSERT INTO "DailyBackupAttempt"
    ("snapshotId","instanceId","projectId","organizationId",environment,"bindingVersion","sourceUid")
    VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    scope,
  );
  assert.deepEqual(await change('claim', 1), []);
  assert.deepEqual(await change('refuse', 1, { 0: 'legacy' }), []);
  assert.deepEqual(await change('refuse', 1), [1]);

  for (const [index, value] of [
    [1, 'changed'],
    [2, 'other'],
    [3, 'other'],
    [4, 'development'],
    [5, 8],
    [6, 'replacement'],
  ]) {
    assert.deepEqual(await change('claim', 1, { [index]: value }), []);
  }

  await db.exec('UPDATE "DatabaseInstance" SET "bindingVersion" = 8');
  assert.deepEqual(await change('claim', 1), []);
  await db.exec('UPDATE "DatabaseInstance" SET "bindingVersion" = 7');

  const claims = await Promise.all([change('claim', 1), change('claim', 1)]);
  assert.deepEqual(claims.flat(), [2]);
  assert.deepEqual(await change('refuse', 1), []);
  assert.deepEqual(await change('claim', 2), []);
  await db.query('INSERT INTO "DatabaseBackupProvenance" VALUES ($1,$2,$3)', [scope[2], scope[4], scope[0]]);
  assert.deepEqual(await change('refuse', 2), []);
  assert.deepEqual(await change('claim', 2), []);
  console.log('PGlite transaction contract passed');
} finally {
  await db.close();
}
