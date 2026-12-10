import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { archiveFiles, LocalProjectStorage } from '../project-storage.js';

vi.mock('node:fs/promises', async (load) => {
  const actual = await load<typeof fs>();

  return { ...actual, writeFile: vi.fn(actual.writeFile), rename: vi.fn(actual.rename) };
});

let root: string;
let project: string;
let archive: string;
const primary = ['a.txt', 'b.txt'];
const markers = ['.git/HEAD', '.vibecore-workspaces/second/file'];
const storage = new LocalProjectStorage();

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'zip-replacement-'));
  project = join(root, 'project');
  vi.stubEnv('PROJECT_STORAGE_DIR', root);
  await fs.mkdir(join(project, '.git'), { recursive: true });
  await fs.mkdir(join(project, '.vibecore-workspaces/second'), { recursive: true });

  for (const path of [...primary, ...markers]) {
    await fs.writeFile(join(project, path), path);
  }

  archive = (await archiveFiles([
    { path: 'a.txt', content: 'été\r\n' },
    { path: 'bin/image', content: 'AP8=', encoding: 'base64' },
    { path: 'empty', content: '' },
  ])).toString('base64');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

function replace() {
  return storage.importZip('project', archive, { replaceExisting: true });
}

async function checkPreserved(paths: string[]) {
  for (const path of paths) {
    expect(await fs.readFile(join(project, path), 'utf8')).toBe(path);
  }

  expect(await fs.readdir(join(root, '_objects/zip-replacements'))).toEqual([]);
}

it('publishes every staged file and removes obsolete primary files', async () => {
  await replace();
  expect(await fs.readFile(join(project, 'a.txt'))).toEqual(Buffer.from('été\r\n'));
  expect(await fs.readFile(join(project, 'bin/image'))).toEqual(Buffer.from([0, 255]));
  expect(await fs.readFile(join(project, 'empty'))).toHaveLength(0);
  await expect(fs.stat(join(project, 'b.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  await checkPreserved(markers);
});

it.each([1, 3])('preserves the active tree when staged write %i fails', async (failAt) => {
  const write = (await vi.importActual<typeof fs>('node:fs/promises')).writeFile;
  let count = 0;
  await vi.mocked(fs.writeFile).withImplementation(async (...args) => {
    if (++count === failAt) {
      throw Object.assign(new Error('synthetic write failure'), { code: 'EIO' });
    }

    return write(...args);
  }, async () => {
    await expect(replace()).rejects.toMatchObject({ code: 'EIO' });
  });

  await checkPreserved([...primary, ...markers]);
  expect((await fs.readdir(project)).sort()).toEqual(['.git', '.vibecore-workspaces', ...primary]);
});

it('reverses prior moves if publication of a staged file fails', async () => {
  const move = (await vi.importActual<typeof fs>('node:fs/promises')).rename;
  await vi.mocked(fs.rename).withImplementation(async (from, to) => {
    if (String(from).endsWith('/new/empty')) {
      throw Object.assign(new Error('synthetic rename failure'), { code: 'EIO' });
    }

    return move(from, to);
  }, async () => {
    await expect(replace()).rejects.toMatchObject({ code: 'EIO' });
  });

  await checkPreserved([...primary, ...markers]);
  expect((await fs.readdir(project)).sort()).toEqual(['.git', '.vibecore-workspaces', ...primary]);
});

it('retains the backup when storage also refuses rollback', async () => {
  const move = (await vi.importActual<typeof fs>('node:fs/promises')).rename;
  await vi.mocked(fs.rename).withImplementation(async (from, to) => {
    if (String(from).endsWith('/new/empty') || String(to).endsWith('/new/bin')) {
      throw Object.assign(new Error('synthetic rename failure'), { code: 'EIO' });
    }

    return move(from, to);
  }, async () => {
    await expect(replace()).rejects.toThrow('rollback incomplete');
  });

  const transactions = join(root, '_objects/zip-replacements');
  const pending = await fs.readdir(transactions);
  expect(pending).toEqual(['project']);
  expect((await fs.stat(join(transactions, 'project/retain-backup'))).isDirectory()).toBe(true);
  await expect(new LocalProjectStorage().importZip('project', archive, { replaceExisting: true })).rejects.toMatchObject({
    code: 'ZIP_REPLACEMENT_PENDING',
  });

  for (const path of primary) {
    expect(await fs.readFile(join(transactions, pending[0], 'old', path), 'utf8')).toBe(path);
  }

  for (const path of markers) {
    expect(await fs.readFile(join(project, path), 'utf8')).toBe(path);
  }
});

it.each(['unmarked', 'preparing', 'publishing', 'retain-backup'])(
  'a fresh storage instance preserves a pending %s transaction',
  async (phase) => {
    const before = new LocalProjectStorage();
    expect((await before.listFiles('project')).map((file) => file.path).sort()).toEqual(primary);
    const transaction = join(root, '_objects/zip-replacements/project');
    await fs.mkdir(transaction, { recursive: true });
    if (phase !== 'unmarked') {
      await fs.mkdir(join(transaction, phase));
    }

    const hasBackup = phase === 'publishing' || phase === 'retain-backup';
    if (hasBackup) {
      await fs.mkdir(join(transaction, 'old'));
      await fs.rename(join(project, 'a.txt'), join(transaction, 'old/a.txt'));
    }

    const entries = await fs.readdir(transaction);
    const after = new LocalProjectStorage();
    await expect(after.importZip('project', archive, { replaceExisting: true })).rejects.toMatchObject({
      statusCode: 409,
      code: 'ZIP_REPLACEMENT_PENDING',
    });
    expect(await fs.readdir(transaction)).toEqual(entries);
    if (hasBackup) {
      expect(await fs.readFile(join(transaction, 'old/a.txt'), 'utf8')).toBe('a.txt');
      await expect(fs.stat(join(project, 'a.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    } else {
      expect(await fs.readFile(join(project, 'a.txt'), 'utf8')).toBe('a.txt');
    }

    for (const path of ['b.txt', ...markers]) {
      expect(await fs.readFile(join(project, path), 'utf8')).toBe(path);
    }
    await after.importZip('another-project', archive, { replaceExisting: true });
    expect(await fs.readdir(transaction)).toEqual(entries);
  },
);

it('returns the completed primary listing to a reader arriving between publication moves', async () => {
  const move = (await vi.importActual<typeof fs>('node:fs/promises')).rename;
  let listing: ReturnType<typeof storage.listFiles> | undefined;
  await vi.mocked(fs.rename).withImplementation(async (from, to) => {
    await move(from, to);
    if (String(to) === join(project, 'a.txt')) {
      expect(await fs.readdir(project)).not.toContain('bin');
      listing = storage.listFiles('project');
    }
  }, async () => {
    await replace();
  });

  expect((await listing)?.map((file) => file.path).sort()).toEqual(['a.txt', 'bin/image', 'empty']);
});
