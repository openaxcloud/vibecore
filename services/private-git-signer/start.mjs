// Standalone image entry point. No API listener, Git executable or workspace volume is required.
import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { authorityClient } from './authority-client.mjs';
import { loadGithubAppInstallation } from './github-app-installation.ts';
import { createSigner } from './server.mjs';

if (process.env.PRIVATE_GITHUB_APP_ENABLED !== '1') {
  throw Error('SIGNER_DISABLED');
}

const read = (name) => readFileSync('/var/run/signer/' + name);
const installation = loadGithubAppInstallation(process.env.PRIVATE_GITHUB_APP_ENABLED, (name) => read(name).toString());
const tls = { key: read('tls.key'), cert: read('tls.crt'), ca: read('ca.crt') };
const attest = authorityClient(process.env.PRIVATE_GIT_AUTHORITY_ORIGIN, tls);

const server = createSigner({
  tls,
  installation,
  authorizerKey: createPublicKey(read('authority.pub')),
  transportFingerprint: read('transport.fingerprint').toString().trim(),
  consume: async (grant) => (await attest('/v1/private-git/consume', grant)).consumed === true,
  authorize: async (grant) => await attest('/v1/private-git/authorize', grant),
});
server.listen(8443);
