import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const { PGlite } = await import(process.env.LOCAL_PGLITE_MODULE || '@electric-sql/pglite');
const schema = await readFile('services/api/sql/deploy-admission.local.sql', 'utf8');
const rollback = await readFile('services/api/sql/deploy-admission.rollback.local.sql', 'utf8');
test('an empty census cannot reopen or roll back the registry', async () => {
  const db = new PGlite();

  try {
    await db.exec(schema);
    await db.exec('update admission_v1.gate set accepting=false,epoch=1');
    await assert.rejects(db.exec('update admission_v1.gate set accepting=true'), /UNCONFIRMED/);
    await assert.rejects(db.exec(rollback), /ROLLBACK_REQUIRES/);
    await db.exec('ROLLBACK');
  } finally {
    await db.close();
  }
});

test('paused and delayed work block the queue verdict; even complete zero samples cannot fence future writes', async () => {
  const db = new PGlite();

  try {
    await db.exec(schema);
    await db.exec(`UPDATE admission_v1.gate SET accepting=false,epoch=1;
      INSERT INTO admission_v1.writer_inventory VALUES(gen_random_uuid(),'worker',now());
      INSERT INTO admission_v1.writer_fence SELECT incarnation,1,gen_random_uuid() FROM admission_v1.writer_inventory;
      INSERT INTO admission_v1.freeze_inventory VALUES(1,'writer-authority',gen_random_uuid()),(1,'terminal-authority',gen_random_uuid());`);

    const observe = () =>
      db.query('select observed_empty from admission_v1.queue_verdict').then((r) => r.rows[0].observed_empty);
    assert.equal(await observe(), false);
    await db.exec(`INSERT INTO admission_v1.queue_observation VALUES
      (1,'deploy-jobs',0,0,0,1,0,0,0),(1,'workspace-jobs',0,0,1,0,0,0,0),(1,'enterprise-jobs',0,0,0,0,0,0,0)`);
    assert.equal(await observe(), false);
    await db.exec('update admission_v1.queue_observation set paused=0,delayed=0');
    assert.equal(await observe(), true);
    assert.deepEqual((await db.query('select qualified from admission_v1.freeze_verdict')).rows, [
      { qualified: false },
    ]);
    await assert.rejects(db.exec('update admission_v1.gate set accepting=true'), /UNCONFIRMED/);
  } finally {
    await db.close();
  }
});
