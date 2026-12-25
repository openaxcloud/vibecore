import { createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { privateGitAdmission } from './api/src/app.ts';
import { PrismaApiStore } from './api/src/prisma-store.ts';
import { loadPrivateGitConnection } from './api/src/private-git-connection.ts';
import { productAuthority } from './private-git-authority/bootstrap.mjs';

if (process.env.PRIVATE_GIT_AUTHORITY_ENABLED !== '1') {
  throw Error('PRIVATE_GIT_UNAVAILABLE');
}

const read = (name) => readFileSync('/var/run/private-git-authority/' + name);
const store = new PrismaApiStore();

const server = await productAuthority({
  store,
  admission: privateGitAdmission,
  loadConnection: loadPrivateGitConnection,
  tls: { key: read('tls.key'), cert: read('tls.crt'), ca: read('ca.crt') },
  signingKey: createPrivateKey(read('grant.key')),
  signerFingerprint: read('signer.fingerprint').toString().trim(),
  transportFingerprint: read('transport.fingerprint').toString().trim(),
});
server.listen(8443);
