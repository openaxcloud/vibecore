// Test supervisor and provider use synthetic credentials and a fixed, disposable local repository.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import git from 'isomorphic-git';
import { tsImport } from 'tsx/esm/api';
import { repositoryAccess } from './current-access.mjs';
import { privateRepositoryRegistry } from './registry.mjs';

export async function recoverySupervisor({ dir, db, scope, remote, entries }) {
  const { exportTip, receiveTip } = await tsImport(
    '../../scripts/qa/private-git-transport/checkout-objects.mjs',
    import.meta.url,
  );

  const { privateKey, publicKey } = generateKeyPairSync('ed25519');

  const seed = join(dir, 'seed'),
    bare = join(dir, 'remote.git');

  const registry = privateRepositoryRegistry(db);

  let work;

  const boundary = Promise.withResolvers();

  let pause = true;

  const exec = (cwd, args) =>
    execFileSync('git', args, {
      cwd,
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
      .toString()
      .trim();
  await mkdir(seed);
  exec(seed, ['init', '-q', '-b', 'main']);
  await writeFile(join(seed, entries[0].path), entries[0].content);
  exec(seed, ['add', 'proof.txt']);
  exec(seed, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'original']);
  exec(dir, ['clone', '-q', '--bare', seed, bare]);

  const original = exec(bare, ['rev-parse', 'HEAD']);
  await mkdir(join(dir, 'files'), { recursive: true });

  let permission = true;

  const access = repositoryAccess({
    admission: async (b) => Object.keys(scope).every((k) => scope[k] === b[k]),
    loadConnection: async (id, actorId) => ({
      id,
      userId: actorId,
      provider: 'github',
      status: 'active',
      externalAccountId: '27',
      token: 'fixture-only',
    }),
    request: async (url, opts) => {
      assert.equal(opts.redirect, 'error');
      assert.equal(opts.headers.authorization, 'Bearer fixture-only');

      if (url === 'https://api.github.com/user') {
        return Response.json({ id: 27 });
      }

      assert.equal(url, 'https://api.github.com/repositories/' + scope.repositoryId);

      return Response.json({
        id: scope.repositoryId,
        full_name: scope.fullName,
        permissions: { pull: permission, push: permission },
      });
    },
  });

  return {
    boundary: boundary.promise,
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    permit(value) {
      permission = value;
    },
    async respond(child, message) {
      if (message?.protocol !== 'vibecore-private-git/1') {
        return;
      }

      let value,
        status = 200;

      try {
        const { input, op } = message;

        if (op === 'hello') {
          const operations = ['resolveRepositoryId', 'reserve', 'importReserved', 'authorizeRecovery', 'push'];
          assert.deepEqual(input.operations, operations);
          value = {
            signature: sign(
              null,
              Buffer.from(JSON.stringify([message.protocol, input.nonce, ...operations])),
              privateKey,
            ).toString('base64url'),
          };
        } else if (op === 'resolveRepositoryId') {
          assert.equal(input.fullName, scope.fullName);
          assert.equal(input.connectionId, scope.connectionId);
          assert.equal(input.actorId, scope.actorId);
          assert.equal(input.organizationId, scope.organizationId);
          await access(scope, 'clone');
          value = scope.repositoryId;
        } else if (op === 'reserve') {
          assert.equal(input.repositoryId, scope.repositoryId);
          assert.equal(input.connectionId, scope.connectionId);
          assert.equal(input.actorId, scope.actorId);
          assert.equal(input.organizationId, scope.organizationId);
          await access(scope, 'clone');

          const grant = await registry.reserve(scope);
          assert.ok(grant);
          scope.reservationId = grant.reservationId;
          scope.projectId = grant.reservedProjectId;
          value = { reservationId: grant.reservationId };
        } else if (op === 'importReserved') {
          assert.equal(input.actorId, scope.actorId);
          assert.equal(input.organizationId, scope.organizationId);
          assert.equal(input.repositoryUrl, remote);
          assert.equal(input.reservationId, scope.reservationId);
          await access(scope, 'clone');
          assert.ok(await registry.claim(input.reservationId, input.actorId, input.organizationId));
          work = join(dir, 'files', scope.projectId);

          const trustedClone = join(dir, 'imported');
          exec(dir, ['clone', '--no-local', '-q', bare, trustedClone]);

          const materialized = await receiveTip(work, await exportTip(trustedClone, original), 'main', remote);
          const importedFiles = materialized.map((f) => ({ path: f.path, content: f.bytes.toString('utf8') }));
          assert.deepEqual(importedFiles, entries);
          assert.ok(
            await registry.expectEntries(input.reservationId, input.actorId, input.organizationId, importedFiles),
          );
          value = {
            projectId: scope.projectId,
            imported: {
              remoteUrl: remote,
              defaultBranch: 'main',
              files: importedFiles.map((f) => ({ ...f, updatedAt: new Date().toISOString() })),
            },
          };
        } else if (op === 'authorizeRecovery') {
          if (pause) {
            pause = false;
            boundary.resolve();

            return;
          }

          await access(input, input.permission === 'write' ? 'push' : 'clone');
          value = { authorized: true, scope: input };
        } else if (op === 'push') {
          assert.equal(input.actorId, scope.actorId);
          assert.equal(input.organizationId, scope.organizationId);
          assert.equal(input.projectId, scope.projectId);
          assert.equal(input.workspaceId, 'ws-' + scope.projectId);
          assert.equal(input.branch, 'main');

          const { rows } = await db.query(
            'SELECT "projectId","revokedAt" FROM "GitHubPrivateImport" WHERE "reservationId"=$1',
            [scope.reservationId],
          );
          assert.equal(rows[0].projectId, scope.projectId);
          assert.equal(rows[0].revokedAt, null);
          await access(scope, 'push');
          assert.equal(await git.getConfig({ fs, dir: work, path: 'remote.origin.url' }), remote);

          const target = join(dir, 'trusted-push');
          exec(dir, ['clone', '-q', '--no-local', bare, target]);

          const oid = await git.resolveRef({ fs, dir: work, ref: 'refs/heads/main' });
          const tip = await exportTip(work, oid);

          for (const { type, bytes, oid: expected } of tip.objects) {
            assert.equal(await git.writeObject({ fs, dir: target, type, object: bytes, format: 'content' }), expected);
          }
          exec(target, ['update-ref', 'refs/heads/main', oid, original]);
          exec(target, ['push', 'origin', 'refs/heads/main']);
          value = { pushed: true, branch: 'main' };
        } else {
          throw Object.assign(Error(), { status: 503 });
        }
      } catch (e) {
        status = e.status === 403 ? 403 : 503;
      }
      child.send({ protocol: message.protocol, id: message.id, status, value });
    },
    async verify(bytes) {
      const independent = join(dir, 'independent');
      exec(dir, ['clone', '-q', '--no-local', bare, independent]);

      const oid = exec(work, ['rev-parse', 'HEAD']);
      assert.notEqual(oid, original);
      assert.equal(exec(independent, ['rev-parse', 'HEAD']), oid);
      assert.equal(exec(independent, ['rev-parse', 'HEAD^']), original);
      assert.equal(exec(independent, ['branch', '--show-current']), 'main');
      assert.equal(exec(bare, ['rev-parse', 'refs/heads/main']), oid);
      assert.deepEqual(await readFile(join(independent, 'proof.txt')), bytes);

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
