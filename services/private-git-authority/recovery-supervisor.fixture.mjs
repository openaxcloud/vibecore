// Test resources only. The ordinary API and production authority, signer and supervisor handle the operations.
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { createHash, generateKeyPairSync, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import fs, { readFileSync as read, writeFileSync as write } from 'node:fs';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

export async function recoverySupervisor({ dir, connectionString, scope, entries }) {
  const gitRoot = dir;

  const exec = (cmd, args, cwd = dir) =>
    execFileSync(cmd, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    });

  const gitExec = (cwd, args) => exec('git', args, cwd).toString().trim();

  const seed = join(dir, 'seed'),
    bare = join(dir, 'one.git');
  await mkdir(seed);
  gitExec(seed, ['init', '-q', '-b', 'main']);
  await writeFile(join(seed, 'proof.txt'), entries[0].content);
  gitExec(seed, ['add', 'proof.txt']);
  gitExec(seed, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'original']);
  gitExec(dir, ['clone', '-q', '--bare', seed, bare]);
  gitExec(bare, ['config', 'http.receivepack', 'true']);

  const original = gitExec(bare, ['rev-parse', 'HEAD']);
  await mkdir(join(dir, 'files'), { recursive: true });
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

  for (const name of ['client', 'api', 'workspace', 'signer', 'authority']) {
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
      'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=' +
        (name === 'authority'
          ? 'serverAuth'
          : ['client', 'signer'].includes(name)
            ? 'serverAuth,clientAuth'
            : 'clientAuth'),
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

  const boundary = Promise.withResolvers();
  write(join(dir, 'grant.fixture.key'), authority.privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });

  const authorityProcess = fork(
    new URL('./current-authority.fixture.mjs', import.meta.url),
    [dir, peer, new X509Certificate(read(join(dir, 'signer.crt'))).fingerprint256],
    {
      execArgv: ['--import', import.meta.resolve('tsx')],
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'test',
        DATABASE_URL: connectionString,
        DATABASE_POOL_MAX: '1',
        CONFIG_ENCRYPTION_KEY: 'isolated-test-encryption',
      },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    },
  );

  const [{ port: authPort }] = await Promise.race([
    once(authorityProcess, 'message'),
    once(authorityProcess, 'exit').then(() => {
      throw Error('authority startup');
    }),
  ]);
  authorityProcess.on('message', (m) => {
    if (m.manifestBarrier === scope.projectId && m.manifestBarrier) {
      boundary.resolve();
    }
  });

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

  const mount = join(dir, 'wire-mount');
  fs.mkdirSync(mount);

  for (const [src, dst] of [
    ['ca.crt', 'ca.crt'],
    ['client.key', 'tls.key'],
    ['client.crt', 'tls.crt'],
  ]) {
    fs.copyFileSync(join(dir, src), join(mount, dst));
  }

  for (const role of ['api', 'authority', 'signer']) {
    write(join(mount, role + '.fingerprint'), new X509Certificate(read(join(dir, role + '.crt'))).fingerprint256);
  }

  const signer = fork(
    new URL('../private-git-signer/signer.fixture.mjs', import.meta.url),
    [dir, String(remote.address().port), peer, String(authPort)],
    {
      execArgv: ['--import', import.meta.resolve('tsx')],
      env: { PATH: process.env.PATH },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    },
  );

  const [signerPort] = await once(signer, 'message');

  const wire = fork(
    new URL('../private-git-supervisor/wire.fixture.mjs', import.meta.url),
    [mount, 'https://127.0.0.1:' + authPort, 'https://127.0.0.1:' + signerPort],
    { execArgv: [], env: { PATH: process.env.PATH }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
  );

  const [port] = await once(wire, 'message');

  return {
    boundary: boundary.promise,
    publicKey: peer,
    origin: 'https://127.0.0.1:' + port,
    workspaceIdentity: {
      ca: ca.toString(),
      cert: read(join(dir, 'workspace.crt'), 'utf8'),
      key: read(join(dir, 'workspace.key'), 'utf8'),
    },
    identity: { ca: ca.toString(), cert: read(join(dir, 'api.crt'), 'utf8'), key: read(join(dir, 'api.key'), 'utf8') },
    async permit(v) {
      const ack = once(authorityProcess, 'message');
      authorityProcess.send({ permitted: v });
      assert.equal((await ack)[0].permitted, v);
    },
    async close() {
      const children = [wire, signer, authorityProcess];
      const exits = children.map((c) => once(c, 'exit'));

      for (const c of children) {
        c.kill();
      }
      await Promise.all(exits);
      remote.closeAllConnections();
      await new Promise((r) => remote.close(r));
    },
    async verify(bytes) {
      const independent = join(dir, 'independent');
      gitExec(dir, ['clone', '-q', '--no-local', bare, independent]);

      const oid = gitExec(join(dir, 'files', scope.projectId), ['rev-parse', 'HEAD']);
      assert.notEqual(oid, original);
      assert.equal(gitExec(independent, ['rev-parse', 'HEAD']), oid);
      assert.equal(gitExec(independent, ['rev-parse', 'HEAD^']), original);
      assert.equal(gitExec(independent, ['branch', '--show-current']), 'main');
      assert.equal(gitExec(bare, ['rev-parse', 'refs/heads/main']), oid);
      assert.deepEqual(await readFile(join(independent, 'proof.txt')), bytes);

      const workspace = join(dir, 'files', scope.projectId);

      for (const entry of fs.readdirSync(workspace, { recursive: true, withFileTypes: true })) {
        if (entry.isFile()) {
          const raw = read(join(entry.parentPath, entry.name));

          for (const marker of ['PRIVATE KEY-----', 'local-provider-fixture', 'fixture-lease-one']) {
            assert.equal(raw.includes(marker), false, 'credential marker in checkout');
          }
        }
      }

      return {
        branch: 'main',
        commit: oid,
        parent: original,
        bytes: bytes.length,
        fileSha256: createHash('sha256').update(bytes).digest('hex'),
      };
    },
  };
}
