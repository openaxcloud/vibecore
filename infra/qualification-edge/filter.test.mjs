import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'vitest';
import { createServer as createProxy } from 'vite';
import { generateKeyPair, SignJWT } from 'jose';
import { createFilter, classifyAuthorization } from './filter.mjs';

const listen = async (s, port = 0) => {
  s.listen(port, '127.0.0.1');
  await once(s, 'listening');
  return s.address().port;
};
const close = (s) =>
  new Promise((resolve) => {
    s.close(resolve);
    s.closeAllConnections();
  });

test('ordinary origin filters both versions before forwarding and closes on filter loss', async () => {
  const signer = await generateKeyPair('EdDSA');
  const other = await generateKeyPair('EdDSA');
  const sign = (key, aud = 'vibecore-qualification-chat', typ = 'vc-qualification+jwt') =>
    new SignJWT({ organization: 'org', project: 'p', run: 'r' })
      .setProtectedHeader({ alg: 'EdDSA', typ })
      .setSubject('qa')
      .setIssuer('vibecore-qualification')
      .setAudience(aud)
      .setIssuedAt()
      .setExpirationTime('120s')
      .sign(key);
  const valid = 'vcq1.' + (await sign(signer.privateKey));
  const invalids = [
    'vcq1.invalid',
    'vcq1.' + (await sign(other.privateKey)),
    'vcq1.' + (await sign(signer.privateKey, 'another')),
    'vcq1.' + (await sign(signer.privateKey, undefined, 'another')),
  ];
  assert.equal(await classifyAuthorization('Bearer ' + valid, signer.publicKey), 'dedicated');
  for (const bad of invalids) assert.equal(await classifyAuthorization('Bearer ' + bad, signer.publicKey), 'invalid');
  const filter = createFilter(signer.publicKey);
  const authPort = await listen(filter);
  const counts = [0, 0];
  const backend = (n) =>
    createServer((req, res) => {
      counts[n]++;
      if (req.headers.cookie !== 'ordinary=synthetic' || req.url !== '/api/chat') return res.writeHead(401).end();
      res.end('backend-' + n);
    });
  let upstream = backend(0);
  const backendPort = await listen(upstream);
  const root = await mkdtemp(join(tmpdir(), 'qualification-edge-'));
  let proxy;
  try {
    // Vite supplies the real HTTP reverse proxy; the platform counterpart is auth_request.
    proxy = await createProxy({
      root,
      configFile: false,
      envDir: false,
      logLevel: 'silent',
      server: {
        host: '127.0.0.1',
        port: 0,
        hmr: false,
        proxy: {
          '/': { target: 'http://127.0.0.1:' + backendPort },
        },
      },
      plugins: [
        {
          name: 'ordinary-edge-test',
          configureServer(s) {
            s.middlewares.use(async (req, res, next) => {
              try {
                const auth = await fetch('http://127.0.0.1:' + authPort + '/authorize', {
                  redirect: 'error',
                  headers: {
                    'x-ordinary-uri': new URL(req.url, 'http://fixture.invalid').pathname,
                    ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
                  },
                });
                if (auth.status === 204) return next();
                res.writeHead(auth.status === 403 ? 403 : 503).end();
              } catch {
                res.writeHead(503).end();
              }
            });
          },
        },
      ],
    });
    await proxy.listen();
    const send = (path, headers) =>
      fetch('http://127.0.0.1:' + proxy.httpServer.address().port + path, { method: 'POST', headers });
    for (const version of [0, 1]) {
      if (version) {
        await close(upstream);
        upstream = backend(1);
        await listen(upstream, backendPort);
      }
      for (const tok of [valid, valid.slice(5), ...invalids])
        assert.equal((await send('/api/chat', { authorization: 'Bearer ' + tok })).status, 403);
      assert.equal((await send('/internal/qualification/chat', { cookie: 'ordinary=synthetic' })).status, 403);
      assert.equal(counts[version], 0);
      assert.equal(await (await send('/api/chat', { cookie: 'ordinary=synthetic' })).text(), 'backend-' + version);
      assert.equal(counts[version], 1);
    }
    await close(filter);
    assert.equal((await send('/api/chat', { cookie: 'ordinary=synthetic' })).status, 503);
    assert.deepEqual(counts, [1, 1]);
  } finally {
    if (proxy) await proxy.close();
    if (filter.listening) await close(filter);
    await close(upstream);
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
