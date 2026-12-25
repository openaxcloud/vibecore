import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { privateRepositoryRegistry } from './registry.mjs';

const databaseRequire = createRequire(new URL('../../packages/database/package.json', import.meta.url));
const driverRequire = createRequire(databaseRequire.resolve('@prisma/adapter-pg'));
const { Client } = driverRequire('pg');
test('API process stops after the real manifest commit; independent restart reads exactly one private project', async () => {
  // Require an installed native engine and make a new database with no TCP listener.
  for (const tool of ['initdb', 'pg_ctl']) {
    execFileSync(tool, ['--version'], { stdio: 'ignore' });
  }

  const dir = await mkdtemp(join(tmpdir(), 'api-private-crash-'));
  const data = join(dir, 'database');
  const connectionString = 'postgresql://postgres@localhost/postgres?host=' + encodeURIComponent(dir);
  const client = new Client({ connectionString });
  const db = { exec: (sql) => client.query(sql), query: (sql, params) => client.query(sql, params) };

  let started = false;
  let child;

  try {
    execFileSync('initdb', ['-D', data, '-U', 'postgres', '--auth-local=trust', '--auth-host=reject'], {
      stdio: 'ignore',
    });
    execFileSync(
      'pg_ctl',
      ['-D', data, '-l', join(dir, 'postgres.log'), '-o', "-c listen_addresses='' -k " + dir, '-w', 'start'],
      { stdio: 'ignore' },
    );
    started = true;
    await client.connect();

    const migrations = new URL('../../packages/database/prisma/migrations/', import.meta.url);

    for (const item of (await readdir(migrations, { withFileTypes: true }))
      .filter((x) => x.isDirectory())
      .map((x) => x.name)
      .sort()) {
      await db.exec(await readFile(new URL(item + '/migration.sql', migrations), 'utf8'));
    }
    await db.exec(await readFile(new URL('./up.sql', import.meta.url), 'utf8'));

    const start = async () => {
      child = fork(new URL('../private-git-crash-api.fixture.mjs', import.meta.url), [], {
        execArgv: ['--import', import.meta.resolve('tsx')],
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'test',
          PROJECT_STORAGE_DIR: join(dir, 'files'),
          DATABASE_URL: connectionString,
          DATABASE_POOL_MAX: '1',
          JWT_SECRET: 'fictional-private-git-regression-only-0123456789',
        },
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      });

      const ready = await Promise.race([
        once(child, 'message').then(([m]) => m.url),
        once(child, 'exit').then(() => {
          throw Error('fixture exited before listen');
        }),
      ]);

      return ready;
    };
    const stop = async () => {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
      child = undefined;
    };

    let url = await start();
    let token;

    const call = (method, path, payload) =>
      fetch(url + path, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
      });
    const sign = await call('POST', '/auth/register', {
      email: 'fixture@example.invalid',
      password: 'synthetic-fixture-only',
      name: 'Fixture',
      organizationName: 'Test',
    });
    assert.equal(sign.status, 201);

    const auth = await sign.json();
    token = auth.token;

    const actor = auth.user.id,
      org = auth.organization.id,
      conn = 'fixture-conn',
      remote = 'https://github.com/fixture/repo.git',
      entries = [{ path: 'proof.txt', content: 'été B\r\n' }];
    await db.query(
      `INSERT INTO "UserConnection"(id,"userId",provider,"externalAccountId","externalAccountLabel",scopes,"createdByUserId","updatedAt") VALUES ($1,$2,'github','27','fixture','{}',$2,now())`,
      [conn, actor],
    );
    await db.query(`INSERT INTO "GitHubGitEnrollment" VALUES ($1,$2,$3,8,31,'fixture/repo','write',NULL)`, [
      org,
      actor,
      conn,
    ]);

    const registry = privateRepositoryRegistry(db);

    const g = await registry.reserve({
      actorId: actor,
      organizationId: org,
      connectionId: conn,
      installationId: 8,
      repositoryId: 31,
      fullName: 'fixture/repo',
      permission: 'write',
    });

    const p = g.reservedProjectId;
    const signal = once(child, 'message');

    const pending = call('POST', '/orgs/' + org + '/projects/import/github', {
      reservationId: g.reservationId,
      repositoryUrl: remote,
    }).catch(() => undefined);
    const outcome = await Promise.race([
      signal.then(([m]) => m),
      pending.then((r) => {
        throw Error('import returned before clone ' + r?.status);
      }),
    ]);
    assert.equal(outcome.operation, 'import');
    assert.ok(await registry.claim(g.reservationId, actor, org));
    assert.ok(await registry.expectEntries(g.reservationId, actor, org, entries));

    const barrier = once(child, 'message');
    child.send({
      value: {
        projectId: p,
        imported: {
          files: entries.map((x) => ({ ...x, updatedAt: new Date().toISOString() })),
          defaultBranch: 'main',
          remoteUrl: remote,
        },
      },
    });

    const message = await Promise.race([
      barrier.then(([m]) => m),
      pending.then((r) => {
        throw Error('import returned before activation ' + r?.status);
      }),
    ]);
    assert.equal(message.operation, 'activate');
    assert.equal(message.input.projectId, p);

    const manifest = async () =>
      (await db.query('SELECT state FROM "ProjectIdeState" WHERE "projectId"=$1', [p])).rows[0].state.files.entries;
    assert.deepEqual(await manifest(), entries);
    await stop();
    await pending;
    url = await start();

    const reopened = await call('GET', '/projects/' + p);
    assert.equal(reopened.status, 200);
    assert.equal((await reopened.json()).project.id, p);
    assert.deepEqual(await manifest(), entries);
    assert.equal(await registry.claim(g.reservationId, actor, org), undefined);
    assert.equal(
      (await db.query('SELECT "projectId" FROM "GitHubPrivateImport" WHERE "reservedProjectId"=$1', [p])).rows[0]
        .projectId,
      null,
    );
    assert.equal(
      (await db.query('SELECT count(*)::int AS n FROM "Project" WHERE "organizationId"=$1', [org])).rows[0].n,
      1,
    );
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }

    await client.end().catch(() => {});

    if (started) {
      execFileSync('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
    }

    await rm(dir, { recursive: true, force: true });
  }
});
