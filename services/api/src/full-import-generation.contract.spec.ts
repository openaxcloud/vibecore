import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseClient } from '@vibecore/database';
import { expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import { archiveFiles, filesFromZipBase64, GitCliProvider, LocalProjectStorage } from './project-storage.js';
import type { ProjectStorageObjectRecord, WorkspaceIdeStateRecord } from './store.js';
import { TestApiStore } from './tests/test-api-store.js';

/*
 * A transaction double over the SAME store used by Fastify. The archive and CAS implementation are real;
 * the row and object are staged and committed together in memory, without contacting PostgreSQL.
 */
function generationDb(store: TestApiStore) {
  return {
    async $transaction(run: (tx: unknown) => Promise<unknown>) {
      let next: WorkspaceIdeStateRecord | undefined;

      const blobs = new Map<string, ProjectStorageObjectRecord>();

      const receipt = await run({
        workspaceIdeState: {
          updateMany: async ({
            where,
            data,
          }: {
            where: { workspaceId: string; workspace: { projectId: string }; version: number };
            data: { state: unknown; version: { increment: number } };
          }) => {
            const head = store.workspaceIdeStates.get(where.workspaceId);

            if (
              !head ||
              head.version !== where.version ||
              store.workspaces.get(where.workspaceId)?.projectId !== where.workspace.projectId
            ) {
              return { count: 0 };
            }

            next = { ...head, state: data.state, version: head.version + data.version.increment };

            return { count: 1 };
          },
        },
        projectStorageObject: {
          create: async ({ data }: { data: Omit<ProjectStorageObjectRecord, 'id' | 'createdAt'> }) => {
            if (store.projectStorageObjects.has(data.key) || blobs.has(data.key)) {
              throw new Error('duplicate fixture key');
            }

            blobs.set(data.key, { ...data, id: 'fixture-object', createdAt: new Date().toISOString() });
          },
        },
      });

      if (
        !blobs.size ||
        (next && store.workspaceIdeStates.get(next.workspaceId)?.version !== next.version - 1) ||
        [...blobs.keys()].some((key) => store.projectStorageObjects.has(key))
      ) {
        throw new Error('fixture transaction conflict');
      }

      if (next) {
        store.workspaceIdeStates.set(next.workspaceId, next);
      }

      for (const [key, blob] of blobs) {
        store.projectStorageObjects.set(key, blob);
      }

      return receipt;
    },
  } as unknown as Pick<DatabaseClient, '$transaction'>;
}

async function scenario(check: (ctx: Awaited<ReturnType<typeof setup>>) => Promise<void>, enabled = true) {
  const root = await mkdtemp(join(tmpdir(), 'import-route-contract-'));
  vi.stubEnv('PROJECT_STORAGE_DIR', root);

  try {
    const ctx = await setup(enabled);

    try {
      await check(ctx);
    } finally {
      await ctx.app.close();
    }
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
}

async function setup(enabled: boolean) {
  const store = new TestApiStore();
  const storage = new LocalProjectStorage();

  const app = await buildApiApp({
    store,
    projectStorage: storage,
    ...(enabled ? { importGenerationDb: generationDb(store) } : {}),
  });

  const user = await store.createUser({ email: 'importer@example.invalid', name: 'Fixture', passwordHash: 'unused' });
  const org = await store.createOrganization({ name: 'Import', slug: 'import', ownerUserId: user.id });
  const project = await store.createProject({ organizationId: org.id, name: 'Fixture', slug: 'fixture' });
  await store.createSession({ userId: user.id, token: 'fixture-local', expiresAt: new Date(Date.now() + 60_000) });

  const workspace = await store.createWorkspace({ projectId: project.id, name: 'Primary', runtimeMode: 'local' });
  const secondary = await store.createWorkspace({ projectId: project.id, name: 'Secondary', runtimeMode: 'local' });
  await storage.writeFiles(project.id, [{ path: 'keep.txt', content: 'secondary' }], secondary.id);

  const head = await store.upsertWorkspaceIdeState({ workspaceId: workspace.id, state: { files: { entries: [] } } });

  const entries = [
    { path: 'app.txt', content: 'B\n' },
    { path: 'media.bin', content: 'AP8=', encoding: 'base64' as const },
  ];

  const zipBase64 = (await archiveFiles(entries)).toString('base64');

  const post = (expectedVersion: number, workspaceId = workspace.id) =>
    app.inject({
      method: 'POST',
      url: `/projects/${project.id}/files/import/zip`,
      headers: { authorization: 'Bearer fixture-local' },
      payload: { zipBase64, replaceExisting: true, workspaceId, expectedVersion },
    });

  return { app, store, storage, project, workspace, secondary, head, entries, post };
}

it('returns a generation only for the applied primary workspace and committed archive', async () => {
  await scenario(async ({ store, storage, project, workspace, secondary, head, entries, post }) => {
    const response = await post(head.version);
    expect(response.statusCode).toBe(200);
    expect((await storage.listFiles(project.id)).map((f) => f.path).sort()).toEqual(['app.txt', 'media.bin']);
    expect((await storage.listFiles(project.id, secondary.id)).map((f) => f.path)).toEqual(['keep.txt']);

    const ref = response.json().generation;
    expect(ref).toMatchObject({ projectId: project.id, workspaceId: workspace.id, version: head.version + 1 });
    expect(ref.key).toBe(['saved-workspace-generation', project.id, workspace.id, head.version + 1].join('/'));
    expect((await store.getWorkspaceIdeState(workspace.id))?.version).toBe(ref.version);

    const object = await store.getProjectStorageObject(ref.key);
    expect(object?.projectId).toBe(project.id);

    const bytes = Buffer.from(object!.contentBase64, 'base64');
    expect(bytes.length).toBe(ref.byteLength);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(ref.contentHash);

    const files = await filesFromZipBase64(object!.contentBase64);

    for (const entry of entries) {
      expect(files).toContainEqual({ ...entry, encoding: entry.encoding ?? 'utf8' });
    }
    expect(files).toHaveLength(entries.length);
  });
});

it('does not emit a generation when import fails', async () => {
  await scenario(async ({ storage, store, workspace, head, post }) => {
    vi.spyOn(storage, 'importZip').mockRejectedValueOnce(new Error('synthetic storage failure'));

    const response = await post(head.version);
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(response.json()).not.toHaveProperty('generation');
    expect((await store.getWorkspaceIdeState(workspace.id))?.version).toBe(head.version);
  });
});

it('refuses a stale expected workspace version before replacing the primary tree', async () => {
  await scenario(async ({ store, storage, project, workspace, head, post }) => {
    await store.upsertWorkspaceIdeState({ workspaceId: workspace.id, state: { files: { entries: [] } } });

    const response = await post(head.version);
    expect(response.statusCode).toBe(412);
    expect(response.json()).not.toHaveProperty('generation');
    expect(await storage.listFiles(project.id)).toEqual([]);
  });
});

it('refuses to label a primary-tree replacement with a secondary workspace', async () => {
  await scenario(async ({ storage, project, secondary, post, head }) => {
    const response = await post(head.version, secondary.id);
    expect(response.json()).not.toHaveProperty('generation');
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(await storage.listFiles(project.id)).toEqual([]);
    expect((await storage.listFiles(project.id, secondary.id)).map((f) => f.path)).toEqual(['keep.txt']);
  });
});

it('reports an applied import without a receipt or replay if the workspace CAS loses', async () => {
  await scenario(async ({ storage, store, project, workspace, head, post }) => {
    const importZip = storage.importZip.bind(storage);

    const spy = vi.spyOn(storage, 'importZip').mockImplementationOnce(async (...args) => {
      const files = await importZip(...args);
      await store.upsertWorkspaceIdeState({ workspaceId: workspace.id, state: { view: 'concurrent' } });

      return files;
    });

    const response = await post(head.version);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      code: 'SAVED_GENERATION_IMPORT_UNCONFIRMED',
      importApplied: true,
      retryable: false,
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await storage.listFiles(project.id)).find((f) => f.path === 'app.txt')?.content).toBe('B\n');
    expect((await store.getWorkspaceIdeState(workspace.id))?.state).toEqual({ view: 'concurrent' });
    expect(store.projectStorageObjects.size).toBe(0);
  });
});
it('preserves the original response and workspace version when the option is absent', async () => {
  await scenario(async ({ store, workspace, head, post }) => {
    const response = await post(head.version);
    expect(response.statusCode).toBe(200);
    expect(Object.keys(response.json())).toEqual(['files']);
    expect((await store.getWorkspaceIdeState(workspace.id))?.version).toBe(head.version);
  }, false);
});

