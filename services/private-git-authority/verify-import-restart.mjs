import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import JSZip from 'jszip';
import { privateRepositoryRegistry } from './registry.mjs';

export async function verifyImportRestart({ db, connectionString, dir }) {
  let child;

  try {
    const migrations = new URL('../../packages/database/prisma/migrations/', import.meta.url);

    for (const item of (await readdir(migrations, { withFileTypes: true }))
      .filter((x) => x.isDirectory())
      .map((x) => x.name)
      .sort()) {
      await db.exec(await readFile(new URL(item + '/migration.sql', migrations), 'utf8'));
    }
    await db.exec(await readFile(new URL('./up.sql', import.meta.url), 'utf8'));

    const start = async (ordinaryPort) => {
      child = fork(
        new URL(
          ordinaryPort ? '../private-git-reopen.fixture.mjs' : '../private-git-crash-api.fixture.mjs',
          import.meta.url,
        ),
        [],
        {
          execArgv: ['--import', import.meta.resolve('tsx')],
          env: {
            PATH: process.env.PATH,
            NODE_ENV: 'test',
            API_PORT: ordinaryPort ?? '0',
            API_HOST: '127.0.0.1',
            OTEL_ENABLED: 'false',
            PROJECT_STORAGE_DIR: join(dir, 'files'),
            DATABASE_URL: connectionString,
            DATABASE_POOL_MAX: '1',
            JWT_SECRET: 'fictional-private-git-regression-only-0123456789',
          },
          stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
        },
      );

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

    const other = await call('POST', '/auth/register', {
      email: 'other@example.invalid',
      password: 'synthetic-fixture-only',
      name: 'Other',
      organizationName: 'Other',
    });
    assert.equal(other.status, 201);

    const otherToken = (await other.json()).token;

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
    url = await start(new URL(url).port);

    const reopened = await call('GET', '/projects/' + p);
    assert.equal(reopened.status, 200);
    assert.equal((await reopened.json()).project.id, p);

    const exported = await call('GET', '/projects/' + p + '/export/zip');
    assert.equal(exported.status, 200);

    const zip = await JSZip.loadAsync((await exported.json()).archive.base64, { base64: true });
    assert.deepEqual(await zip.file('proof.txt').async('nodebuffer'), Buffer.from(entries[0].content));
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

    const importPath = '/orgs/' + org + '/projects/import/github';

    /*
     * The existing project fills its slot. An unconfigured private transport must
     * still return its explicit status when the owner retries the reservation.
     */
    await db.query(
      `INSERT INTO "QuotaOverride"(id,"organizationId",key,"limit",reason) VALUES ('fixture-reopen',$1,'projects.count',1,'fixture')`,
      [org],
    );

    const replay = await call('POST', importPath, { reservationId: g.reservationId, repositoryUrl: remote });
    assert.equal(replay.status, 503);
    assert.equal((await replay.json()).code, 'PRIVATE_GIT_UNAVAILABLE');

    await db.query('DELETE FROM "QuotaOverride" WHERE id=$1', ['fixture-reopen']);

    token = otherToken;
    assert.ok([403, 404].includes((await call('GET', '/projects/' + p)).status));
    assert.ok(
      [403, 404].includes(
        (await call('POST', importPath, { reservationId: g.reservationId, repositoryUrl: remote })).status,
      ),
    );
    token = auth.token;

    await stop();
    url = await start();
    await db.exec(`CREATE FUNCTION fixture_rollback() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF EXISTS (SELECT 1 FROM "Project" WHERE id=NEW."projectId" AND name='rollback-fixture') THEN RAISE EXCEPTION 'fixture rollback'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER rollback_project AFTER INSERT ON "ProjectIdeState" FOR EACH ROW EXECUTE FUNCTION fixture_rollback();`);
    assert.equal(
      (
        await call('POST', importPath, {
          name: 'rollback-fixture',
          repositoryUrl: 'https://github.com/fixture/rollback.git',
        })
      ).status,
      500,
    );
    assert.equal(
      (await db.query('SELECT count(*)::int n FROM "Project" WHERE "organizationId"=$1', [org])).rows[0].n,
      1,
    );
    assert.deepEqual(await manifest(), entries);
    await db.query(
      `INSERT INTO "QuotaOverride"(id,"organizationId",key,"limit",reason) VALUES ('fixture-limit',$1,'projects.count',2,'fixture')`,
      [org],
    );

    const contenders = await Promise.all(
      ['parallel-one', 'parallel-two'].map((name) =>
        call('POST', importPath, { name, repositoryUrl: 'https://github.com/fixture/parallel.git' }),
      ),
    );
    assert.deepEqual(contenders.map((r) => r.status).sort(), [201, 429]);
    assert.equal(
      (await db.query('SELECT count(*)::int n FROM "Project" WHERE "organizationId"=$1', [org])).rows[0].n,
      2,
    );
    assert.deepEqual(await manifest(), entries);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
  }
}
