import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { PGlite } = await import(process.argv[2]);
const db = new PGlite();
const load = async (path) => readFile(new URL(path, import.meta.url), 'utf8');
const snap = `INSERT INTO "DatabaseSnapshot" VALUES ('s','one','auto')`;
const ticket = '00000000-0000-4000-8000-000000000001';
const newTicket = '00000000-0000-4000-8000-000000000002';
const insertClaim = `INSERT INTO "DailyBackupAttempt" ("snapshotId","instanceId","projectId","organizationId",environment,"bindingVersion","sourceUid",ticket) VALUES ('s','one','p','o','development',0,'uid',$1)`;
const intent = `INSERT INTO "DatabaseBackupProvenance" VALUES ('s','one','p','o','development',0,'uid')`;

try {
  await db.exec(await load('fixture.sql'));
  await assert.rejects(db.exec(await load('up.sql')), /SYNTHETIC_DAILY_BENCH_REQUIRED/);
  await db.exec('ROLLBACK');
  await db.exec("SET vibecore.synthetic_daily_bench = 'on'");

  await db.exec(await load('up.sql'));
  await db.exec(await load('down.sql'));

  await db.exec(await load('up.sql'));
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.exec(snap);
      await tx.query(insertClaim, ['not-a-uuid']);
    }),
  );
  assert.equal((await db.query('SELECT FROM "DatabaseSnapshot"')).rows.length, 0);
  await db.transaction(async (tx) => {
    await tx.exec(snap);
    await tx.query(insertClaim, [ticket]);
  });
  await assert.rejects(db.exec(intent), /DAILY_ATTEMPT_HELD/);
  await assert.rejects(db.exec(`INSERT INTO "DatabaseSnapshot" VALUES ('dupe','one','auto')`), /DAILY_ATTEMPT_HELD/);
  await db.exec(`INSERT INTO "DatabaseSnapshot" VALUES ('old','other','auto')`);
  assert.deepEqual((await db.query('DELETE FROM "DatabaseSnapshot" RETURNING id')).rows, []);
  await assert.rejects(db.exec(`INSERT INTO "DatabaseSnapshot" VALUES ('again','other','auto')`), /DAILY_ATTEMPT_HELD/);
  await db.exec(`UPDATE "DailyBackupAttempt" SET phase='REFUSED_BEFORE_INTENT' WHERE phase='CLAIMED'`);

  const claim = () =>
    db.query(
      `UPDATE "DailyBackupAttempt" SET ticket=$1,attempt=2,phase='CLAIMED' WHERE attempt=1 AND phase='REFUSED_BEFORE_INTENT' RETURNING attempt`,
      [newTicket],
    );
  assert.deepEqual(
    (await Promise.all([claim(), claim()])).flatMap((r) => r.rows),
    [{ attempt: 2 }],
  );

  const dispatch = (t, sql) =>
    db.transaction(async (tx) => {
      await tx.query("SELECT set_config('vibecore.daily_ticket',$1,true)", [t]);
      await tx.exec(sql);
    });
  await assert.rejects(dispatch(ticket, intent), /DAILY_ATTEMPT_HELD/);
  await assert.rejects(dispatch(newTicket, intent.replace("'uid'", "'other'")), /DAILY_ATTEMPT_HELD/);
  await dispatch(newTicket, intent);
  assert.deepEqual((await db.query('SELECT phase FROM "DailyBackupAttempt"')).rows, [{ phase: 'INTENT' }]);
  await assert.rejects(dispatch(newTicket, intent), /DAILY_ATTEMPT_HELD/);
  await assert.rejects(db.exec(await load('down.sql')), /DAILY_ATTEMPTS_REQUIRE_RETENTION/);
  await db.exec('ROLLBACK');
  assert.equal((await db.query('SELECT FROM "DatabaseBackupProvenance"')).rows.length, 1);
  console.log('Synthetic embedded SQL transaction, rollback, competing claims, retention and intent fences passed');
} finally {
  await db.close();
}
