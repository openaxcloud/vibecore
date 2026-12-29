import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { mkdtempSync as temp, readFileSync as read, writeFileSync as write, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import git from 'isomorphic-git';
import JSZip from 'jszip';
import { tsImport } from 'tsx/esm/api';

import { authorityClient } from './authority-client.mjs';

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

  const { acceptanceAuthority } = await tsImport('../private-git-authority/acceptance.fixture.mjs', import.meta.url);

  const acl = await acceptanceAuthority({
    dir: join(dir, 'pg'),
    admission: (binding, operation) => privateGitAdmission(store, binding, operation),
    signingKey: authority.privateKey,
    transportFingerprint: peer,
    signerFingerprint: new X509Certificate(read(join(dir, 'signer.crt'))).fingerprint256,
    tls: { ca, key: read(join(dir, 'authority.key')), cert: read(join(dir, 'authority.crt')) },
  });
  t.after(() => acl.close());

  const issue = authorityClient('https://127.0.0.1:' + acl.port, { ca, key, cert });

  let loseReceipt = false;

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

    if (loseReceipt && req.method === 'POST' && url.pathname.endsWith('/git-receive-pack')) {
      loseReceipt = false;
      res.destroy();

      return;
    }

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

  let child, port, wire, wirePort;

  async function restart() {
    if (child) {
      const done = once(child, 'exit');
      child.disconnect();
      await done;
    }

    child = fork(
      new URL('./signer.fixture.mjs', import.meta.url),
      [dir, String(remote.address().port), peer, String(acl.port)],
      {
        cwd: dir,
        execArgv: ['--import', import.meta.resolve('tsx')],
        env: { PATH: process.env.PATH },
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      },
    );
    [port] = await once(child, 'message');

    if (wire) {
      const ended = once(wire, 'exit');
      wire.disconnect();
      await ended;
    }

    wire = fork(
      new URL('../private-git-supervisor/wire.fixture.mjs', import.meta.url),
      [mount, 'https://127.0.0.1:' + acl.port, 'https://127.0.0.1:' + port],
      { env: { PATH: process.env.PATH }, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
    );
    [wirePort] = await Promise.race([
      once(wire, 'message'),
      once(wire, 'exit').then(() => {
        throw Error('wire exited');
      }),
    ]);
  }
  await restart();
  t.after(() => {
    child.kill();
    wire.kill();
  });

  async function readiness(role) {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: wirePort,
          path: '/ready',
          ca,
          cert: read(join(dir, role + '.crt')),
          key: read(join(dir, role + '.key')),
          agent: false,
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.once('error', reject);
      req.end();
    });
  }
  assert.equal(await readiness('api'), 204);
  assert.equal(await readiness('workspace'), 403);

  const { verifyPeers } = await import('../private-git-supervisor/wire.mjs');
  await assert.rejects(verifyPeers({ directory: mount, authority: 'https://127.0.0.1:' + acl.port }));
  await assert.rejects(
    verifyPeers({ directory: mount, authority: 'https://127.0.0.1:' + port, signer: 'https://127.0.0.1:' + acl.port }),
  );

  const send = (token, body, authenticated = true, viaWire = false) =>
    new Promise((resolve, reject) => {
      const r = request(
        {
          host: '127.0.0.1',
          port: viaWire ? wirePort : port,
          ca,
          ...(authenticated === 'workspace'
            ? { cert: read(join(dir, 'workspace.crt')), key: read(join(dir, 'workspace.key')) }
            : authenticated
              ? viaWire
                ? { cert: read(join(dir, 'api.crt')), key: read(join(dir, 'api.key')) }
                : { cert, key }
              : {}),
          agent: false,
          method: 'POST',
          path: '/v1/git',
          headers: { [viaWire ? 'x-command-id' : 'x-git-grant']: token },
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

  const { buildApiApp, privateGitAdmission } = await tsImport('../api/src/app.ts', import.meta.url);
  const { TestApiStore } = await tsImport('../api/src/tests/test-api-store.ts', import.meta.url);
  const oldStorage = process.env.PROJECT_STORAGE_DIR;
  process.env.PROJECT_STORAGE_DIR = gitRoot;
  t.after(() => {
    if (oldStorage === undefined) {
      delete process.env.PROJECT_STORAGE_DIR;
    } else {
      process.env.PROJECT_STORAGE_DIR = oldStorage;
    }
  });

  const store = new TestApiStore();
  const handlers = new Map();

  const lookup = (input) => {
    const handler = handlers.get(input.actorId);

    if (!handler) {
      throw Object.assign(new Error(), { status: 403 });
    }

    return handler;
  };

  const app = await buildApiApp({
    store,
    loggerStream: { write() {} },
    emailProvider: { async send() {} },
    privateGithub: {
      resolveRepositoryId: (input) => lookup(input).resolveRepositoryId(input),
      reserve: (input) => lookup(input).reserve(input),
      importReserved: (input) => lookup(input).importReserved(input),
      activate: (input) => lookup(input).activate(input),
      push: (input) => lookup(input).push(input),
    },
  });
  t.after(() => app.close());

  const previousApi = process.env.SAAS_API_URL;
  const apiOrigin = await app.listen({ port: 0, host: '127.0.0.1' });
  process.env.SAAS_API_URL = apiOrigin;
  t.after(() => {
    if (previousApi === undefined) {
      delete process.env.SAAS_API_URL;
    } else {
      process.env.SAAS_API_URL = previousApi;
    }
  });

  const { action: panelAction } = await tsImport(
    '../../app/routes/api.projects.$projectId.ide-panel.$panel.ts',
    import.meta.url,
  );

  const { privateGitWireClient } = await tsImport('../api/src/private-git-wire-client.ts', import.meta.url);

  const wireClient = (role = 'api') =>
    privateGitWireClient({
      origin: 'https://127.0.0.1:' + wirePort,
      ca,
      key: read(join(dir, role + '.key')),
      cert: read(join(dir, role + '.crt')),
      fingerprint: peer,
    });

  let previousToken;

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

    const registered = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: {
        email: owner + '@example.invalid',
        name: owner,
        password: 'synthetic-test-only',
        organizationName: owner,
      },
    });
    assert.equal(registered.statusCode, 201);

    const auth = registered.json(),
      headers = { authorization: 'Bearer ' + auth.token };
    const connection = await store.upsertUserConnection({
      userId: auth.user.id,
      createdByUserId: auth.user.id,
      provider: 'github',
      externalAccountId: owner,
      externalAccountLabel: owner,
      accessTokenEncrypted: 'unused-synthetic',
      scopes: [],
    });

    const api = (method, url, payload) => app.inject({ method, url, headers, payload });

    let binding, workspaceId, checkout;

    const url = 'https://github.com/' + owner + '/repo.git';
    const path = '/orgs/' + auth.organization.id + '/projects/import/github';
    handlers.set(auth.user.id, {
      async resolveRepositoryId(input) {
        assert.equal(input.fullName, owner + '/repo');
        assert.equal(input.connectionId, connection.id);

        return 100 + i;
      },
      async reserve(input) {
        assert.equal(input.organizationId, auth.organization.id);
        assert.equal(input.connectionId, connection.id);
        assert.equal(input.repositoryId, 100 + i);
        binding = await acl.reserve(owner, i, input.actorId, input.organizationId, input.connectionId);
        workspaceId = 'import:' + binding.reservationId;

        return { reservationId: binding.reservationId };
      },
      async importReserved(input) {
        assert.equal(input.reservationId, binding.reservationId);
        assert.equal(input.repositoryUrl, url);
        await checkIdentityAndReplay();
        checkout = join(gitRoot, binding.reservedProjectId);
        await git.clone({ fs, http: httpFor('clone'), dir: checkout, url, ref: 'topic', singleBranch: true });

        return {
          projectId: binding.reservedProjectId,
          imported: {
            remoteUrl: url,
            defaultBranch: 'topic',
            files: [
              { path: 'proof', content: read(join(checkout, 'proof'), 'utf8'), updatedAt: new Date().toISOString() },
            ],
          },
        };
      },
      async activate(input) {
        assert.equal(input.projectId, binding.reservedProjectId);

        const manifest = await store.getProjectIdeState(input.projectId);
        await acl.publish(binding, manifest.state.files.entries);

        const confirm = () =>
          wireClient().confirmRecovery(() =>
            acl.admit({
              purpose: 'confirmRecovery',
              actorId: binding.actorId,
              organizationId: binding.organizationId,
              connectionId: binding.connectionId,
              reservationId: binding.reservationId,
              projectId: binding.reservedProjectId,
              installationId: binding.installationId,
              repositoryId: binding.repositoryId,
              fullName: binding.fullName,
              permission: binding.permission,
            }),
          );
        await confirm();
        workspaceId = await acl.resume(binding);
      },
      async push(input) {
        assert.equal(input.projectId, binding.reservedProjectId);
        assert.equal(await git.getConfig({ fs, dir: checkout, path: 'remote.origin.url' }), url);
        await git.push({ fs, http: httpFor('push'), dir: checkout, url, ref: input.branch });

        return { pushed: true, branch: input.branch };
      },
    });

    const command = async (body, op, phase, extra = {}) => {
      const id = await acl.admit({
        actorId: binding.actorId,
        organizationId: binding.organizationId,
        projectId: binding.reservedProjectId,
        workspaceId,
        connectionId: binding.connectionId,
        reservationId: binding.reservationId,
        installationId: binding.installationId,
        repositoryId: binding.repositoryId,
        op,
        phase,
        digest: createHash('sha256').update(body).digest('hex'),
        ...extra,
      });

      return id;
    };

    const signed = async (...args) =>
      (await issue('/v1/private-git/issue', { commandId: await command(...args) })).grant;

    const empty = Buffer.alloc(0);

    async function checkIdentityAndReplay() {
      const grant = await signed(empty, 'clone', 'discovery');
      await assert.rejects(send(grant, empty, false));
      assert.equal((await send(grant, empty, 'workspace')).statusCode, 403);
      assert.equal((await send(grant, empty)).statusCode, 200);

      if (i === 0) {
        await restart();
      }

      assert.equal((await send(grant, empty)).statusCode, 403);
      await assert.rejects(signed(empty, 'clone', 'discovery', { repositoryId: 101 - i }), { status: 403 });
      await assert.rejects(signed(empty, 'clone', 'discovery', { actorId: 'other' }), { status: 403 });
    }

    const httpFor = (op) =>
      wireClient().forOperation(url, op, (phase, digest) => command(empty, op, phase, { digest }));

    let rejectedAdmissions = 0;
    await assert.rejects(
      wireClient('workspace')
        .forOperation(url, 'clone', () => {
          rejectedAdmissions++;
          return randomUUID();
        })
        .request({ method: 'GET', url: url + '/info/refs?service=git-upload-pack' }),
      { status: 403 },
    );
    assert.equal(rejectedAdmissions, 0);

    const { action: importAction } = await tsImport('../../app/lib/import-github-action.server.ts', import.meta.url);
    const choices = await api('GET', path + '/connections');
    assert.deepEqual(choices.json().connections, [{ id: connection.id, label: owner }]);

    const imported = await importAction({
      request: new Request(apiOrigin + '/import-github', {
        method: 'POST',
        headers: { cookie: 'vc_session=' + encodeURIComponent(auth.token) },
        body: new URLSearchParams({ connectionId: connection.id, repositoryUrl: url, branch: 'topic' }),
      }),
      params: {},
    });
    assert.equal(imported.status, 302);

    const projectId = binding.reservedProjectId;
    assert.ok(imported.headers.get('location'));
    assert.equal((await store.getProject(projectId)).id, projectId);
    assert.equal(projectId, binding.reservedProjectId);
    assert.equal(exec('git', ['rev-parse', 'HEAD'], checkout).toString().trim(), a);

    const project = '/projects/' + projectId;
    const zip = new JSZip();
    zip.file('proof', owner + ' été B\r\n');

    const edited = await api('POST', project + '/files/import/zip', {
      zipBase64: await zip.generateAsync({ type: 'base64' }),
      replaceExisting: false,
    });
    assert.equal(edited.statusCode, 200, edited.body);

    if (previousToken) {
      const denied = await app.inject({
        method: 'POST',
        url: project + '/git/push',
        headers: { authorization: 'Bearer ' + previousToken },
        payload: { branch: 'topic' },
      });
      assert.ok([403, 404].includes(denied.statusCode));
    }

    previousToken = auth.token;

    const submit = (intent) =>
      panelAction({
        request: new Request(apiOrigin + '/api/projects/' + projectId + '/ide-panel/git', {
          method: 'POST',
          headers: { cookie: 'vc_session=' + encodeURIComponent(auth.token) },
          body: new URLSearchParams({ intent, branch: 'topic', message: 'B', stagedFiles: 'proof' }),
        }),
        params: { projectId, panel: 'git' },
      });

    if (i === 1) {
      loseReceipt = true;
      await assert.rejects(submit('commit-push'), (error) => error?.data?.code === 'GIT_OPERATION_UNCONFIRMED');
      assert.equal(loseReceipt, false);

      const tip = exec('git', ['rev-parse', 'HEAD'], checkout).toString().trim();
      assert.notEqual(tip, a);
      assert.equal(
        exec('git', ['rev-parse', 'HEAD'], join(gitRoot, owner + '.git'))
          .toString()
          .trim(),
        tip,
      );
      await restart();
    }

    const panel = await submit(i === 1 ? 'push' : 'commit-push');
    assert.equal(panel.init?.status ?? 200, 200);
    assert.equal(panel.data.ok, true);

    const check = join(gitRoot, owner + '-verify');
    exec('git', ['clone', '--no-local', '-q', owner + '.git', check]);
    assert.equal(
      exec('git', ['rev-parse', 'HEAD'], check).toString(),
      exec('git', ['rev-parse', 'HEAD'], checkout).toString(),
    );
    assert.equal(exec('git', ['rev-parse', 'HEAD^'], check).toString().trim(), a);
    assert.deepEqual(read(join(check, 'proof')), Buffer.from(owner + ' été B\r\n'));
    assert.doesNotMatch(read(join(checkout, '.git/config'), 'utf8'), /fixture-lease|PRIVATE KEY/);

    if (i === 0) {
      const offline = await buildApiApp({ store, loggerStream: { write() {} }, emailProvider: { async send() {} } });

      try {
        const denied = await offline.inject({
          method: 'POST',
          url: project + '/git/push',
          headers,
          payload: { branch: 'topic' },
        });
        assert.equal(denied.statusCode, 503);
        assert.equal(denied.json().code, 'PRIVATE_GIT_UNAVAILABLE');
      } finally {
        await offline.close();
      }

      const noop = await api('POST', project + '/git/commit', { files: ['proof'], message: 'duplicate' });
      assert.equal(noop.statusCode, 400);
      assert.equal(noop.json().code, 'GIT_NOTHING_TO_COMMIT');

      write(join(check, 'proof'), owner + ' C');
      exec('git', ['add', 'proof'], check);
      commit(check, 'C');
      exec('git', ['push', 'origin', 'topic'], check);

      const current = exec('git', ['rev-parse', 'HEAD'], check).toString();
      const local = exec('git', ['rev-parse', 'HEAD'], checkout).toString();
      assert.notEqual(local, current);

      for (const [language, recovery] of [
        ['en', /Fetch the remote branch/],
        ['fr', /Récupérez la branche distante/],
      ]) {
        const stale = await app.inject({
          method: 'POST',
          url: project + '/git/push',
          headers: { ...headers, 'accept-language': language },
          payload: { branch: 'topic' },
        });
        assert.equal(stale.statusCode, 409);
        assert.equal(stale.json().code, 'GIT_PUSH_NON_FAST_FORWARD');
        assert.match(stale.json().error, recovery);
        assert.notEqual(stale.json().pushed, true);
      }

      await assert.rejects(submit('push'), (error) => {
        assert.equal(error.init.status, 409);
        assert.equal(error.data.ok, false);
        assert.equal(error.data.code, 'GIT_PUSH_NON_FAST_FORWARD');
        assert.match(error.data.error, /Fetch the remote branch/);

        return true;
      });
      assert.equal(exec('git', ['rev-parse', 'HEAD'], checkout).toString(), local);
      assert.equal(exec('git', ['rev-parse', 'HEAD'], join(gitRoot, owner + '.git')).toString(), current);
    }

    const outstanding = await signed(empty, 'push', 'discovery');
    await acl.revoke(binding);
    await assert.rejects(
      wireClient().confirmRecovery(() =>
        acl.admit({
          purpose: 'confirmRecovery',
          actorId: binding.actorId,
          organizationId: binding.organizationId,
          connectionId: binding.connectionId,
          reservationId: binding.reservationId,
          projectId: binding.reservedProjectId,
          installationId: binding.installationId,
          repositoryId: binding.repositoryId,
          fullName: binding.fullName,
          permission: binding.permission,
        }),
      ),
      { status: 403 },
    );
    assert.equal((await send(outstanding, empty)).statusCode, 403);
  }

  const signerExit = once(child, 'exit');
  child.disconnect();
  await signerExit;
  assert.equal(await readiness('api'), 503);
});
