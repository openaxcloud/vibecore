import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { privateRepositoryRegistry } from './registry.mjs';
const require = createRequire(import.meta.url);
const { PGlite } = require(
  require.resolve('@electric-sql/pglite', {
    paths: [require.resolve('@prisma/dev', { paths: [require.resolve('prisma/package.json')] })],
  }),
);

test('persistent reservation and published grant survive reopening, isolate two actors and keep revoked targets classified', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'private-db-'));
  let db;
  try {
    db = new PGlite(dir);
    await db.exec(`CREATE TABLE "OrganizationMember" ("userId" text,"organizationId" text);
    CREATE TABLE "UserConnection" (id text,"userId" text,provider text,status text,"revokedAt" timestamptz);
    CREATE TABLE "Project" (id text PRIMARY KEY,"organizationId" text,"gitRepositoryUrl" text,"deletedAt" timestamptz);
    CREATE TABLE "ProjectIdeState" ("projectId" text PRIMARY KEY,state jsonb,"updatedByUserId" text);
    CREATE TABLE "Workspace" (id text PRIMARY KEY,"projectId" text,"createdAt" timestamptz DEFAULT now());
    CREATE TABLE "ProjectConnectionLink" ("projectId" text,"userConnectionId" text,"unlinkedAt" timestamptz);`);
    await db.exec(await readFile(new URL('./up.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('./down.sql', import.meta.url), 'utf8'));
    assert.equal((await db.query(`SELECT to_regclass('"GitHubPrivateImport"') AS relation`)).rows[0].relation, null);
    await db.exec(await readFile(new URL('./up.sql', import.meta.url), 'utf8'));
    let registry = privateRepositoryRegistry(db);
    const grants = [];
    for (const [index, name] of ['one', 'two'].entries()) {
      const org = 'org-' + name,
        connection = 'connection-' + name,
        workspace = 'ws-' + name;
      await db.query('INSERT INTO "OrganizationMember" VALUES ($1,$2)', [name, org]);
      await db.query("INSERT INTO \"UserConnection\" VALUES ($1,$2,'github','active',NULL)", [connection, name]);
      const g = await registry.reserve({
        organizationId: org,
        actorId: name,
        connectionId: connection,
        installationId: 8 + index,
        repositoryId: 42 + index,
        fullName: name + '/repo',
        permission: 'write',
      });
      assert.ok(g);
      assert.equal(await registry.claim(g.reservationId, 'other', org), undefined);
      assert.equal((await registry.claim(g.reservationId, name, org)).reservedProjectId, g.reservedProjectId);
      const p = g.reservedProjectId;
      assert.equal(await registry.activate(g.reservationId, name, org, p), undefined);
      await db.query('INSERT INTO "Project" VALUES ($1,$2,$3,NULL)', [
        p,
        org,
        'https://github.com/' + name + '/repo.git',
      ]);
      const entries = [{ path: 'proof.txt', content: 'été B\r\n' }];
      assert.ok(await registry.expectEntries(g.reservationId, name, org, entries));
      assert.equal(await registry.expectEntries(g.reservationId, name, org, []), undefined);
      await db.query('INSERT INTO "ProjectIdeState" VALUES ($1,$2,$3)', [
        p,
        JSON.stringify({ files: { entries } }),
        name,
      ]);
      // Reopen after committing the manifest, before activating its binding.
      await db.close();
      db = new PGlite(dir);
      registry = privateRepositoryRegistry(db);
      assert.equal(await registry.claim(g.reservationId, name, org), undefined);
      assert.ok(await registry.classified(p));
      assert.equal(await registry.binding(p, workspace, connection), undefined);
      await db.query('INSERT INTO "Workspace" (id,"projectId") VALUES ($1,$2)', [workspace, p]);
      await db.query('INSERT INTO "ProjectConnectionLink" VALUES ($1,$2,NULL)', [p, connection]);
      await db.query('UPDATE "ProjectIdeState" SET state=$2 WHERE "projectId"=$1', [
        p,
        JSON.stringify({ files: { entries: [] } }),
      ]);
      assert.equal(await registry.activate(g.reservationId, name, org, p), undefined);
      await db.query('UPDATE "ProjectIdeState" SET state=$2 WHERE "projectId"=$1', [
        p,
        JSON.stringify({ files: { entries } }),
      ]);
      const previous = (await db.query('SELECT state FROM "ProjectIdeState" WHERE "projectId"=$1', [p])).rows[0].state;
      assert.ok(await registry.activate(g.reservationId, name, org, p));
      assert.equal((await registry.activate(g.reservationId, name, org, p)).projectId, p);
      assert.deepEqual(
        (await db.query('SELECT state FROM "ProjectIdeState" WHERE "projectId"=$1', [p])).rows[0].state,
        previous,
      );
      assert.equal((await db.query('SELECT count(*)::int AS n FROM "Project" WHERE id=$1', [p])).rows[0].n, 1);
      assert.ok(await registry.attachPrimary(p, workspace, name));
      grants.push(g);
    }
    await db.close();
    db = new PGlite(dir);
    registry = privateRepositoryRegistry(db);
    for (const g of grants)
      assert.equal(
        (await registry.binding(g.reservedProjectId, 'ws-' + g.actorId, g.connectionId)).repositoryId,
        g.repositoryId,
      );
    const [a, b] = grants;
    assert.equal(await registry.binding(a.reservedProjectId, 'ws-two', b.connectionId), undefined);
    assert.equal(await registry.revoke(a.reservationId, b.actorId), undefined);
    assert.ok(await registry.revoke(a.reservationId, a.actorId));
    assert.equal(await registry.binding(a.reservedProjectId, 'ws-one', a.connectionId), undefined);
    assert.ok(await registry.classified(a.reservedProjectId));
    assert.ok(await registry.binding(b.reservedProjectId, 'ws-two', b.connectionId));
    await assert.rejects(
      db.exec(await readFile(new URL('./down.sql', import.meta.url), 'utf8')),
      /PRIVATE_GIT_REGISTRY_NOT_EMPTY/,
    );
  } finally {
    await db?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
