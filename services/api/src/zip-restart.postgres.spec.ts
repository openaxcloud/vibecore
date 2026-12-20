import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseClient } from '@vibecore/database';
import { describe, expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import { PrismaApiStore } from './prisma-store.js';
import { archiveFiles, LocalProjectStorage } from './project-storage.js';

function fixture(version: string) {
  return [
    { path: 'notes.txt', content: version + ' été\r\n' },
    {
      path: 'image.bin',
      encoding: 'base64' as const,
      content: Buffer.from([0, 255, version.charCodeAt(0)]).toString('base64'),
    },
  ];
}

async function inventory(dir: string) {
  return Promise.all(
    (await readdir(dir)).sort().map(async (path) => ({ path, bytes: await readFile(join(dir, path)) })),
  );
}

describe.skipIf(!process.env.RESTORE_TEST_DATABASE_URL)('ZIP restart on disposable PostgreSQL', () => {
  it.each(['A', 'B'])('recovers the bytes confirmed by manifest %s', async (version) => {
    const url = process.env.DATABASE_URL ?? '';

    const match = /^postgres(?:ql)?:\/\/vibecore:vibecore@127\.0\.0\.1:55432\/vibecore_restore_ci_([a-f0-9]{32})$/.exec(
      url,
    );

    if (
      !match ||
      process.env.RESTORE_TEST_DATABASE_URL !== url ||
      process.env.CI !== 'true' ||
      process.env.NODE_ENV !== 'test'
    ) {
      throw new Error('Disposable PostgreSQL restore fixture required');
    }

    const root = await mkdtemp(join(tmpdir(), 'zip-restart-'));
    vi.stubEnv('PROJECT_STORAGE_DIR', root);

    const writer = new PrismaApiStore(createDatabaseClient({ poolMax: 1 }));
    const reader = new PrismaApiStore(createDatabaseClient({ poolMax: 1 }));

    const identity = (store: PrismaApiStore) => store.prisma.$queryRaw<
      Array<{ db: string; marker: string; pid: number }>
    >`
      SELECT datname::text AS db, shobj_description(oid, 'pg_database') AS marker, pg_backend_pid() AS pid
      FROM pg_database WHERE datname = current_database()`;

    let app: Awaited<ReturnType<typeof buildApiApp>> | undefined;

    try {
      const [first] = await identity(writer);
      expect(first).toMatchObject({ db: 'vibecore_restore_ci_' + match[1], marker: 'restore-ci-' + match[1] });
      app = await buildApiApp({ store: writer, projectStorage: new LocalProjectStorage() });

      const id = randomUUID();

      const registered = await app.inject({
        method: 'POST',
        url: '/auth/register',
        payload: {
          email: id + '@example.com',
          password: 'password123',
          name: 'ZIP fixture',
          organizationName: id,
        },
      });
      expect(registered.statusCode).toBe(201);

      const headers = { authorization: 'Bearer ' + registered.json().token };
      await writer.createProject({ id, slug: id, name: id, organizationId: registered.json().organization.id });

      const importUrl = '/projects/' + id + '/files/import/zip';

      const send = async (v: string) =>
        app!.inject({
          method: 'POST',
          url: importUrl,
          headers,
          payload: {
            replaceExisting: true,
            zipBase64: (await archiveFiles(fixture(v))).toString('base64'),
          },
        });
      expect((await send('A')).statusCode).toBe(200);

      const active = join(root, id);
      const before = await inventory(active);

      if (version === 'B') {
        expect((await send('B')).statusCode).toBe(200);
      }

      await app.close();
      app = undefined;
      await writer.prisma.$disconnect();

      const transaction = join(root, '_objects', 'zip-replacements', id);
      const backup = join(transaction, 'old');
      const staged = join(transaction, 'new');

      for (const dir of [backup, staged, join(transaction, 'publishing')]) {
        await mkdir(dir, { recursive: true });
      }

      for (const { path, bytes } of before) {
        await writeFile(join(backup, path), bytes);
      }

      if (version === 'A') {
        // One incoming file is visible, the other still staged.
        await rm(join(active, 'image.bin'));
        await writeFile(join(active, 'notes.txt'), fixture('B')[0].content);
        await writeFile(join(staged, 'image.bin'), Buffer.from(fixture('B')[1].content, 'base64'));
      }

      const dirs = [active, backup, staged];
      const original = await Promise.all(dirs.map(inventory));
      const lock = join(root, '_locks', id + '.lock');
      await mkdir(join(root, '_locks'), { recursive: true });
      await writeFile(lock, 'expired fixture', { flag: 'wx' });
      await utimes(lock, new Date(0), new Date(0));

      const [second] = await identity(reader);
      expect(second).toMatchObject({ db: first.db, marker: first.marker });
      expect(second.pid).not.toBe(first.pid);
      app = await buildApiApp({ store: reader, projectStorage: new LocalProjectStorage() });
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('VIBECORE_PROJECT_LOCK', 'enabled');

      const get = await app.inject({ method: 'GET', url: '/projects/' + id + '/files', headers });

      for (const response of [get, await send('C')]) {
        expect(response.statusCode).toBe(409);
        expect(response.json().code).toBe('ZIP_REPLACEMENT_PENDING');
      }
      await expect(readFile(lock)).rejects.toMatchObject({ code: 'ENOENT' });

      const confirmed = await reader.getProjectIdeState(id);
      expect(confirmed?.version).toBe(version === 'A' ? 1 : 2);

      const entries = (confirmed?.state as { files: { entries: ReturnType<typeof fixture> } }).files.entries;

      const expected = entries
        .map((e) => ({ path: e.path, bytes: Buffer.from(e.content, e.encoding ?? 'utf8') }))
        .sort((a, b) => a.path.localeCompare(b.path));
      expect(expected).toEqual(
        fixture(version)
          .map((e) => ({ path: e.path, bytes: Buffer.from(e.content, e.encoding ?? 'utf8') }))
          .sort((a, b) => a.path.localeCompare(b.path)),
      );

      const matching = dirs.filter(
        (_, i) =>
          original[i].length === expected.length &&
          expected.every((e, j) => original[i][j].path === e.path && original[i][j].bytes.equals(e.bytes)),
      );
      expect(matching).toEqual([version === 'A' ? backup : active]);

      const extracted = join(root, 'extracted');
      await mkdir(extracted);

      for (const { path } of expected) {
        await copyFile(join(matching[0], path), join(extracted, path), constants.COPYFILE_EXCL);
      }
      expect(await inventory(extracted)).toEqual(expected);
      expect(await Promise.all(dirs.map(inventory))).toEqual(original);
      expect(await readdir(join(transaction, 'publishing'))).toEqual([]);
    } finally {
      try {
        await app?.close();
      } finally {
        vi.unstubAllEnvs();
        await Promise.all([
          writer.prisma.$disconnect(),
          reader.prisma.$disconnect(),
          rm(root, { recursive: true, force: true }),
        ]);
      }
    }
  });
});
