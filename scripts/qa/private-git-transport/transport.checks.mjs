import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { installationProvider } from './installation-provider.mjs';
import { receiveTip } from '#private-git-checkout';
import { transfer } from './transport.mjs';

for (const [actor, repositoryId, installationId] of [
  ['one', 42, 8],
  ['two', 43, 9],
]) {
  test('authenticated smart HTTP for synthetic actor ' + actor, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'private-git-fixture-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const scratchParent = join(root, 'broker');
    await mkdir(scratchParent);
    const git = (cwd, ...args) =>
      execFileSync('git', args, {
        cwd,
        env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
      });
    git(root, 'init', '-q', '-b', 'topic', 'seed');
    const seed = join(root, 'seed');
    async function commit(dir, version) {
      await writeFile(join(dir, 'proof'), 'Été ' + version + '\r\n');
      git(dir, 'add', 'proof');
      git(dir, '-c', 'user.email=fixture@example.invalid', '-c', 'user.name=Fixture', 'commit', '-qm', version);
      return git(dir, 'rev-parse', 'HEAD').toString().trim();
    }
    const a = await commit(seed, 'A');
    git(root, 'clone', '--bare', '-q', seed, 'repo.git');
    git(join(root, 'repo.git'), 'config', 'http.receivepack', 'true');
    const fullName = actor + '/Repo';
    const remote = 'https://github.com/' + fullName + '.git';
    const scope = {
      actorId: actor,
      organizationId: 'org-' + actor,
      projectId: 'project-' + actor,
      workspaceId: 'workspace-' + actor,
      connectionId: 'connection-' + actor,
    };
    const binding = {
      ...scope,
      fullName,
      workspaceRemote: remote,
      installationId,
      repositoryId,
      active: true,
    };
    const token = 'SYNTHETIC_TEST_ONLY_' + actor;
    const basic = 'Basic ' + Buffer.from('x-access-token:' + token).toString('base64');
    let httpStatus,
      userStatus,
      canWrite = true,
      selectedId = repositoryId,
      leaseId = repositoryId,
      requests = 0,
      issued = 0,
      released = 0;
    const server = createServer(async (req, res) => {
      requests++;
      if (req.headers.authorization !== basic) {
        res.writeHead(401).end();
        return;
      }
      if (httpStatus) {
        res.writeHead(httpStatus).end(token);
        return;
      }
      const url = new URL(req.url, 'http://fixture.local');
      const body = [];
      for await (const chunk of req) body.push(chunk);
      const result = execFileSync('git', ['http-backend'], {
        input: Buffer.concat(body),
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_PROJECT_ROOT: root,
          GIT_HTTP_EXPORT_ALL: '1',
          REMOTE_USER: 'fixture',
          REQUEST_METHOD: req.method,
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          CONTENT_TYPE: req.headers['content-type'] ?? '',
          CONTENT_LENGTH: String(Buffer.concat(body).length),
        },
      });
      const split = result.indexOf('\r\n\r\n');
      const type = /Content-Type: ([^\r]+)/i.exec(result.subarray(0, split).toString())[1];
      res.setHeader('content-type', type);
      res.end(result.subarray(split + 4));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(
      () =>
        new Promise((resolve) => {
          server.close(resolve);
          server.closeAllConnections();
        }),
    );
    const local = 'http://127.0.0.1:' + server.address().port;
    const ports = {
      scratchParent,
      grantStore: async () => binding,
      provider: installationProvider({
        activeUserToken: async (connection) => {
          assert.equal(connection, scope.connectionId);
          return { value: 'synthetic-user-only', generation: 1 };
        },
        markRejectedUserToken: async () => {},
        signAppJwt: async () => 'synthetic-app-only',
        async fetchApi(endpoint, init) {
          assert.equal(init.redirect, 'error');
          if (endpoint === 'https://api.github.com/repositories/' + repositoryId) {
            assert.equal(init.headers.authorization, 'Bearer synthetic-user-only');
            return Response.json(
              { id: selectedId, full_name: fullName, permissions: { pull: true, push: canWrite } },
              { status: userStatus ?? 200 },
            );
          }
          if (endpoint === 'https://api.github.com/app/installations/' + installationId + '/access_tokens') {
            assert.equal(init.headers.authorization, 'Bearer synthetic-app-only');
            const body = JSON.parse(init.body);
            assert.deepEqual(body.repository_ids, [repositoryId]);
            issued++;
            return Response.json({
              token,
              repositories: [{ id: leaseId }],
              permissions: body.permissions,
              expires_at: new Date(Date.now() + 60000).toISOString(),
            });
          }
          assert.equal(endpoint, 'https://api.github.com/installation/token');
          assert.equal(init.headers.authorization, 'Bearer ' + token);
          assert.equal(init.method, 'DELETE');
          released++;
          return new Response(null, { status: 204 });
        },
      }),
      async fetchGit(url, init) {
        assert.ok(url.startsWith(remote + '/'));
        assert.equal(init.redirect, 'error');
        return fetch(local + '/repo.git' + url.slice(remote.length), init);
      },
    };
    const clone = { kind: 'clone', remote, branch: 'topic' };
    let push;
    await t.test('server requires authentication; clone reads A and independent clone reads B', async () => {
      assert.equal((await fetch(local + '/repo.git/info/refs?service=git-upload-pack')).status, 401);
      const snapshot = await transfer(scope, { ...clone, includeObjects: true }, ports);
      assert.equal(snapshot.oid, a);
      const received = join(root, 'project');
      const files = await receiveTip(received, snapshot, 'topic', remote);
      assert.deepEqual(files, [{ path: 'proof', bytes: Buffer.from('Été A\r\n') }]);
      assert.equal(git(received, 'status', '--porcelain').toString(), '');
      assert.equal(git(received, 'rev-parse', 'HEAD').toString().trim(), a);
      assert.ok(!(await readFile(join(received, '.git/config'), 'utf8')).includes(token));
      const b = await commit(received, 'B');
      const objects = git(received, 'rev-list', '--objects', 'HEAD')
        .toString()
        .trim()
        .split('\n')
        .map((line) => {
          const oid = line.split(' ')[0],
            type = git(received, 'cat-file', '-t', oid).toString().trim();
          return { oid, type, bytes: git(received, 'cat-file', type, oid) };
        });
      push = { ...clone, kind: 'push', objects, oid: b };
      assert.deepEqual(await transfer(scope, push, ports), { oid: b });
      git(root, 'clone', '-q', '--no-local', join(root, 'repo.git'), 'check');
      const dir = join(root, 'check');
      assert.equal(git(dir, 'rev-parse', 'HEAD^').toString().trim(), a);
      assert.equal(git(dir, 'rev-parse', 'HEAD').toString().trim(), b);
      assert.deepEqual(await readFile(join(dir, 'proof')), Buffer.from('Été B\r\n'));
      assert.ok(!(await readFile(join(dir, '.git/config'), 'utf8')).includes(token));
    });
    await t.test('scope, repository, write permission and changed origin denied before issue', async () => {
      const prev = issued,
        seen = requests;
      for (const field of Object.keys(scope))
        await assert.rejects(transfer({ ...scope, [field]: 'other' }, clone, ports), { status: 403 });
      await assert.rejects(
        transfer(
          scope,
          { ...push, remote: 'https://github.com/' + (actor === 'one' ? 'two' : 'one') + '/Repo.git' },
          ports,
        ),
        {
          status: 403,
        },
      );
      selectedId = repositoryId === 42 ? 43 : 42;
      await assert.rejects(transfer(scope, clone, ports), { status: 403 });
      selectedId = repositoryId;
      canWrite = false;
      await assert.rejects(transfer(scope, push, ports), { status: 403 });
      canWrite = true;
      binding.active = false;
      await assert.rejects(transfer(scope, clone, ports), { status: 403 });
      binding.active = true;
      assert.equal(issued, prev);
      assert.equal(requests, seen);
    });
    await t.test('unconfigured, revoked, forbidden and mis-scoped installation cases', async () => {
      await assert.rejects(transfer(scope, clone, {}), { status: 503 });
      for (const status of [401, 403]) {
        userStatus = status;
        await assert.rejects(transfer(scope, clone, ports), (e) => e.status === status && !String(e).includes(token));
        userStatus = undefined;
        httpStatus = status;
        await assert.rejects(transfer(scope, clone, ports), (e) => e.status === status && !String(e).includes(token));
        httpStatus = undefined;
      }
      leaseId = 41;
      const prev = requests;
      await assert.rejects(transfer(scope, clone, ports), { status: 403 });
      assert.equal(requests, prev);
    });
    assert.equal(issued, released);
    assert.deepEqual(await readdir(scratchParent), []);
  });
}

test('root manifest has unique keys and Node resolves the four combined package imports', async () => {
  const { parseDocument } = await import('yaml');
  const root = new URL('../../../', import.meta.url);
  const manifest = await readFile(new URL('package.json', root), 'utf8');
  JSON.parse(manifest);
  assert.deepEqual(parseDocument(manifest, { uniqueKeys: true }).errors, []);
  for (const [alias, path] of Object.entries({
    '#private-git-checkout': 'services/api/src/private-git-checkout.mjs',
    '#private-git-registry': 'services/api/src/private-git-registry.mjs',
    '#private-git-commands': 'services/api/src/private-git-commands.mjs',
    '#qualification-attestation': 'packages/security/src/qualification-attestation.mjs',
  })) {
    assert.equal(import.meta.resolve(alias), new URL(path, root).href);
    await import(alias);
  }
});
