import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createWireAuthority } from './authority.mjs';
import { gitCommands } from './commands.mjs';
import { privateRepositoryRegistry } from './registry.mjs';
import { createAuthorityServer } from './server.mjs';

const require = createRequire(import.meta.url);

const { PGlite } = require(
  require.resolve('@electric-sql/pglite', {
    paths: [require.resolve('@prisma/dev', { paths: [require.resolve('prisma/package.json')] })],
  }),
);

export async function acceptanceAuthority({
  dir,
  signingKey,
  transportFingerprint,
  signerFingerprint,
  tls,
  admission,
}) {
  let db = new PGlite(dir);
  await db.exec(`CREATE TABLE "OrganizationMember" ("userId" text,"organizationId" text);
 CREATE TABLE "UserConnection" (id text,"userId" text,provider text,status text,"revokedAt" timestamptz);
 CREATE TABLE "Project" (id text PRIMARY KEY,"organizationId" text,"gitRepositoryUrl" text,"deletedAt" timestamptz);
 CREATE TABLE "ProjectIdeState" ("projectId" text PRIMARY KEY,state jsonb,"updatedByUserId" text);
 CREATE TABLE "Workspace" (id text PRIMARY KEY,"projectId" text,"createdAt" timestamptz DEFAULT now(),"gitRepositoryUrl" text, environment text DEFAULT 'development');
 CREATE TABLE "ProjectConnectionLink" ("projectId" text,"userConnectionId" text,"unlinkedAt" timestamptz);`);
  await db.exec(await readFile(new URL('./up.sql', import.meta.url), 'utf8'));

  let registry = privateRepositoryRegistry(db);

  const authority = () =>
    createWireAuthority({
      db,
      registry,
      signingKey,
      transportFingerprint,
      takeCommand: gitCommands(db).take,
      currentAccess: async (b, operation) => ({
        projectWrite: await admission(b, operation),
        id: b.repositoryId,
        fullName: b.fullName,
        read: true,
        write: true,
      }),
    });
  const handlers = {
    issue: (id) => authority().issue(id),
    consume: (g) => authority().consume(g),
    authorize: (g) => authority().authorize(g),
  };

  const server = createAuthorityServer({ tls, signerFingerprint, transportFingerprint, authority: handlers });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    port: server.address().port,
    admit: (scope) => gitCommands(db).admit(scope),
    async reserve(owner, i, actorId = owner, organizationId = 'org-' + owner, connectionId = 'connection-' + owner) {
      await db.query('INSERT INTO "OrganizationMember" VALUES ($1,$2)', [actorId, organizationId]);
      await db.query("INSERT INTO \"UserConnection\" VALUES ($1,$2,'github','active',NULL)", [connectionId, actorId]);

      const g = await registry.reserve({
        actorId,
        organizationId,
        connectionId,
        fullName: owner + '/repo',
        installationId: 8 + i,
        repositoryId: 100 + i,
        permission: 'write',
      });
      await registry.claim(g.reservationId, actorId, organizationId);

      return g;
    },
    async publish(g, entries) {
      const p = g.reservedProjectId;
      await registry.expectEntries(g.reservationId, g.actorId, g.organizationId, entries);
      await db.query('INSERT INTO "Project" VALUES ($1,$2,$3,NULL)', [
        p,
        g.organizationId,
        'https://github.com/' + g.fullName + '.git',
      ]);
      await db.query('INSERT INTO "ProjectIdeState" VALUES ($1,$2,$3)', [
        p,
        JSON.stringify({ files: { entries } }),
        g.actorId,
      ]);
    },
    async resume(g) {
      await db.close();
      db = new PGlite(dir);
      registry = privateRepositoryRegistry(db);

      const p = g.reservedProjectId,
        w = 'ws-' + p;
      await db.query('INSERT INTO "ProjectConnectionLink" VALUES ($1,$2,NULL)', [p, g.connectionId]);
      await db.query('INSERT INTO "Workspace" (id,"projectId") VALUES ($1,$2)', [w, p]);

      if (
        !(await registry.activate(g.reservationId, g.actorId, g.organizationId, p)) ||
        !(await registry.attachPrimary(p, w, g.actorId))
      ) {
        throw Error('fixture activation failed');
      }

      return w;
    },
    revoke: (g) => registry.revoke(g.reservationId, g.actorId),
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    },
  };
}
