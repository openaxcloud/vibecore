import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { authorityClient } from './authority-client.mjs';
import { loadGithubAppInstallation } from './github-app-installation.ts';
import { createSigner } from './server.mjs';

const [dir, port, pin, authorityPort] = process.argv.slice(2);

if (!/^\d+$/.test(port)) {
  throw Error('invalid fixture port');
}

const local = 'http://127.0.0.1:' + port;
const get = (name) => readFileSync(dir + '/' + name);

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

const fakeApi = async (url, init) => {
  const bearer = init.headers.authorization.slice(7);

  if (init.method === 'DELETE') {
    return new Response(null, { status: 204 });
  }

  const [h, c, s] = bearer.split('.');

  if (!verify('RSA-SHA256', Buffer.from(h + '.' + c), publicKey, Buffer.from(s, 'base64url'))) {
    return new Response(null, { status: 401 });
  }

  for (const [i, name] of ['one', 'two'].entries()) {
    if (url === 'https://api.github.com/repos/' + name + '/repo/installation') {
      return Response.json({ app_id: 42, id: i + 8, suspended_at: null });
    }

    if (url === 'https://api.github.com/app/installations/' + (i + 8) + '/access_tokens') {
      const r = JSON.parse(init.body);

      if (r.repository_ids.length !== 1 || r.repository_ids[0] !== 100 + i) {
        return new Response(null, { status: 403 });
      }

      return Response.json({
        token: 'fixture-lease-' + name,
        repositories: [{ id: 100 + i }],
        permissions: r.permissions,
        expires_at: new Date(Date.now() + 60000).toISOString(),
      });
    }
  }

  return new Response(null, { status: 403 });
};
const installation = loadGithubAppInstallation(
  '1',
  (name) => (name === 'app-id' ? '42' : privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()),
  fakeApi,
);

const tls = { key: get('signer.key'), cert: get('signer.crt'), ca: get('ca.crt') };
const attest = authorityClient('https://127.0.0.1:' + authorityPort, tls);

const server = createSigner({
  tls: { key: get('signer.key'), cert: get('signer.crt'), ca: get('ca.crt') },
  transportFingerprint: pin,
  authorizerKey: createPublicKey(get('authority.pub')),
  installation,
  consume: async (g) => (await attest('/v1/private-git/consume', g)).consumed === true,
  authorize: (g) => attest('/v1/private-git/authorize', g),
  gitFetch: (url, init) => {
    const match = /^https:\/\/github\.com\/(one|two)\/repo\.git\/(.*)$/.exec(url);

    if (!match) {
      throw Error('invalid fixture target');
    }

    return fetch(local + '/' + match[1] + '.git/' + match[2], init);
  },
});
server.listen(0, '127.0.0.1', () => process.send(server.address().port));
process.on('disconnect', () => server.close(() => process.exit()));
