import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { PrismaApiStore } from '../src/prisma-store.js';

// Disposable PGlite transport; the two Prisma clients own separate connection pools.
const require = createRequire(import.meta.url);
const paths = [require.resolve('@prisma/dev', { paths: [require.resolve('prisma/package.json')] })];
const dep = (name: string) => require(require.resolve(name, { paths }));
const db = new (dep('@electric-sql/pglite').PGlite)();
const socket = new (dep('@electric-sql/pglite-socket').PGLiteSocketServer)({
  db,
  host: '127.0.0.1',
  port: 0,
  maxConnections: 2,
});
const clients: PrismaApiStore[] = [];
try {
  await db.exec('CREATE TABLE "Project"(id text primary key); CREATE TABLE "User"(id text primary key);');
  await db.exec(
    await readFile(
      new URL('../../../packages/database/prisma/migrations/0007_project_ide_state/migration.sql', import.meta.url),
      'utf8',
    ),
  );
  await db.exec('INSERT INTO "Project" VALUES (\'fixture\')');
  await socket.start();
  process.env.DATABASE_URL = 'postgresql://postgres@' + socket.getServerConn() + '/postgres';
  clients.push(new PrismaApiStore(), new PrismaApiStore());
  const projectId = 'fixture';
  const results = await Promise.allSettled(
    clients.map((client, i) =>
      client.upsertProjectIdeState({
        projectId,
        expectedVersion: null,
        state: { files: { entries: [{ path: 'index', content: String(i) }] }, chat: { messages: [String(i)] } },
      }),
    ),
  );
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const loser = results.find((result) => result.status === 'rejected');
  assert.equal(loser?.reason.code, 'IDE_STATE_VERSION_CONFLICT');
  const winner = results.find((result) => result.status === 'fulfilled')!.value;
  assert.equal(winner.version, 1);
  assert.deepEqual(await clients[1].getProjectIdeState(projectId), winner);
  const edits = await Promise.allSettled(
    clients.map((client, i) =>
      client.upsertProjectIdeState({
        projectId,
        expectedVersion: winner.version,
        state: { ...(winner.state as object), openTabs: [String(i)] },
      }),
    ),
  );
  assert.equal(edits.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(edits.find((result) => result.status === 'rejected')?.reason.code, 'IDE_STATE_VERSION_CONFLICT');
  const current = edits.find((result) => result.status === 'fulfilled')!.value;
  assert.equal(current.version, 2);
  assert.deepEqual(await clients[0].getProjectIdeState(projectId), current);
  console.log('Two Prisma clients, one initial manifest and chat, one conflict, exact winning row reread.');
} finally {
  await Promise.all(clients.map((client) => client.prisma.$disconnect()));
  await socket.stop();
  await db.close();
}
