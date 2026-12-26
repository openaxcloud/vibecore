// The only substituted service is the provider. All project and connection checks use the ordinary store.
import { createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tsImport } from 'tsx/esm/api';
import { productAuthority } from './bootstrap.mjs';

if (
  !process.send ||
  process.env.NODE_ENV !== 'test' ||
  !['127.0.0.1', 'localhost'].includes(new URL(process.env.DATABASE_URL).hostname)
) {
  throw Error();
}

const [dir, transportFingerprint, signerFingerprint] = process.argv.slice(2);
const read = (name) => readFileSync(join(dir, name));
const { PrismaApiStore } = await tsImport('../api/src/prisma-store.ts', import.meta.url);
const { privateGitAdmission } = await tsImport('../api/src/app.ts', import.meta.url);
const { loadPrivateGitConnection } = await tsImport('../api/src/private-git-connection.ts', import.meta.url);

const store = new PrismaApiStore();

let permitted = true,
  pause = true;

const gate = Promise.withResolvers();
process.on('message', (m) => {
  if (typeof m?.permitted === 'boolean') {
    permitted = m.permitted;
    gate.resolve();
    process.send({ permitted });
  }
});

const server = await productAuthority({
  store,
  loadConnection: loadPrivateGitConnection,
  admission: async (store, b, op) => {
    const ok = await privateGitAdmission(store, b, op);

    if (ok && pause && op === 'push') {
      pause = false;
      process.send({ manifestBarrier: b.reservedProjectId });
      await gate.promise;
    }

    return ok;
  },
  transportFingerprint,
  signerFingerprint,
  signingKey: createPrivateKey(read('grant.fixture.key')),
  tls: { key: read('authority.key'), cert: read('authority.crt'), ca: read('ca.crt') },
  request: async (url, init) => {
    if (init.headers.authorization !== 'Bearer local-provider-fixture') {
      return new Response(null, { status: 401 });
    }

    if (url === 'https://api.github.com/user') {
      return Response.json({ id: 27 });
    }

    if (url === 'https://api.github.com/repositories/100') {
      return Response.json({ id: 100, full_name: 'one/repo', permissions: { pull: permitted, push: permitted } });
    }

    return new Response(null, { status: 403 });
  },
});
server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
