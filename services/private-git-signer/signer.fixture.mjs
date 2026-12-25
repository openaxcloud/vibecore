import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { loadGithubAppInstallation } from './github-app-installation.ts';
import { createSigner } from './server.mjs';

const [dir, port, pin] = process.argv.slice(2);

if (!/^\d+$/.test(port)) {
  throw Error('invalid fixture port');
}

const local = 'http://127.0.0.1:' + port;
const get = (name) => readFileSync(dir + '/' + name);
const db = new DatabaseSync(dir + '/spent.sqlite');
db.exec('CREATE TABLE IF NOT EXISTS spent(nonce TEXT PRIMARY KEY, exp INTEGER NOT NULL)');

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
const server = createSigner({
  tls: { key: get('signer.key'), cert: get('signer.crt'), ca: get('ca.crt') },
  transportFingerprint: pin,
  authorizerKey: createPublicKey(get('authority.pub')),
  installation,
  consume: ({ nonce, exp }) => db.prepare('INSERT OR IGNORE INTO spent VALUES (?,?)').run(nonce, exp).changes === 1,
  authorize: async (g) => {
    const i = ['one', 'two'].indexOf(g.actorId);

    if (
      i < 0 ||
      g.installationId !== 8 + i ||
      g.repositoryId !== 100 + i ||
      ['organizationId', 'projectId', 'workspaceId', 'connectionId', 'reservationId'].some(
        (k) => g[k] !== k + '-' + g.actorId,
      )
    ) {
      return undefined;
    }

    return { id: 100 + i, fullName: g.actorId + '/repo', read: true, write: true };
  },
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
