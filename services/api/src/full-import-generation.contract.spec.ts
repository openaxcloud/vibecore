import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseClient } from '@vibecore/database';
import { expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import { archiveFiles, filesFromZipBase64, LocalProjectStorage } from './project-storage.js';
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
      let blob: ProjectStorageObjectRecord | undefined;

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
            if (store.projectStorageObjects.has(data.key)) {
              throw new Error('duplicate fixture key');
            }

            blob = { ...data, id: 'fixture-object', createdAt: new Date().toISOString() };
          },
        },
      });

      if (
        !next ||
        !blob ||
        store.workspaceIdeStates.get(next.workspaceId)?.version !== next.version - 1 ||
        store.projectStorageObjects.has(blob.key)
      ) {
        throw new Error('fixture transaction conflict');
      }

      store.workspaceIdeStates.set(next.workspaceId, next);
      store.projectStorageObjects.set(blob.key, blob);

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
