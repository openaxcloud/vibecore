import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import { GitCliProvider, LocalProjectStorage } from './project-storage.js';
import { TestApiStore } from './tests/test-api-store.js';

it('imports the commit bytes into the project before any workspace generation exists', async () => {
  const root = await mkdtemp(join(tmpdir(), 'git-route-generation-'));
  vi.stubEnv('PROJECT_STORAGE_DIR', join(root, 'storage'));

  const store = new TestApiStore();
  const storage = new LocalProjectStorage();
  const provider = new GitCliProvider();

  try {
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, env: { PATH: '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1' } });
    git('init', '-q', '--template=');
    await writeFile(join(root, 'tool'), 'B\n');
    git('add', 'tool');
    git('update-index', '--chmod=+x', 'tool');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@invalid', 'commit', '-qm', 'B');

    const head = git('rev-parse', 'HEAD').toString().trim();
    expect(git('ls-tree', head, 'tool').toString()).toMatch(/^100755 blob /);
    await writeFile(join(root, 'tool'), 'C\n');

    // Replace only the outbound clone boundary. Its actual return shape has no checkout or commit.
    const clone = vi.spyOn(provider, 'importRepository').mockImplementation(async ({ repositoryUrl }) => {
      const content = git('show', head + ':tool').toString();
      return {
        files: [{ path: 'tool', content, updatedAt: new Date(0).toISOString() }],
        defaultBranch: 'main',
        remoteUrl: repositoryUrl,
      };
    });

    const app = await buildApiApp({ store, projectStorage: storage, gitProvider: provider });

    try {
      const user = await store.createUser({
        email: 'git-route@example.invalid',
        name: 'Fixture',
        passwordHash: 'unused',
      });

      const org = await store.createOrganization({ name: 'Fixture', slug: 'fixture', ownerUserId: user.id });
      await store.createSession({ userId: user.id, token: 'fixture-local', expiresAt: new Date(Date.now() + 60000) });

      const url = '/orgs/' + org.id + '/projects/import/github';
      const payload = { repositoryUrl: 'https://github.com/fixture/sample', branch: 'main' };
      expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(401);
      expect(clone).not.toHaveBeenCalled();

      const result = await app.inject({
        method: 'POST',
        url,
        payload,
        headers: { authorization: 'Bearer fixture-local' },
      });
      expect(result.statusCode).toBe(201);

      const { project } = result.json();
      expect(clone).toHaveBeenCalledExactlyOnceWith({ ...payload, projectId: project.id });
      expect(await storage.listFiles(project.id)).toEqual([expect.objectContaining({ path: 'tool', content: 'B\n' })]);
      expect((await store.getProjectIdeState(project.id))?.state).toMatchObject({
        files: { entries: [expect.objectContaining({ path: 'tool', content: 'B\n' })] },
      });
      expect(await store.listWorkspaces(project.id)).toEqual([]);
      expect(store.workspaceIdeStates.size).toBe(0);
      expect(store.projectStorageObjects.size).toBe(0);
      expect(result.json()).not.toHaveProperty('generation');
    } finally {
      await app.close();
    }
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
