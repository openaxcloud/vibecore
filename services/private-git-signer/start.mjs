// Standalone image entry point. No API listener, Git executable or workspace volume is required.
import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { loadGithubAppInstallation } from './github-app-installation.ts';
import { createSigner } from './server.mjs';

if (process.env.PRIVATE_GITHUB_APP_ENABLED !== '1') {
  throw Error('SIGNER_DISABLED');
}

const read = (name) => readFileSync('/var/run/signer/' + name);
const installation = loadGithubAppInstallation(process.env.PRIVATE_GITHUB_APP_ENABLED, (name) => read(name).toString());
const tls = { key: read('tls.key'), cert: read('tls.crt'), ca: read('ca.crt') };
const origin = new URL(process.env.PRIVATE_GIT_AUTHORITY_ORIGIN);

if (
  origin.protocol !== 'https:' ||
  origin.username ||
  origin.password ||
  origin.search ||
  origin.hash ||
  origin.pathname !== '/'
) {
  throw Error('INVALID_AUTHORITY_ORIGIN');
}

/*
 * An independent authority owns current ACLs and the shared consumed-nonce table.
 * Fail closed for missing bindings, timeouts, redirects and all non-200 responses.
 */
async function attest(action, payload) {
  return new Promise((resolve, reject) => {
    const req = request(
      new URL(action, origin),
      {
        ...tls,
        method: 'POST',
        agent: false,
        minVersion: 'TLSv1.3',
        signal: AbortSignal.timeout(5000),
        headers: { 'content-type': 'application/json' },
      },
      (res) => {
        (async () => {
          if (res.statusCode !== 200) {
            res.destroy();
            throw Error('AUTHORITY_UNAVAILABLE');
          }

          const chunks = [];

          let size = 0;

          for await (const chunk of res) {
            size += chunk.length;

            if (size > 8192) {
              res.destroy();
              throw Error('AUTHORITY_UNAVAILABLE');
            }

            chunks.push(chunk);
          }

          return JSON.parse(Buffer.concat(chunks).toString());
        })().then(resolve, reject);
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify(payload));
  });
}

const server = createSigner({
  tls,
  installation,
  authorizerKey: createPublicKey(read('authority.pub')),
  transportFingerprint: read('transport.fingerprint').toString().trim(),
  consume: async (grant) => (await attest('/v1/private-git/consume', grant)).consumed === true,
  authorize: async (grant) => await attest('/v1/private-git/authorize', grant),
});
server.listen(8443);
