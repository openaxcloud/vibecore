// Called in the API. Source identifiers come from authenticated routes and database enrollment.
import fs from 'node:fs';
import { mkdtemp, rm, realpath, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import git from 'isomorphic-git';
import { exportTip, receiveTip } from './private-git-checkout.mjs';
import { gitCommands } from './private-git-commands.mjs';
import { privateRepositoryRegistry } from './private-git-registry.mjs';

const deny = () => Object.assign(new Error(), { status: 403 });
const unavailable = () => Object.assign(new Error(), { status: 503 });

function one(rows) {
  if (rows.length !== 1) {
    throw deny();
  }

  return { ...rows[0], repositoryId: Number(rows[0].repositoryId), installationId: Number(rows[0].installationId) };
}

export async function apiCoordinator(prisma, wire, storage, encode, withLock) {
  if (!storage || !storage.startsWith('/') || resolve(storage) !== storage || (await realpath(storage)) !== storage) {
    throw unavailable();
  }

  await wire.ready();
  await prisma.$queryRawUnsafe(
    'SELECT g."expectedEntriesHash",e.permission,c.scope,n.fingerprint FROM "GitHubPrivateImport" g,"GitHubGitEnrollment" e,"GitHubGitCommand" c,"GitHubGitGrant" n LIMIT 0',
  );

  const db = { query: async (sql, params = []) => ({ rows: await prisma.$queryRawUnsafe(sql, ...params) }) };
  const registry = privateRepositoryRegistry(db);
  const commands = gitCommands(db);
  const remoteFor = (g) => 'https://github.com/' + g.fullName + '.git';

  function projectDir(id) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      throw deny();
    }

    return join(storage, id);
  }

  async function enrollment(i) {
    const { rows } = await db.query(
      `SELECT * FROM "GitHubGitEnrollment" WHERE "actorId"=$1 AND "organizationId"=$2 AND "connectionId"=$3 AND "revokedAt" IS NULL
       AND ($4::bigint IS NULL OR "repositoryId"=$4) AND ($5::text IS NULL OR "fullName"=$5) LIMIT 2`,
      [i.actorId, i.organizationId, i.connectionId, i.repositoryId ?? null, i.fullName ?? null],
    );

    const g = one(rows);
    await wire.confirmEnrollment(() => commands.admit({ ...g, purpose: 'confirmEnrollment' }));

    return g;
  }

  function http(g, workspaceId, op) {
    return wire.forOperation(remoteFor(g), op, (phase, digest) =>
      commands.admit({
        actorId: g.actorId,
        organizationId: g.organizationId,
        projectId: g.reservedProjectId,
        workspaceId,
        connectionId: g.connectionId,
        reservationId: g.reservationId,
        installationId: g.installationId,
        repositoryId: g.repositoryId,
        op,
        phase,
        digest,
      }),
    );
  }

  return {
    resolveRepositoryId: async (i) => (await enrollment(i)).repositoryId,
    async reserve(i) {
      const g = await registry.reserve(await enrollment(i));

      if (!g) {
        throw deny();
      }

      return { reservationId: g.reservationId };
    },
    authorizeRecovery: (s) => wire.confirmRecovery(() => commands.admit({ ...s, purpose: 'confirmRecovery' })),
    async activate() {
      throw unavailable();
    },
    async importReserved(i) {
      if (i.branch && !/^[\w-]+(?:\/[\w-]+)*$/.test(i.branch)) {
        throw deny();
      }

      const lookup = one(
        (
          await db.query(
            'SELECT * FROM "GitHubPrivateImport" WHERE "reservationId"=$1 AND "actorId"=$2 AND "organizationId"=$3 AND "revokedAt" IS NULL',
            [i.reservationId, i.actorId, i.organizationId],
          )
        ).rows,
      );

      const remoteUrl = remoteFor(lookup);

      if (i.repositoryUrl !== remoteUrl && i.repositoryUrl + '.git' !== remoteUrl) {
        throw deny();
      }

      await enrollment(lookup);

      const g = await registry.claim(i.reservationId, i.actorId, i.organizationId);

      if (!g) {
        throw deny();
      }

      const dir = await mkdtemp(join(tmpdir(), 'private-git-'));

      try {
        await git.clone({
          fs,
          dir,
          http: http(g, 'import:' + i.reservationId, 'clone'),
          url: remoteUrl,
          ref: i.branch,
          depth: 1,
          singleBranch: true,
          noCheckout: true,
        });

        const defaultBranch = i.branch ?? (await git.currentBranch({ fs, dir }));

        if (!defaultBranch) {
          throw deny();
        }

        const objects = await exportTip(dir, await git.resolveRef({ fs, dir, ref: 'HEAD' }));

        const files = await withLock(g.reservedProjectId, async () => {
          const target = projectDir(g.reservedProjectId);
          const list = await receiveTip(target, objects, defaultBranch, remoteUrl);

          const entries = list.map(({ path, bytes }) => {
            const f = encode(bytes);
            return { path, content: f.content, ...(f.encoding === 'base64' ? { encoding: 'base64' } : {}) };
          });

          if (!(await registry.expectEntries(i.reservationId, i.actorId, i.organizationId, entries))) {
            throw deny();
          }

          return entries.map((e) => ({ ...e, updatedAt: new Date().toISOString() }));
        });

        return { projectId: g.reservedProjectId, imported: { files, remoteUrl, defaultBranch } };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    async push(i) {
      const g = one(
        (
          await db.query(
            'SELECT * FROM "GitHubPrivateImport" WHERE "projectId"=$1 AND "workspaceId"=$2 AND "actorId"=$3 AND "organizationId"=$4 AND "revokedAt" IS NULL AND permission=\'write\' LIMIT 2',
            [i.projectId, i.workspaceId, i.actorId, i.organizationId],
          )
        ).rows,
      );

      if (!(await registry.wireBinding({ ...g, projectId: i.projectId, workspaceId: i.workspaceId, op: 'push' }))) {
        throw deny();
      }

      if (!/^[\w-]+(?:\/[\w-]+)*$/.test(i.branch)) {
        throw deny();
      }

      return withLock(i.projectId, async () => {
        const dir = projectDir(i.projectId),
          url = remoteFor(g);

        if (
          (await realpath(dir)) !== dir ||
          !(await lstat(join(dir, '.git'))).isDirectory() ||
          (await git.getConfig({ fs, dir, path: 'remote.origin.url' })) !== url
        ) {
          throw deny();
        }

        const pushUrl = await git.getConfig({ fs, dir, path: 'remote.origin.pushurl' });

        if (pushUrl && pushUrl !== url) {
          throw deny();
        }

        await git.push({
          fs,
          dir,
          http: http(g, i.workspaceId, 'push'),
          url,
          remote: 'origin',
          ref: 'refs/heads/' + i.branch,
          remoteRef: 'refs/heads/' + i.branch,
          force: false,
        });

        return { pushed: true, branch: i.branch };
      });
    },
  };
}
