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
