import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { GenerationAdmission } from '../../../app/lib/.server/generation-admission.server.ts';
const { PGlite } = await import(process.env.LOCAL_PGLITE_MODULE || '@electric-sql/pglite');
test('generation and deployment share the gate; an unconfirmed turn survives duplicate delivery', async () => {
  const db = new PGlite();
  try {
    await db.exec(
      await readFile(new URL('../../../services/api/sql/deploy-admission.local.sql', import.meta.url), 'utf8'),
    );
    const project = randomUUID(),
      revision = randomUUID(),
      id = randomUUID();
    const make = (key, confirmed) =>
      new GenerationAdmission(
        async () => ({ id: key, scope: project, revision }),
        (s, a) => db.query(s, a),
        confirmed,
      );
    const req = new Request('http://localhost');
    const receipt = await make(id).begin(req, {});
    assert.equal(typeof receipt.afterTerminal, 'function');
    assert.equal((await make(id).begin(req, {})).code, 'GENERATION_ALREADY_OR_UNCONFIRMED');
    await db.exec('UPDATE admission_v1.gate SET accepting=false,epoch=epoch+1');
    assert.equal((await make(randomUUID()).begin(req, {})).code, 'GENERATION_ADMISSION_CLOSED');
    await receipt.afterTerminal();
    assert.equal((await db.query('select quiet from admission_v1.deploy_quiet')).rows[0].quiet, false);
    await assert.rejects(db.exec('update admission_v1.gate set accepting=true'), /NOT_QUIET/);
  } finally {
    await db.close();
  }
});

test('a lost admission reply cannot leave a generation eligible for queue recovery', async () => {
  const db = new PGlite();
  try {
    await db.exec(
      await readFile(new URL('../../../services/api/sql/deploy-admission.local.sql', import.meta.url), 'utf8'),
    );
    const id = randomUUID();
    const project = randomUUID();
    const revision = randomUUID();
    const start = async (op, scope, version) =>
      (await db.query('select admission_v1.start_turn($1,$2,$3) as decision', [op, scope, version])).rows[0].decision;
    assert.equal(await start(id, project, revision), 'accepted');
    assert.deepEqual((await db.query('select state from admission_v1.operation')).rows, [{ state: 'running' }]);
    assert.equal(await start(id, project, revision), 'existing');
    assert.equal(await start(id, project, randomUUID()), 'conflict');
    await db.exec('update admission_v1.gate set accepting=false');
    assert.equal(await start(randomUUID(), project, revision), 'closed');
    assert.equal((await db.query('select quiet from admission_v1.deploy_quiet')).rows[0].quiet, false);
  } finally {
    await db.close();
  }
});

test('only previously admitted cron payloads can run after closure and only once', async () => {
  const db = new PGlite();
  try {
    await db.exec(
      await readFile(new URL('../../../services/api/sql/deploy-admission.local.sql', import.meta.url), 'utf8'),
    );
    const id = randomUUID(),
      scope = randomUUID(),
      body = randomUUID();
    await db.query("select admission_v1.accept($1,'queue',$2,$3)", [id, scope, body]);
    await db.exec('update admission_v1.gate set accepting=false');
    const claim = async (args) =>
      (await db.query('select admission_v1.claim_cron($1,$2,$3) as claimed', args)).rows[0].claimed;
    assert.equal(await claim([randomUUID(), scope, body]), false);
    assert.equal(await claim([id, scope, randomUUID()]), false);
    assert.equal(await claim([id, scope, body]), true);
    assert.equal(await claim([id, scope, body]), false);
    assert.equal((await db.query('select quiet from admission_v1.deploy_quiet')).rows[0].quiet, false);
  } finally {
    await db.close();
  }
});
