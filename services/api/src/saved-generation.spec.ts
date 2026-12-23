import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseClient } from '@vibecore/database';
import { expect, it, vi } from 'vitest';
import { LocalProjectStorage, archiveFiles, filesFromZipBase64, decodeFileContent } from './project-storage.js';
import {
  advanceSavedGeneration,
  readWorkspaceGeneration,
  saveImportedGeneration,
  saveWorkspaceGeneration,
} from './saved-generation.js';

// Transaction double stages both writes. Prisma constraints and rollback need a separate PostgreSQL test.
function fixture() {
  const versions = new Map([
    ['one', 1],
    ['two', 1],
  ]);
  type Blob = {
    key: string;
    kind: string;
    projectId: string;
    contentHash: string;
    byteLength: number;
    contentBase64: string;
  };

  const objects = new Map<string, Blob>();
  const states = new Map<string, unknown>();

  const db = {
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const staged = new Map(versions);
      const rows = new Map(objects);
      const nextStates = new Map(states);

      const result = await run({
        workspaceIdeState: {
          updateMany: async ({
            where,
            data,
          }: {
            data: { state: unknown };
            where: { workspaceId: string; workspace: { projectId: string }; version: number };
          }) => {
            if (where.workspace.projectId !== 'p' || staged.get(where.workspaceId) !== where.version) {
              return { count: 0 };
            }

            staged.set(where.workspaceId, where.version + 1);
            nextStates.set(where.workspaceId, structuredClone(data.state));

            return { count: 1 };
          },
        },
        projectStorageObject: {
          create: async ({ data }: { data: Blob }) => {
            if (rows.has(data.key)) {
              throw new Error('duplicate generation');
            }

            rows.set(data.key, data);
          },
        },
      });

      for (const [k, v] of nextStates) {
        states.set(k, v);
      }

      for (const [k, v] of staged) {
        versions.set(k, v);
      }

      for (const [k, v] of rows) {
        objects.set(k, v);
      }

      return result;
    },
    workspaceIdeState: {
      findFirstOrThrow: async ({
        where,
      }: {
        where: { workspaceId: string; workspace: { projectId: string }; version: number };
      }) => {
        if (where.workspace.projectId !== 'p' || versions.get(where.workspaceId) !== where.version) {
          throw new Error('missing head');
        }

        return { state: structuredClone(states.get(where.workspaceId)) };
      },
    },
    projectStorageObject: {
      findFirstOrThrow: async ({ where }: { where: { key: string; projectId: string; kind: string } }) => {
        const obj = objects.get(where.key);

        if (!obj || obj.projectId !== where.projectId || obj.kind !== where.kind) {
          throw new Error('missing generation');
        }

        return obj;
      },
    },
  } as unknown as DatabaseClient;

  return { db, versions, objects, states };
}

