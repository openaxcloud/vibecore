import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import { LocalProjectStorage } from './project-storage.js';
import { TestApiStore } from './tests/test-api-store.js';

it('persists the server scaffold and pending idea before a workspace or generated files exist', async () => {
  const root = await mkdtemp(join(tmpdir(), 'new-agent-project-'));
  vi.stubEnv('PROJECT_STORAGE_DIR', root);

  const storage = new LocalProjectStorage();
  const store = new TestApiStore();

  try {
    const app = await buildApiApp({ store, projectStorage: storage });

    try {
      const user = await store.createUser({
        email: 'new-project@example.invalid',
        name: 'Fixture',
        passwordHash: 'unused',
      });

      const org = await store.createOrganization({ name: 'Fixture', slug: 'fixture', ownerUserId: user.id });
      await store.createSession({ userId: user.id, token: 'fixture-local', expiresAt: new Date(Date.now() + 60_000) });

      const prompt = 'Draw a blue square.';

      const response = await app.inject({
        method: 'POST',
        url: '/orgs/' + org.id + '/projects/from-ai',
        headers: { authorization: 'Bearer fixture-local' },
        payload: { name: 'Synthetic project', prompt },
      });
      expect(response.statusCode).toBe(201);

      const { project } = response.json();
      const files = await storage.listFiles(project.id);
      expect(files.map((f) => f.path)).toEqual(['README.md']);
      expect(files[0].content).not.toContain(prompt);
      expect((await store.getProjectIdeState(project.id))?.state).toMatchObject({
        files: { entries: [{ path: 'README.md', content: files[0].content }] },
        chat: { pendingPrompt: { prompt } },
      });
      expect(await store.listWorkspaces(project.id)).toEqual([]);
      expect(store.projectStorageObjects.size).toBe(0);
      expect(response.json()).not.toHaveProperty('generation');
    } finally {
      await app.close();
    }
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
