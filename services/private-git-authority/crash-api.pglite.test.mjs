import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyImportRestart } from './verify-import-restart.mjs';

const require = createRequire(import.meta.url);
const paths = [require.resolve('@prisma/dev', { paths: [require.resolve('prisma/package.json')] })];
const dep = (id) => require(require.resolve(id, { paths }));
test('API process stops after the real manifest commit; independent restart reads exactly one private project', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'private-git-pglite-'));

  const db = new (dep('@electric-sql/pglite').PGlite)(join(dir, 'database'), {
    extensions: { vector: dep('@electric-sql/pglite/vector').vector },
  });
  const socket = new (dep('@electric-sql/pglite-socket').PGLiteSocketServer)({
    db,
    host: '127.0.0.1',
    port: 0,
    maxConnections: 8,
  });

  try {
    await socket.start();

    const connectionString = 'postgresql://postgres@' + socket.getServerConn() + '/postgres';
    await verifyImportRestart({ db, dir, connectionString });
  } finally {
    await socket.stop();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