it('publishes the explicitly chosen B receipt to the recipe worker after importing C', async () => {
  await scenario(async ({ store, storage, project, workspace, head, post, app }) => {
    vi.stubEnv('WORKSPACE_MANAGER_URL', 'http://127.0.0.1:1');
    vi.stubEnv('WORKSPACE_MANAGER_SHARED_SECRET', 'recipe-local');
    vi.stubEnv('INTERNAL_API_SHARED_SECRET', 'recipe-local');

    const headers = { authorization: 'Bearer fixture-local' };
    const bResponse = await post(head.version);
    expect(bResponse.statusCode).toBe(200);

    const b = bResponse.json().generation;

    const cResponse = await app.inject({
      method: 'POST',
      url: `/projects/${project.id}/files/import/zip`,
      headers,
      payload: {
        zipBase64: (await archiveFiles([{ path: 'app.txt', content: 'C' }])).toString('base64'),
        replaceExisting: true,
        workspaceId: workspace.id,
        expectedVersion: b.version,
      },
    });
    expect(cResponse.statusCode).toBe(200);
    expect(cResponse.json().generation.version).toBe(b.version + 1);
    expect((await storage.listFiles(project.id))[0].content).toBe('C');

    // Prisma query double backed by the same rows as both Fastify applications.
    const db = {
      projectStorageObject: {
        findFirstOrThrow: async ({ where }: { where: { key: string; projectId: string; kind: string } }) => {
          const o = await store.getProjectStorageObject(where.key);

          if (!o || o.projectId !== where.projectId || o.kind !== where.kind) {
            throw Object.assign(new Error('missing fixture object'), { code: 'P2025' });
          }

          return o;
        },
      },
      deployment: {
        findFirstOrThrow: async ({
          where,
        }: {
          where: { id: string; projectId: string; workspaceId: string; provider: string };
        }) => {
          const d = store.deployments.get(where.id);

          if (
            !d ||
            d.projectId !== where.projectId ||
            d.workspaceId !== where.workspaceId ||
            d.provider !== where.provider
          ) {
            throw new Error('scope');
          }

          return structuredClone(d);
        },
        updateMany: async ({
          where,
          data,
        }: {
          where: {
            id: string;
            projectId: string;
            workspaceId: string;
            provider: string;
            status: string;
            metadata: { equals: unknown };
          };
          data: { metadata: Record<string, unknown> };
        }) => {
          const d = store.deployments.get(where.id);

          if (
            !d ||
            d.status !== where.status ||
            d.projectId !== where.projectId ||
            d.workspaceId !== where.workspaceId ||
            d.provider !== where.provider ||
            JSON.stringify(d.metadata) !== JSON.stringify(where.metadata.equals)
          ) {
            return { count: 0 };
          }

          d.metadata = structuredClone(data.metadata);

          return { count: 1 };
        },
      },
    } as unknown as DatabaseClient;

    const jobs: string[] = [];

    const inspectArchive = vi.fn(async (bytes: Buffer) => {
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(b.contentHash);

      const files = await filesFromZipBase64(bytes.toString('base64'));
      expect(files).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: 'app.txt', content: 'B\n' }),
          expect.objectContaining({ path: 'media.bin', content: 'AP8=' }),
        ]),
      );
    });
    const api = await buildApiApp({
      store,
      projectStorage: storage,
      savedGenerationRecipe: {
        db,
        enqueue: async (job) => {
          expect(store.deployments.get(job.deploymentId)?.metadata).toMatchObject({
            savedGeneration: b,
            queuedDispatch: 'dispatching',
          });
          jobs.push(JSON.stringify(job));
        },
        inspectArchive,
      },
    });

    try {
      const publish = (savedGeneration: unknown) =>
        api.inject({
          method: 'POST',
          url: `/projects/${project.id}/deployments`,
          headers,
          payload: { provider: 'server', workspaceId: workspace.id, savedGeneration },
        });

      for (const invalid of [
        { ...b, version: b.version + 100, key: b.key.slice(0, b.key.lastIndexOf('/') + 1) + (b.version + 100) },
        { ...b, version: b.version + 100 },
        { ...b, contentHash: '0'.repeat(64) },
        { ...b, workspaceId: 'other' },
      ]) {
        expect((await publish(invalid)).statusCode).toBe(409);
        expect(jobs).toHaveLength(0);
        expect(store.deployments.size).toBe(0);
      }

      const result = await publish(b);
      expect(result.statusCode, result.body).toBe(202);
      expect(jobs).toHaveLength(1);
      expect(JSON.parse(jobs[0])).toMatchObject({ deploymentId: result.json().deployment.id, savedGeneration: b });

      const send = (payload = jobs[0]) =>
        api.inject({
          method: 'POST',
          url: '/internal/deployments/build',
          headers: { authorization: 'Bearer recipe-local', 'content-type': 'application/json' },
          payload,
        });

      const substituted = JSON.stringify({ ...JSON.parse(jobs[0]), savedGeneration: cResponse.json().generation });
      expect((await send(substituted)).statusCode).toBe(409);
      expect(inspectArchive).not.toHaveBeenCalled();

      const built = await send();
      expect(built.json()).toEqual({ code: 'SOURCE_OBSERVATION_MISSING_TRUSTED_BYTE_OBSERVATION' });
      expect(built.statusCode).toBe(409);
      expect((await send()).statusCode).toBe(409);
      expect(inspectArchive).toHaveBeenCalledTimes(1);
    } finally {
      await api.close();
    }
  });
});

