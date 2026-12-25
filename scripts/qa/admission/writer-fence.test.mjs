import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
const { PGlite } = await import(process.env.LOCAL_PGLITE_MODULE || '@electric-sql/pglite');

test('closed epoch needs a fenced writer inventory, descendant fence and exact downstream receipts across restart', async () => {
  const dir = await mkdtemp('/tmp/writer-fence-');
  let db = new PGlite(dir);
  try {
    await db.exec(await readFile('services/api/sql/deploy-admission.local.sql', 'utf8'));
    const writer = randomUUID(),
      older = randomUUID(),
      op = randomUUID(),
      project = randomUUID(),
      revision = randomUUID();
    const value = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
    await db.query('select admission_v1.start_turn($1,$2,$3)', [op, project, revision]);
    await db.query("insert into admission_v1.generation_effect values ($1,1,'accounting')", [op]);
    await db.query("select admission_v1.bind_writer($1,$2,'web')", [op, writer]);
    assert.equal(await value("select admission_v1.bind_writer($1,$2,'web')", [op, older]), false);
    await db.exec('update admission_v1.gate set accepting=false,epoch=epoch+1');
    await db.close();
    db = new PGlite(dir);
    const quiet = () => value('select qualified from admission_v1.writer_verdict');
    assert.equal(await quiet(), false);
    await db.query("insert into admission_v1.writer_inventory values ($1,'legacy',now()-interval '20 days')", [older]);
    await db.query(
      "insert into admission_v1.freeze_inventory values (1,'writer-authority', $1),(1,'terminal-authority',$2)",
      [randomUUID(), randomUUID()],
    );
    await db.query('insert into admission_v1.writer_fence values ($1,1,$2)', [writer, randomUUID()]);
    await db.query('insert into admission_v1.operation_seal values ($1,$2,1,$3)', [op, writer, randomUUID()]);
    const finish = () => value('select admission_v1.finish_observed($1,1)', [op]);
    assert.equal(await finish(), false);
    await db.query("insert into admission_v1.effect_ack values ($1,1,'accounting',$2)", [op, randomUUID()]);
    assert.equal(await finish(), true);
    await assert.rejects(db.exec('update admission_v1.gate set accepting=true'),/WRITER_FENCE_UNCONFIRMED/);
    assert.equal(await quiet(), false);
    await db.query('insert into admission_v1.writer_fence values ($1,1,$2)', [older, randomUUID()]);
    const child = randomUUID();
    await db.query("insert into admission_v1.writer_inventory values ($1,'descendant',now())", [child]);
    assert.equal(await quiet(), false);
    await db.query(
      "insert into admission_v1.freeze_inventory values (1,'writer-authority',$1),(1,'terminal-authority',$2)",
      [randomUUID(), randomUUID()],
    );
    assert.equal(await quiet(), false);
    await db.query('insert into admission_v1.writer_fence values ($1,1,$2)', [child, randomUUID()]);
    assert.equal(await quiet(), true);
    await db.query('update admission_v1.writer_inventory set last_seen=now() where incarnation=$1', [child]);
    await db.query(
      "insert into admission_v1.freeze_inventory values (1,'writer-authority',$1),(1,'terminal-authority',$2)",
      [randomUUID(), randomUUID()],
    );
    assert.equal(await quiet(), false);
    await db.query('delete from admission_v1.freeze_inventory where authority=$1', ['terminal-authority']);
    assert.equal(await quiet(), false);
    await assert.rejects(db.query("insert into admission_v1.generation_effect values ($1,2,'accounting')", [op]));
    await db.exec('update admission_v1.gate set epoch=epoch+1');
    assert.equal(await quiet(), false);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
