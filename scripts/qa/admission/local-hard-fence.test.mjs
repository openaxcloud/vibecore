import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startQualificationWriter } from './local-hard-fence.mjs';

const { PGlite } = await import(process.env.LOCAL_PGLITE_MODULE || '@electric-sql/pglite');

test('old client finishes accepted write, loses its endpoint, and cannot write through restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'owned-writer-'));
  const db = new PGlite(join(dir, 'db'));
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();

  const post = () =>
    new Promise((resolve, reject) => {
      const req = request({ method: 'POST', socketPath: join(dir, 'writer.sock'), path: '/', agent: false }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end();
    });

  let server;

  try {
    await db.exec('create table writes(id integer primary key)');
    server = await startQualificationWriter(dir, async () => {
      entered.resolve();
      await release.promise;
      await db.exec('insert into writes values(1)');
    });

    const accepted = post();
    await entered.promise;

    const sealed = server.fence();

    let finished = false;
    sealed.then(() => {
      finished = true;
    });
    await assert.rejects(post(), (error) => ['ENOENT', 'ECONNREFUSED'].includes(error.code));
    assert.equal(finished, false);
    release.resolve();
    assert.equal(await accepted, 204);
    await sealed;
    assert.equal((await db.query('select count(*)::int as n from writes')).rows[0].n, 1);
    await assert.rejects(
      startQualificationWriter(dir, async () => assert.fail()),
      /FENCED/,
    );
    await assert.rejects(post(), (error) => ['ENOENT', 'ECONNREFUSED'].includes(error.code));
  } finally {
    release.resolve();
    await server?.fence();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('disconnect does not close an unfinished effect; lost commit outcome prevents qualification', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'owned-disconnect-'));

  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();

  try {
    const server = await startQualificationWriter(dir, async () => {
      entered.resolve();
      await release.promise;
      throw Error('synthetic ambiguous write');
    });

    const req = request({ method: 'POST', socketPath: join(dir, 'writer.sock'), path: '/' });
    req.on('error', () => {});
    req.end();
    await entered.promise;
    req.destroy();

    const fence = server.fence();
    const refused = assert.rejects(fence, /WRITE_OUTCOME_UNKNOWN/);
    release.resolve();
    await refused;
    await assert.rejects(server.fence(), /WRITE_OUTCOME_UNKNOWN/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