it('confirms only the first authorized primary workspace state matching the imported Git tree', async () => {
  const root = await mkdtemp(join(tmpdir(), 'git-bootstrap-'));
  const source = join(root, 'fixture');
  vi.stubEnv('PROJECT_STORAGE_DIR', join(root, 'storage'));

  try {
    await mkdir(source);

    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: source, env: { PATH: '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1' } })
        .toString()
        .trim();
    git('init', '-q', '--template=');
    await writeFile(join(source, 'tool'), 'B');
    await writeFile(join(source, 'plain'), 'text');
    git('add', 'tool', 'plain');
    git('update-index', '--chmod=+x', 'tool');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@invalid', 'commit', '-qm', 'B');

    const commit = git('rev-parse', 'HEAD');
    const store = new TestApiStore();
    const provider = new GitCliProvider();
    vi.spyOn(provider, 'importRepository').mockImplementation(async ({ projectId, repositoryUrl, captureCommit }) => {
      expect(captureCommit).toBe(true);

      const dest = join(root, 'storage', projectId!);
      await mkdir(dest, { recursive: true });
      await cp(join(source, '.git'), join(dest, '.git'), { recursive: true });

      return {
        files: ['plain', 'tool'].map((path) => ({
          path,
          content: git('show', commit + ':' + path),
          updatedAt: new Date(0).toISOString(),
        })),
        importedCommit: commit,
        defaultBranch: 'main',
        remoteUrl: repositoryUrl,
      };
    });

    const app = await buildApiApp({
      store,
      gitProvider: provider,
      projectStorage: new LocalProjectStorage(),
      gitImportGenerationDb: generationDb(store),
    });

    try {
      const user = await store.createUser({
        email: 'bootstrap@example.invalid',
        name: 'Fixture',
        passwordHash: 'unused',
      });

      const org = await store.createOrganization({ name: 'Fixture', slug: 'fixture', ownerUserId: user.id });
      await store.createSession({ userId: user.id, token: 'fixture-local', expiresAt: new Date(Date.now() + 60000) });

      const headers = { authorization: 'Bearer fixture-local' };

      const post = (url: string, payload: Record<string, unknown>) =>
        app.inject({ method: 'POST', url, headers, payload });
      const imported = await post('/orgs/' + org.id + '/projects/import/github', {
        repositoryUrl: 'https://github.com/fixture/sample',
      });
      expect(imported.statusCode).toBe(201);

      const projectId = imported.json().project.id;
      const key = 'git-import-commit/' + projectId;
      const evidence = store.projectStorageObjects.get(key)!;
      expect(Buffer.from(evidence.contentBase64, 'base64').toString()).toBe(commit);

      const createWorkspace = async (name: string) => {
        const r = await post('/projects/' + projectId + '/workspaces', { name, runtimeMode: 'webcontainer' });
        expect(r.statusCode).toBe(201);

        return r.json().workspace.id as string;
      };

      const ws = await createWorkspace('Primary');
      const confirm = (id: string) => post('/workspaces/' + id + '/git-import-generation', { expectedVersion: 1 });
      expect((await confirm(ws)).statusCode).toBe(412);

      const state = (await store.getProjectIdeState(projectId))!.state as Record<string, unknown>;

      const initialized = await app.inject({
        method: 'PUT',
        url: '/workspaces/' + ws + '/ide-state',
        headers,
        payload: { state },
      });
      expect(initialized.statusCode).toBe(200);
      expect(initialized.json().ideState.version).toBe(1);
      store.projectStorageObjects.delete(key);
      expect((await confirm(ws)).statusCode).toBe(409);
      store.projectStorageObjects.set(key, evidence);

      const checkout = join(root, 'storage', projectId);
      await writeFile(join(checkout, 'tool'), 'C');

      const confirmed = await confirm(ws);
      expect(confirmed.statusCode).toBe(201);

      const ref = confirmed.json().generation;
      expect(ref).toMatchObject({ projectId, workspaceId: ws, version: 2 });

      const zip = store.projectStorageObjects.get(ref.key)!;
      expect((await filesFromZipBase64(zip.contentBase64)).find((f) => f.path === 'tool')?.content).toBe('B');

      const table = JSON.parse(
        Buffer.from(store.projectStorageObjects.get(ref.key + '/modes')!.contentBase64, 'base64').toString(),
      );
      expect(table).toEqual({
        key: ref.key,
        contentHash: ref.contentHash,
        entries: [
          ['plain', '100644'],
          ['tool', '100755'],
        ],
      });
      expect((await confirm(ws)).statusCode).toBe(412);
    } finally {
      await app.close();
    }
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
