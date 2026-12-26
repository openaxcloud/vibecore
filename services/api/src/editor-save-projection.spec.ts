import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { LocalProjectStorage } from './project-storage.js';
import { withCheckpointBarrier } from './checkpoint-barrier-storage.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

it('preserves a changed checkout, refuses links, and honours the checkpoint barrier', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vc-projection-'));
  vi.stubEnv('PROJECT_STORAGE_DIR', root);
  const storage = new LocalProjectStorage();

  try {
    await storage.writeFiles('project', [{ path: 'file.txt', content: 'one' }]);
    const path = join(root, 'project', 'file.txt');
    const yes = async () => true;
    const guarded = withCheckpointBarrier(storage, async () => ({ barrierId: 'freeze' }));
    await expect(guarded.materializeEditorSave!('project', 'file.txt', 'one', 'two', yes)).rejects.toMatchObject({
      statusCode: 423,
    });
    expect(await storage.materializeEditorSave('project', 'file.txt', 'old', 'two', yes)).toBe('conflict');
    await symlink(path, join(root, 'project', 'link.txt'));
    await expect(storage.materializeEditorSave('project', 'link.txt', 'one', 'two', yes)).rejects.toMatchObject({
      code: 'INVALID_PROJECT_PATH',
    });
    expect(await storage.materializeEditorSave('project', 'missing.txt', 'one', 'two', yes)).toBe('conflict');
    expect(await readFile(path, 'utf8')).toBe('one');

    let reads = 0;
    expect(await storage.materializeEditorSave('project', 'file.txt', 'one', 'two', async () => ++reads === 1)).toBe(
      'superseded',
    );
    expect(await readFile(path, 'utf8')).toBe('one');
    reads = 0;
    expect(
      await storage.materializeEditorSave('project', 'file.txt', 'one', 'two', async () => {
        if (++reads === 2) {
          expect((await readdir(join(root, 'project'))).sort()).toEqual(['file.txt', 'link.txt']);
          await writeFile(path, 'concurrent');
        }
        return true;
      }),
    ).toBe('conflict');
    expect(await readFile(path, 'utf8')).toBe('concurrent');
    expect(await readdir(join(root, '_locks'))).toEqual([]);
    expect((await readdir(join(root, 'project'))).sort()).toEqual(['file.txt', 'link.txt']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
