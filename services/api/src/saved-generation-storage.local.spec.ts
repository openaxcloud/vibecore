import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { LocalProjectStorage, decodeFileContent } from './project-storage.js';

it('recovers the exact saved fixture bytes after replacement only when the B snapshot key was retained', async () => {
  const root = await mkdtemp(join(tmpdir(), 'saved-generation-'));
  vi.stubEnv('PROJECT_STORAGE_DIR', root);

  try {
    const projectId = 'test-project';
    const workspaceId = 'test-workspace';
    const storage = new LocalProjectStorage();

    const files = (label: string, binary: Buffer) => [
      { path: 'app.txt', content: label },
      { path: 'assets/data.bin', content: binary.toString('base64'), encoding: 'base64' as const },
    ];

    const binaryB = Buffer.from([0, 255, 128, 10]);
    await storage.writeFiles(projectId, files('other workspace', Buffer.from([1])), 'other-workspace');

    const b = await storage.writeFiles(projectId, files('B\n', binaryB), workspaceId);

    // Explicit snapshot in a single-writer fixture. Ordinary saves do not supply this association.
    const archiveB = await storage.createSnapshot({ projectId, files: b });
    const c = await storage.writeFiles(projectId, files('C\n', Buffer.from([0, 254])), workspaceId);
    const archiveC = await storage.createSnapshot({ projectId, files: c });
    expect(archiveB.storageKey).not.toEqual(archiveC.storageKey);

    const bytesByPath = async (key: string) =>
      Object.fromEntries(
        (await storage.getSnapshotFiles(key)).map((f) => [f.path, decodeFileContent(f.content, f.encoding)]),
      );
    expect(await bytesByPath(archiveB.storageKey)).toEqual({
      'app.txt': Buffer.from('B\n'),
      'assets/data.bin': binaryB,
    });
    expect(await bytesByPath(archiveC.storageKey)).toEqual({
      'app.txt': Buffer.from('C\n'),
      'assets/data.bin': Buffer.from([0, 254]),
    });
    await expect(bytesByPath(archiveB.storageKey + '-missing')).rejects.toThrow();
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
