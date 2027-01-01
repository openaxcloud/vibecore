import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashPassword } from '@vibecore/auth';
import { expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import { LocalProjectStorage } from './project-storage.js';
import { TestApiStore } from './tests/test-api-store.js';

it('lists one automatic turn and restores disk bytes while keeping a safety archive', async () => {
  const root = await mkdtemp(join(tmpdir(), 'turn-history-'));
  vi.stubEnv('PROJECT_STORAGE_DIR', root);

  try {
    const store = new TestApiStore();
    const projectStorage = new LocalProjectStorage();
    const app = await buildApiApp({ store, projectStorage, emailProvider: { send: vi.fn(async () => undefined) } });

    try {
      const user = await store.createUser({
        email: 'fixture@example.invalid',
        name: 'Fixture',
        passwordHash: hashPassword('test-password'),
      });

      const org = await store.createOrganization({ name: 'Fixture', slug: 'fixture', ownerUserId: user.id });
      await store.createSession({
        userId: user.id,
        token: 'fixture-session',
        expiresAt: new Date(Date.now() + 3600000),
      });

      const { id } = await store.createProject({ organizationId: org.id, name: 'Example', slug: 'example' });
      const headers = { authorization: 'Bearer fixture-session' };
      const url = '/projects/' + id + '/snapshots';
      const first = { path: 'src/file.txt', content: 'état A\n' };
      const second = { path: first.path, content: 'état B\n' };
      const extra = { path: 'added.txt', content: 'later' };
      await projectStorage.writeFiles(id, [first]);

      const checkpoint = { messageId: 'message-1', conversationId: 'thread-1', turnIndex: 1 };

      const created = await app.inject({
        method: 'POST',
        url,
        headers,
        payload: { kind: 'automatic', label: 'Tour 1', manifest: { checkpoint } },
      });
      expect(created.statusCode).toBe(201);

      const target = created.json().snapshot.id;

      const history = async () => {
        const result = await app.inject({ method: 'GET', url, headers });
        expect(result.statusCode).toBe(200);

        return result.json().snapshots;
      };
      expect(await history()).toMatchObject([{ id: target, kind: 'automatic', manifest: { checkpoint } }]);

      const diskArchive = async (snapshotId: string) => {
        const row = await store.getSnapshot(snapshotId);

        if (!row?.storageKey) {
          throw new Error('Missing storage key');
        }

        return new LocalProjectStorage().getSnapshotFiles(row.storageKey);
      };
      await projectStorage.writeFiles(id, [second, extra]);
      expect(await readFile(join(root, id, first.path), 'utf8')).toBe(second.content);
      expect(await diskArchive(target)).toMatchObject([first]);

      const restored = await app.inject({ method: 'POST', headers, url: url + '/' + target + '/restore' });
      expect(restored.statusCode).toBe(200);
      expect(await readFile(join(root, id, first.path), 'utf8')).toBe(first.content);
      await expect(readFile(join(root, id, extra.path))).rejects.toMatchObject({ code: 'ENOENT' });

      const safety = restored.json().safetySnapshot.id;
      expect(await history()).toHaveLength(2);
      expect(await diskArchive(safety)).toEqual(
        expect.arrayContaining([expect.objectContaining(second), expect.objectContaining(extra)]),
      );
    } finally {
      await app.close();
    }
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
