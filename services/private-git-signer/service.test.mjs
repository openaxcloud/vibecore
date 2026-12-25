import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { mkdtempSync as temp, readFileSync as read, writeFileSync as write, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import git from 'isomorphic-git';

test('isolated signer relays authenticated Git messages for two repository grants', async (t) => {
  const gitRoot = temp(join(tmpdir(), 'git-fixture-'));
  t.after(() => rmSync(gitRoot, { recursive: true, force: true }));

  const dir = temp(join(tmpdir(), 'signer-fixture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const exec = (cmd, args, cwd = cmd === 'git' ? gitRoot : dir) =>
    execFileSync(cmd, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    });
  exec('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=fixture-ca',
    '-keyout',
    'ca.key',
    '-out',
    'ca.crt',
  ]);

  for (const name of ['client', 'workspace', 'signer']) {
    exec('openssl', [
      'req',
      '-new',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      '/CN=' + name,
      '-keyout',
      name + '.key',
      '-out',
      name + '.csr',
    ]);
    write(
      join(dir, 'extensions'),
      'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=' + (name === 'signer' ? 'serverAuth' : 'clientAuth'),
    );
    exec('openssl', [
      'x509',
      '-req',
      '-in',
      name + '.csr',
      '-CA',
      'ca.crt',
      '-CAkey',
      'ca.key',
      '-CAcreateserial',
      '-days',
      '1',
      '-extfile',
      'extensions',
      '-out',
      name + '.crt',
    ]);
  }

  const cert = read(join(dir, 'client.crt')),
    key = read(join(dir, 'client.key')),
    ca = read(join(dir, 'ca.crt'));

  const peer = new X509Certificate(cert).fingerprint256;
  const authority = generateKeyPairSync('ed25519');
  write(join(dir, 'authority.pub'), authority.publicKey.export({ format: 'pem', type: 'spki' }));

  const remote = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const owner = /^\/(one|two)\.git\//.exec(url.pathname)?.[1];

    if (
      !owner ||
      req.headers.authorization !== 'Basic ' + Buffer.from('x-access-token:fixture-lease-' + owner).toString('base64')
    ) {
      res.writeHead(401).end();
      return;
    }

    const data = [];

    for await (const buf of req) {
      data.push(buf);
    }

    const body = Buffer.concat(data);

    const result = execFileSync('git', ['http-backend'], {
      input: body,
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_PROJECT_ROOT: gitRoot,
        GIT_HTTP_EXPORT_ALL: '1',
        REMOTE_USER: 'fixture',
        REQUEST_METHOD: req.method,
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        CONTENT_LENGTH: String(body.length),
      },
    });

    const split = result.indexOf('\r\n\r\n');
    res
      .writeHead(200, { 'content-type': /Content-Type: ([^\r]+)/i.exec(result.subarray(0, split).toString())[1] })
      .end(result.subarray(split + 4));
  });
  remote.listen(0, '127.0.0.1');
  await once(remote, 'listening');
  t.after(() => {
    remote.closeAllConnections();
    remote.close();
  });

  let child, port;

  async function restart() {
    if (child) {
      const done = once(child, 'exit');
      child.disconnect();
      await done;
    }

    child = fork(new URL('./signer.fixture.mjs', import.meta.url), [dir, String(remote.address().port), peer], {
      cwd: dir,
      execArgv: ['--import', import.meta.resolve('tsx')],
      env: { PATH: process.env.PATH },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    [port] = await once(child, 'message');
  }
  await restart();
  t.after(() => child.kill());

  const send = (token, body, authenticated = true) =>
    new Promise((resolve, reject) => {
      const r = request(
        {
          host: '127.0.0.1',
          port,
          ca,
          ...(authenticated === 'workspace'
            ? { cert: read(join(dir, 'workspace.crt')), key: read(join(dir, 'workspace.key')) }
            : authenticated
              ? { cert, key }
              : {}),
          agent: false,
          method: 'POST',
          path: '/v1/git',
          headers: { 'x-git-grant': token },
        },
        async (res) => {
          const data = [];

          for await (const b of res) {
            data.push(b);
          }
          resolve({ statusCode: res.statusCode, headers: res.headers, data: Buffer.concat(data) });
        },
      );
      r.on('error', reject);
      r.end(body);
    });

  for (const [i, owner] of ['one', 'two'].entries()) {
    exec('git', ['init', '-q', '-b', 'topic', owner]);

    const seed = join(gitRoot, owner);
    write(join(seed, 'proof'), owner + ' A\r\n');
    exec('git', ['add', 'proof'], seed);

    const commit = (cwd, msg) =>
      exec('git', ['-c', 'user.name=QA', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', msg], cwd);
    commit(seed, 'A');

    const a = exec('git', ['rev-parse', 'HEAD'], seed).toString().trim();
    exec('git', ['clone', '--bare', '-q', owner, owner + '.git']);
    exec('git', ['config', 'http.receivepack', 'true'], join(gitRoot, owner + '.git'));

    const signed = (body, op, phase, extra = {}) => {
      const now = Math.floor(Date.now() / 1000),
        g = {
          actorId: owner,
          repositoryId: 100 + i,
          installationId: 8 + i,
          op,
          phase,
          aud: 'private-git-signer-v1',
          peer,
          iat: now,
          exp: now + 25,
          nonce: randomBytes(32).toString('hex'),
          digest: createHash('sha256').update(body).digest('hex'),
        };

      for (const k of ['organizationId', 'projectId', 'workspaceId', 'connectionId', 'reservationId']) {
        g[k] = k + '-' + owner;
      }

      const payload = Buffer.from(JSON.stringify({ ...g, ...extra })).toString('base64url');

      return payload + '.' + sign(null, Buffer.from(payload), authority.privateKey).toString('base64url');
    };
    const empty = Buffer.alloc(0),
      grant = signed(empty, 'clone', 'discovery');
    await assert.rejects(send(grant, empty, false));
    assert.equal((await send(grant, empty, 'workspace')).statusCode, 403);
    assert.equal((await send(grant, empty)).statusCode, 200);

    if (i === 0) {
      await restart();
    }

    assert.equal((await send(grant, empty)).statusCode, 403);
    assert.equal((await send(signed(empty, 'clone', 'discovery', { repositoryId: 101 - i }), empty)).statusCode, 403);
    assert.equal((await send(signed(empty, 'clone', 'discovery', { exp: 1 }), empty)).statusCode, 403);

    const http = {
      request: async (r) => {
        const chunks = [];

        for await (const b of r.body ?? []) {
          chunks.push(b);
        }

        const body = Buffer.concat(chunks);

        const op = r.url.includes('git-receive-pack') ? 'push' : 'clone',
          phase = r.method === 'GET' ? 'discovery' : 'rpc';

        const response = await send(signed(body, op, phase), body);
        assert.equal(response.statusCode, 200);

        return {
          url: r.url,
          method: r.method,
          statusCode: 200,
          statusMessage: 'OK',
          headers: response.headers,
          body: [response.data],
        };
      },
    };
    const checkout = join(gitRoot, owner + '-work'),
      url = 'https://github.com/' + owner + '/repo.git';
    await git.clone({ fs, http, dir: checkout, url, ref: 'topic', singleBranch: true });
    assert.equal(exec('git', ['rev-parse', 'HEAD'], checkout).toString().trim(), a);
    write(join(checkout, 'proof'), owner + ' été B\r\n');
    exec('git', ['add', 'proof'], checkout);
    commit(checkout, 'B');
    await git.push({ fs, http, dir: checkout, url, ref: 'topic' });

    const check = join(gitRoot, owner + '-verify');
    exec('git', ['clone', '--no-local', '-q', owner + '.git', check]);
    assert.equal(
      exec('git', ['rev-parse', 'HEAD'], check).toString(),
      exec('git', ['rev-parse', 'HEAD'], checkout).toString(),
    );
    assert.equal(exec('git', ['rev-parse', 'HEAD^'], check).toString().trim(), a);
    assert.deepEqual(read(join(check, 'proof')), Buffer.from(owner + ' été B\r\n'));
    assert.doesNotMatch(read(join(checkout, '.git/config'), 'utf8'), /fixture-lease|PRIVATE KEY/);
  }
});
