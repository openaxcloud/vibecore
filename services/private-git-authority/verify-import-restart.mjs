import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import JSZip from 'jszip';
import { tsImport } from 'tsx/esm/api';
import { recoverySupervisor } from './recovery-supervisor.fixture.mjs';
import { privateRepositoryRegistry } from '#private-git-registry';

export async function verifyImportRestart({ db, connectionString, dir }) {
  let child, supervisor;

  try {
    const migrations = new URL('../../packages/database/prisma/migrations/', import.meta.url);

    for (const item of (await readdir(migrations, { withFileTypes: true }))
      .filter((x) => x.isDirectory())
      .map((x) => x.name)
      .sort()) {
      await db.exec(await readFile(new URL(item + '/migration.sql', migrations), 'utf8'));
    }
    await db.exec(await readFile(new URL('./up.sql', import.meta.url), 'utf8'));

    const start = async (ordinaryPort, supervisor) => {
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
            ...(ordinaryPort ? { PRIVATE_GIT_SUPERVISOR_ENABLED: '1' } : {}),
            ...(supervisor
              ? {
                  PRIVATE_GIT_IDENTITY_FD: '3',
                  PRIVATE_GIT_WIRE_ORIGIN: supervisor.origin,
                  PRIVATE_GIT_WIRE_PIN: supervisor.publicKey,
                }
              : {}),
            PROJECT_STORAGE_DIR: join(dir, 'files'),
            DATABASE_URL: connectionString,
            DATABASE_POOL_MAX: '1',
            JWT_SECRET: 'fictional-private-git-regression-only-0123456789',
          },
          stdio: supervisor ? ['ignore', 'ignore', 'inherit', 'pipe', 'ipc'] : ['ignore', 'ignore', 'inherit', 'ipc'],
        },
      );

      const peer = child;

      if (supervisor) {
        peer.stdio[3].end(JSON.stringify(supervisor.identity));
      }

      const ready = await Promise.race([
        new Promise((resolve) => {
          const listener = (m) => {
            if (m.url) {
              peer.off('message', listener);
              resolve(m.url);
            }
          };
          peer.on('message', listener);
        }),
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
      remote = 'https://github.com/one/repo.git',
      entries = [{ path: 'proof.txt', content: 'été B\r\n' }];
    await db.query(
      `INSERT INTO "UserConnection"(id,"userId",provider,"externalAccountId","externalAccountLabel",scopes,"createdByUserId","updatedAt") VALUES ($1,$2,'github','27','fixture','{}',$2,now())`,
      [conn, actor],
    );

    const { encryptJson } = await tsImport('../../packages/security/src/index.ts', import.meta.url);
    await db.query('UPDATE "UserConnection" SET "accessTokenEncrypted"=$1 WHERE id=$2', [
      encryptJson({ value: 'local-provider-fixture' }, 'isolated-test-encryption'),
      conn,
    ]);
    await db.query(`INSERT INTO "GitHubGitEnrollment" VALUES ($1,$2,$3,8,100,'one/repo','write',NULL)`, [
      org,
      actor,
      conn,
    ]);

    const registry = privateRepositoryRegistry(db);

    const other = await call('POST', '/auth/register', {
      email: 'other@example.invalid',
      password: 'synthetic-fixture-only',
      name: 'Other',
      organizationName: 'Other',
    });
    assert.equal(other.status, 201);

    const otherToken = (await other.json()).token;

    const scope = {
      actorId: actor,
      organizationId: org,
      connectionId: conn,
      repositoryId: 100,
      installationId: 8,
      fullName: 'one/repo',
      permission: 'write',
    };

    supervisor = await recoverySupervisor({ dir, connectionString, scope, entries });

    const destination = new URL(url).port;
    await stop();

    for (const config of [undefined, { ...supervisor, identity: supervisor.workspaceIdentity }]) {
      url = await start(destination, config);

      const deniedReservation = await call('POST', '/orgs/' + org + '/projects/import/github/reservations', {
        connectionId: conn,
        repositoryUrl: remote,
      });
      assert.equal(deniedReservation.status, 503);
      assert.deepEqual(
        (
          await db.query(
            'SELECT (SELECT count(*)::int FROM "GitHubPrivateImport") AS reservations,(SELECT count(*)::int FROM "GitHubGitCommand") AS commands,(SELECT count(*)::int FROM "Project") AS projects',
          )
        ).rows[0],
        { reservations: 0, commands: 0, projects: 0 },
      );
      await stop();
    }
    url = await start(destination, supervisor);

    const path = '/orgs/' + org + '/projects/import/github';
    const reserve = await call('POST', path + '/reservations', { connectionId: conn, repositoryUrl: remote });
    assert.equal(reserve.status, 201, await reserve.clone().text());

    const g = await reserve.json();

    const reservation = (
      await db.query('SELECT "reservedProjectId" FROM "GitHubPrivateImport" WHERE "reservationId"=$1', [
        g.reservationId,
      ])
    ).rows[0];
    assert.ok(reservation);
    scope.reservationId = g.reservationId;
    scope.projectId = reservation.reservedProjectId;

    const p = scope.projectId;

    const pending = call('POST', path, { reservationId: g.reservationId, repositoryUrl: remote }).catch(
      () => undefined,
    );
    await Promise.race([
      supervisor.boundary,
      pending.then((r) => {
        throw Error('import ended before manifest barrier ' + r?.status);
      }),
    ]);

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

    await stop();

    const wrongPin = generateKeyPairSync('ed25519')
      .publicKey.export({ format: 'der', type: 'spki' })
      .toString('base64');
    url = await start(new URL(url).port, { ...supervisor, publicKey: wrongPin });

    const untrusted = await call('POST', importPath, { reservationId: g.reservationId, repositoryUrl: remote });
    assert.equal(untrusted.status, 503);
    assert.equal((await untrusted.json()).code, 'PRIVATE_GIT_UNAVAILABLE');
    await stop();
    url = await start(new URL(url).port, supervisor);

    const retry = () => call('POST', importPath, { reservationId: g.reservationId, repositoryUrl: remote });

    const counts = async () =>
      (
        await db.query(
          `SELECT
      (SELECT count(*) FROM "ProjectConnectionLink" WHERE "projectId"=$1)::int AS links,
      (SELECT count(*) FROM "ProjectActivity" WHERE "projectId"=$1 AND action='project.import_github')::int AS activity,
      (SELECT count(*) FROM "AuditLog" WHERE "resourceId"=$1 AND action='project.import_github')::int AS audit,
      (SELECT count(*) FROM "UsageEvent" WHERE "organizationId"=$2 AND type='projects.count')::int AS usage,
      (SELECT "projectId" FROM "GitHubPrivateImport" WHERE "reservedProjectId"=$1) AS active`,
          [p, org],
        )
      ).rows[0];
    await supervisor.permit(false);

    const before = await counts();
    assert.equal((await retry()).status, 403);
    assert.deepEqual(await counts(), before);
    assert.deepEqual(await manifest(), entries);
    await supervisor.permit(true);

    const wrongRepo = await call('POST', importPath, {
      reservationId: g.reservationId,
      repositoryUrl: 'https://github.com/fixture/other.git',
    });
    assert.equal(wrongRepo.status, 403);
    assert.deepEqual(await counts(), before);
    token = otherToken;
    assert.ok([403, 404].includes((await retry()).status));
    token = auth.token;

    const attempts = await Promise.all([retry(), retry()]);

    for (const r of attempts) {
      assert.equal(r.status, 200, await r.clone().text());
      assert.equal((await r.json()).project.id, p);
    }
    assert.equal((await retry()).status, 200);
    assert.deepEqual(await counts(), { links: 1, activity: 1, audit: 1, usage: before.usage + 1, active: p });
    assert.deepEqual(await manifest(), entries);
    await db.query('DELETE FROM "QuotaOverride" WHERE id=$1', ['fixture-reopen']);

    token = otherToken;
    assert.ok([403, 404].includes((await call('GET', '/projects/' + p)).status));
    assert.ok(
      [403, 404].includes(
        (await call('POST', importPath, { reservationId: g.reservationId, repositoryUrl: remote })).status,
      ),
    );
    token = auth.token;

    // Workspace allocation is synthetic; the API and the primary Git checkout use its persisted identity.
    await db.query(
      `INSERT INTO "Workspace"(id,"projectId",name,"runtimeMode","updatedAt") VALUES ($1,$2,'primary','fixture',now())`,
      ['ws-' + p, p],
    );
    await supervisor.permit(false);

    const pushDenied = await call('POST', '/projects/' + p + '/git/push', { branch: 'main' });
    assert.equal(pushDenied.status, 403);
    assert.equal(
      (await db.query('SELECT "workspaceId" FROM "GitHubPrivateImport" WHERE "reservationId"=$1', [g.reservationId]))
        .rows[0].workspaceId,
      null,
    );
    await supervisor.permit(true);

    const edit = new JSZip();
    const changed = Buffer.from('commis après reprise\r\n');
    edit.file('proof.txt', changed);

    const edited = await call('POST', '/projects/' + p + '/files/import/zip', {
      zipBase64: await edit.generateAsync({ type: 'base64' }),
      replaceExisting: false,
    });
    assert.equal(edited.status, 200);

    const previous = process.env.SAAS_API_URL;
    process.env.SAAS_API_URL = url;

    try {
      const { action } = await tsImport(
        '../../app/routes/api.projects.$projectId.ide-panel.$panel.ts',
        import.meta.url,
      );
      const panel = await action({
        request: new Request(url + '/api/projects/' + p + '/ide-panel/git', {
          method: 'POST',
          headers: { cookie: 'vc_session=' + encodeURIComponent(token) },
          body: new URLSearchParams({
            intent: 'commit-push',
            branch: 'main',
            message: p,
            stagedFiles: 'proof.txt',
          }),
        }),
        params: { projectId: p, panel: 'git' },
      });
      assert.equal(panel.data.ok, true, JSON.stringify(panel.data));
    } finally {
      if (previous === undefined) {
        delete process.env.SAAS_API_URL;
      } else {
        process.env.SAAS_API_URL = previous;
      }
    }

    const receipt = await supervisor.verify(changed);
    console.info(JSON.stringify(receipt));

    const afterEditing = await manifest();
    assert.equal((await retry()).status, 200);
    assert.deepEqual(await manifest(), afterEditing);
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
    assert.deepEqual(await manifest(), afterEditing);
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
    assert.deepEqual(await manifest(), afterEditing);
  } finally {
    if (supervisor) {
      await supervisor.close();
    }

    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
  }
}
