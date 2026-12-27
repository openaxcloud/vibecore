import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { reserveZipDirectory } from './project-storage.js';

it('never claims an existing directory or deletes unrelated files during ZIP staging', async () => {
  const root = await mkdtemp(join(tmpdir(), 'zip-reservation-'));

  vi.stubEnv('PROJECT_STORAGE_DIR', root);

  try {
    const marker = join(root, 'existing', 'notes.txt');
    await mkdir(join(root, 'existing'));
    await writeFile(marker, 'original');
    await expect(reserveZipDirectory('existing')).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(reserveZipDirectory('../existing')).rejects.toThrow();

    const discard = await reserveZipDirectory('staged');
    await writeFile(join(root, 'staged', 'partial'), 'incomplete');
    await discard();
    await expect(stat(join(root, 'staged'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(marker, 'utf8')).toBe('original');
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
