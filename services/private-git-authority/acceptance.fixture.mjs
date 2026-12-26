import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { productAuthority } from './bootstrap.mjs';
import { gitCommands } from '#private-git-commands';
import { privateRepositoryRegistry } from '#private-git-registry';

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

  const accounts = new Map();

  const server = await productAuthority({
    signingKey,
    transportFingerprint,
    signerFingerprint,
    tls,
    store: { prisma: { $queryRawUnsafe: async (sql, ...params) => (await db.query(sql, params)).rows } },
    admission: (_store, binding, operation) => admission(binding, operation),
    loadConnection: async (_store, id, actorId) => {
      const account = accounts.get(id);
      return account?.userId === actorId ? account : undefined;
    },
    request: async (url, opts) => {
      const account = [...accounts.values()].find((a) => opts.headers.authorization === 'Bearer ' + a.token);

      if (!account) {
        return Response.json({}, { status: 401 });
      }

      if (url === 'https://api.github.com/user') {
        return Response.json({ id: Number(account.externalAccountId) });
      }

      if (url !== 'https://api.github.com/repositories/' + account.repositoryId) {
        return Response.json({}, { status: 403 });
      }

      return Response.json({
        id: account.repositoryId,
        full_name: account.fullName,
        permissions: { pull: true, push: true },
      });
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    port: server.address().port,
    admit: (scope) => gitCommands(db).admit(scope),
    async reserve(owner, i, actorId = owner, organizationId = 'org-' + owner, connectionId = 'connection-' + owner) {
      accounts.set(connectionId, {
        id: connectionId,
        userId: actorId,
        status: 'active',
        provider: 'github',
        externalAccountId: String(27 + i),
        token: 'fixture-account-' + i,
        repositoryId: 100 + i,
        fullName: owner + '/repo',
      });
      await db.query('INSERT INTO "OrganizationMember" VALUES ($1,$2)', [actorId, organizationId]);
      await db.query("INSERT INTO \"UserConnection\" VALUES ($1,$2,'github','active',NULL)", [connectionId, actorId]);

      await db.query(`INSERT INTO "GitHubGitEnrollment" VALUES ($1,$2,$3,$4,$5,$6,'write',NULL)`, [
        organizationId,
        actorId,
        connectionId,
        8 + i,
        100 + i,
        owner + '/repo',
      ]);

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