it('retains B by workspace and generation after C; rejects absent, replaced or corrupted inputs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'generation-'));
  vi.stubEnv('PROJECT_STORAGE_DIR', root);

  try {
    const { db, versions, objects } = fixture();
    const storage = new LocalProjectStorage();
    const scope = { projectId: 'p', workspaceId: 'one' };
    const other = { ...scope, workspaceId: 'two' };

    const save = async (ws: typeof scope, version: number, label: string, binary: Buffer) => {
      const files = await storage.writeFiles(
        ws.projectId,
        [
          { path: 'app.txt', content: label },
          { path: 'media.bin', content: binary.toString('base64'), encoding: 'base64' },
        ],
        ws.workspaceId,
      );

      const entries = files.map(({ path, content, encoding }) => ({ path, content, encoding: encoding ?? 'utf8' }));

      return saveWorkspaceGeneration(db, ws, version, { files: { entries } });
    };

    const binaryB = Buffer.from([0, 255, 128]);
    const b = await save(scope, 1, 'B', binaryB);
    const otherB = await save(other, 1, 'other', Buffer.from([3]));
    const c = await save(scope, 2, 'C', Buffer.from([4]));
    expect(new Set([b.key, otherB.key, c.key]).size).toBe(3);

    const read = async (ref: typeof b) =>
      Object.fromEntries(
        (await filesFromZipBase64((await readWorkspaceGeneration(db, ref)).toString('base64'))).map((f) => [
          f.path,
          decodeFileContent(f.content, f.encoding),
        ]),
      );
    expect(await read(b)).toEqual({ 'app.txt': Buffer.from('B'), 'media.bin': binaryB });
    expect((await read(c))['app.txt']).toEqual(Buffer.from('C'));
    expect((await read(otherB))['app.txt']).toEqual(Buffer.from('other'));
    await expect(read({ ...b, workspaceId: 'two' })).rejects.toThrow('SAVED_GENERATION_GENERATION_KEY_MISMATCH');
    await expect(read({ ...b, version: 9 })).rejects.toThrow('SAVED_GENERATION_GENERATION_KEY_MISMATCH');
    await expect(read({ ...b, contentHash: 'f'.repeat(64) })).rejects.toThrow(
      'SAVED_GENERATION_GENERATION_BYTES_MISMATCH',
    );
    await expect(saveWorkspaceGeneration(db, scope, 3, {})).rejects.toThrow('SAVED_GENERATION_MISSING_FILE_MANIFEST');
    await expect(saveWorkspaceGeneration(db, scope, 1, { files: { entries: [] } })).rejects.toThrow(
      'SAVED_GENERATION_GENERATION_CONFLICT',
    );
    versions.set('one', 1); // exercise unique-key conflict even if the head had been rewound
    await expect(saveWorkspaceGeneration(db, scope, 1, { files: { entries: [] } })).rejects.toThrow(
      'duplicate generation',
    );
    expect(versions.get('one')).toBe(1);
    expect((await read(b))['media.bin']).toEqual(binaryB);
    objects.get(b.key)!.contentBase64 = objects.get(c.key)!.contentBase64;
    await expect(read(b)).rejects.toThrow('SAVED_GENERATION_GENERATION_BYTES_MISMATCH');
    objects.delete(b.key);
    await expect(read(b)).rejects.toThrow('missing generation');
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

it('accepts exactly the files of a scoped full replacement and retains B across a second replacement', async () => {
  const { db, versions } = fixture();
  const scope = { projectId: 'p', workspaceId: 'one' };
  const root = await mkdtemp(join(tmpdir(), 'saved-import-'));
  vi.stubEnv('PROJECT_STORAGE_DIR', root);

  try {
    const storage = new LocalProjectStorage();
    const binary = Buffer.from([0, 255, 128]);

    const makeImport = async (files: { path: string; content: string; encoding?: 'base64' }[]) => {
      const zipBase64 = (await archiveFiles(files)).toString('base64');
      const applied = await storage.importZip(scope.projectId, zipBase64, { replaceExisting: true });
      const entries = applied.map(({ path, content, encoding }) => ({ path, content, encoding: encoding ?? 'utf8' }));

      return { state: { files: { entries } }, replacement: { ...scope, replaceExisting: true as const, zipBase64 } };
    };
    const b = await makeImport([
      { path: 'old.txt', content: 'B\n' },
      { path: 'bytes.bin', content: binary.toString('base64'), encoding: 'base64' },
    ]);
    await expect(
      saveImportedGeneration(db, scope, 1, { files: { entries: b.state.files.entries.slice(1) } }, b.replacement),
    ).rejects.toMatchObject({ code: 'SAVED_GENERATION_IMPORT_INVENTORY_MISMATCH' });
    await expect(
      saveImportedGeneration(db, scope, 1, b.state, { ...b.replacement, workspaceId: 'two' }),
    ).rejects.toMatchObject({ code: 'SAVED_GENERATION_IMPORT_SCOPE_MISMATCH' });

    const mergeImport = { ...b.replacement, previousContents: {} };
    await expect(saveImportedGeneration(db, scope, 1, b.state, mergeImport)).rejects.toMatchObject({
      code: 'SAVED_GENERATION_IMPORT_SCOPE_MISMATCH',
    });

    const altered = structuredClone(b.state);
    altered.files.entries[0].content = 'AA==';
    await expect(saveImportedGeneration(db, scope, 1, altered, b.replacement)).rejects.toMatchObject({
      code: 'SAVED_GENERATION_IMPORT_INVENTORY_MISMATCH',
    });

    for (const path of ['.git/config', '.vibecore-workspaces/two/file']) {
      const entries = [{ path, content: 'fixture' }];
      await expect(
        saveImportedGeneration(
          db,
          scope,
          1,
          { files: { entries } },
          { ...b.replacement, zipBase64: (await archiveFiles(entries)).toString('base64') },
        ),
      ).rejects.toMatchObject({ code: 'SAVED_GENERATION_IMPORT_PROTECTED_PATH' });
    }
    expect(versions.get('one')).toBe(1);

    const savedB = await saveImportedGeneration(db, scope, 1, b.state, b.replacement);

    const c = await makeImport([
      { path: 'renamed.txt', content: 'C\n' },
      { path: 'created.txt', content: 'new' },
    ]);

    const savedC = await saveImportedGeneration(db, scope, 2, c.state, c.replacement);

    const inventory = async (ref: typeof savedB) =>
      Object.fromEntries(
        (await filesFromZipBase64((await readWorkspaceGeneration(db, ref)).toString('base64'))).map((f) => [
          f.path,
          decodeFileContent(f.content, f.encoding),
        ]),
      );
    expect(await inventory(savedB)).toEqual({ 'old.txt': Buffer.from('B\n'), 'bytes.bin': binary });
    expect(await inventory(savedC)).toEqual({ 'renamed.txt': Buffer.from('C\n'), 'created.txt': Buffer.from('new') });
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

it('advances from a verified full import through edits and subtree changes, preserving earlier archives', async () => {
  const { db, states, versions } = fixture();
  const scope = { projectId: 'p', workspaceId: 'one' };

  const entries = [
    { path: 'src/app.txt', content: 'B\n' },
    { path: 'src/data.bin', content: 'AP8=', encoding: 'base64' as const },
  ];
  const b = await saveImportedGeneration(
    db,
    scope,
    1,
    { view: 'editor', files: { entries } },
    {
      ...scope,
      replaceExisting: true,
      zipBase64: (await archiveFiles(entries)).toString('base64'),
    },
  );
  const apply = (ref: typeof b, op: Parameters<typeof advanceSavedGeneration>[3]) =>
    advanceSavedGeneration(db, scope, ref, op);
  const read = async (ref: typeof b) =>
    Object.fromEntries(
      (await filesFromZipBase64((await readWorkspaceGeneration(db, ref)).toString('base64'))).map((f) => [
        f.path,
        decodeFileContent(f.content, f.encoding),
      ]),
    );

  const c = await apply(b, { kind: 'write', path: 'src/app.txt', content: 'C\n' });
  const d = await apply(c, { kind: 'write', path: 'src/data.bin', content: '/wA=', encoding: 'base64' });
  const e = await apply(d, { kind: 'create', path: 'created', content: 'new' });
  const f = await apply(e, { kind: 'move', path: 'src', newPath: 'lib' });
  const g = await apply(f, { kind: 'delete', path: 'lib/data.bin' });
  expect(await read(b)).toEqual({ 'src/app.txt': Buffer.from('B\n'), 'src/data.bin': Buffer.from([0, 255]) });
  expect((await read(c))['src/app.txt']).toEqual(Buffer.from('C\n'));
  expect((await read(d))['src/data.bin']).toEqual(Buffer.from([255, 0]));
  expect((await read(e)).created).toEqual(Buffer.from('new'));
  expect((await read(f))['lib/data.bin']).toEqual(Buffer.from([255, 0]));
  expect(await read(g)).toEqual({ 'lib/app.txt': Buffer.from('C\n'), created: Buffer.from('new') });
  expect(states.get('one')).toMatchObject({ view: 'editor' });
  await expect(apply(f, { kind: 'delete', path: 'created' })).rejects.toThrow();
  await expect(apply({ ...g, contentHash: '0'.repeat(64) }, { kind: 'delete', path: 'created' })).rejects.toThrow();
  await expect(apply(g, { kind: 'move', path: 'lib', newPath: '.git/x' })).rejects.toThrow();
  await expect(apply(g, { kind: 'delete', path: '.vibecore-workspaces/two' })).rejects.toThrow();
  await expect(apply(g, { kind: 'move', path: 'lib', newPath: 'created' })).rejects.toThrow();
  states.set('one', { files: { entries: [] } });
  await expect(apply(g, { kind: 'delete', path: 'created' })).rejects.toMatchObject({
    code: 'SAVED_GENERATION_PARENT_MANIFEST_MISMATCH',
  });
  expect(versions.get('one')).toBe(g.version);
});
