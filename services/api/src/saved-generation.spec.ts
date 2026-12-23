import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseClient } from '@vibecore/database';
import JSZip from 'jszip';
import { expect, it, vi } from 'vitest';
import { LocalProjectStorage, archiveFiles, filesFromZipBase64, decodeFileContent } from './project-storage.js';
import { savedBuildContext } from './saved-build-context-store.js';
import { createSavedGenerationContext } from './saved-generation-context.js';
import {
  advanceSavedGeneration,
  readWorkspaceGeneration,
  saveImportedGeneration,
  saveGitGeneration,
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
  const dep = { metadata: {} as Record<string, unknown>, writes: 0 };
  const scopeWhere = { id: 'deploy1', projectId: 'p', workspaceId: 'one', status: 'QUEUED', provider: 'server' };

  const db = {
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const staged = new Map(versions);
      const rows = new Map(objects);
      const nextStates = new Map(states);

      let stagedMetadata: Record<string, unknown> | undefined;

      const result = await run({
        deployment: {
          findFirstOrThrow: async ({ where }: { where: unknown }) => {
            expect(where).toEqual(scopeWhere);
            return { metadata: structuredClone(dep.metadata) };
          },
          updateMany: async ({ where, data }: { where: unknown; data: { metadata: Record<string, unknown> } }) => {
            expect(where).toEqual({ ...scopeWhere, metadata: { equals: dep.metadata } });
            stagedMetadata = structuredClone(data.metadata);

            return { count: 1 };
          },
        },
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
          findFirstOrThrow: async ({ where }: { where: { projectId: string; kind: string; key: string } }) => {
            const obj = rows.get(where.key);

            if (!obj || obj.kind !== where.kind || obj.projectId !== where.projectId) {
              throw new Error('missing fixture context');
            }

            return structuredClone(obj);
          },
          create: async ({ data }: { data: Blob }) => {
            if (rows.has(data.key)) {
              throw new Error('duplicate generation');
            }

            rows.set(data.key, data);
          },
        },
      });

      if (stagedMetadata) {
        dep.metadata = stagedMetadata;
        dep.writes++;
      }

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

  return { db, versions, objects, states, dep };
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
    expect(b.modeTableHash).toBeNull();

    const descriptor = objects.get(b.key + '/reference-v1')!;
    objects.delete(descriptor.key);
    await expect(read(b)).rejects.toThrow();
    expect(objects.has(descriptor.key)).toBe(false);
    objects.set(descriptor.key, descriptor);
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

it('derives a reproducible TGZ from the selected saved ZIP B after C and verifies both hashes independently', async () => {
  const { db, objects } = fixture();
  const scope = { projectId: 'p', workspaceId: 'one' };

  const state = (label: string, bin: Buffer) => ({
    files: {
      entries: [
        { path: 'src/version.txt', content: label },
        { path: 'assets/image.bin', encoding: 'base64', content: bin.toString('base64') },
        { path: 'node_modules/ignored.txt', content: 'derived' },
      ],
    },
  });

  const raw = Buffer.from([0, 255, 128, 10]);
  const b = await saveWorkspaceGeneration(db, scope, 1, state('B\n', raw));
  const c = await saveWorkspaceGeneration(db, scope, b.version, state('C\n', Buffer.from([8])));
  const attempt = { ...scope, version: b.version, deploymentId: 'deploy1', buildId: 'build1' };
  const { binding, bytes } = await createSavedGenerationContext(db, b, attempt);
  const sha = (data: Buffer) => execFileSync('sha256sum', { input: data, encoding: 'utf8' }).split(' ')[0];
  expect(binding).toEqual({
    ...attempt,
    generationKey: b.key,
    zipSha256: sha(Buffer.from(objects.get(b.key)!.contentBase64, 'base64')),
    tarSha256: sha(bytes),
    tarByteLength: bytes.length,
    object: 'revisions/server-deploy/deploy1.tgz',
  });
  expect(Object.isFrozen(binding)).toBe(true);
  expect(execFileSync('tar', ['-tzf', '-'], { input: bytes, encoding: 'utf8' }).trim().split('\n').sort()).toEqual([
    './',
    './assets/',
    './assets/image.bin',
    './src/',
    './src/version.txt',
  ]);
  expect(execFileSync('tar', ['-xzOf', '-', './src/version.txt'], { input: bytes })).toEqual(Buffer.from('B\n'));
  expect(execFileSync('tar', ['-xzOf', '-', './assets/image.bin'], { input: bytes })).toEqual(raw);
  expect((await createSavedGenerationContext(db, b, attempt)).bytes).toEqual(bytes);
  await expect(createSavedGenerationContext(db, c, attempt)).rejects.toThrow();
  await expect(createSavedGenerationContext(db, { ...b, contentHash: c.contentHash }, attempt)).rejects.toThrow(
    'SAVED_GENERATION_GENERATION_BYTES_MISMATCH',
  );
  objects.delete(b.key);
  await expect(createSavedGenerationContext(db, b, attempt)).rejects.toThrow('missing generation');
});

it('creates one inspected context and resumes the same B bytes twice after C without replacing its binding', async () => {
  const { db, objects, dep } = fixture();
  const scope = { projectId: 'p', workspaceId: 'one' };
  const state = (version: string) => ({ files: { entries: [{ path: 'run', content: '#!/bin/sh\necho ' + version }] } });
  const b = await saveWorkspaceGeneration(db, scope, 1, state('B'));
  const attempt = { ...scope, version: b.version, buildId: 'build1', deploymentId: 'deploy1' };
  dep.metadata = { savedGeneration: b, queuedDispatch: 'execution-claimed', access: 'keep' };

  const run = (op: 'resume' | 'persist') => savedBuildContext(db, b, attempt, op, 'byte-inspection-only');
  await expect(savedBuildContext(db, b, attempt, 'persist', 'preserve-executables')).rejects.toThrow(
    'SAVED_CONTEXT_MODE_UNAVAILABLE',
  );
  await expect(run('resume')).rejects.toThrow('SAVED_CONTEXT_CONFLICT');
  expect(dep.writes).toBe(0);

  const initial = await run('persist');
  expect(execFileSync('tar', ['-tvzf', '-', './run'], { input: initial.bytes, encoding: 'utf8' })).toMatch(
    /^-rw-r--r-- /,
  );
  expect(initial.binding.purpose).toBe('byte-inspection-only');

  const c = await saveWorkspaceGeneration(db, scope, b.version, state('C'));

  for (const action of ['resume', 'resume', 'persist'] as const) {
    const restored = await run(action);
    expect(restored.binding).toEqual(initial.binding);
    expect(restored.bytes).toEqual(initial.bytes);
    expect(execFileSync('tar', ['-xzOf', '-', './run'], { input: restored.bytes, encoding: 'utf8' })).toBe(
      '#!/bin/sh\necho B',
    );
  }

  const before = structuredClone([...objects]);
  await expect(
    savedBuildContext(db, c, { ...attempt, version: c.version }, 'persist', 'byte-inspection-only'),
  ).rejects.toThrow('SAVED_CONTEXT_CONFLICT');
  await expect(
    savedBuildContext(db, b, { ...attempt, buildId: 'other' }, 'persist', 'byte-inspection-only'),
  ).rejects.toThrow('SAVED_CONTEXT_CONFLICT');
  expect([...objects]).toEqual(before);
  expect(dep.metadata).toEqual({
    savedGeneration: b,
    queuedDispatch: 'execution-claimed',
    access: 'keep',
    savedBuildContext: initial.binding,
  });
  expect(dep.writes).toBe(1);
  objects.delete(b.key + '/reference-v1');
  await expect(run('resume')).rejects.toThrow();
  expect(dep.writes).toBe(1);
});

it('keeps mode preservation closed when a Git-known executable and a mode-unknown ZIP enter full import', async () => {
  const root = await mkdtemp(join(tmpdir(), 'generation-mode-'));
  const scope = { projectId: 'p', workspaceId: 'one' };
  const script = '#!/bin/sh\nexit 0\n';
  vi.stubEnv('PROJECT_STORAGE_DIR', join(root, 'storage'));

  try {
    const git = (args: string[]) =>
      execFileSync('git', args, { cwd: root, env: { PATH: '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1' } });
    git(['init', '--quiet', '--template=']);
    await writeFile(join(root, 'run'), script);
    await chmod(join(root, 'run'), 0o755);
    git(['-c', 'core.filemode=true', 'add', '--', 'run']);

    const tree = git(['write-tree']).toString().trim();
    expect(git(['ls-tree', tree, '--', 'run']).toString()).toMatch(/^100755 blob /);

    const fromTree = git(['-c', 'tar.umask=0022', 'archive', '--format=tar.gz', tree, '--', 'run']);
    expect(execFileSync('tar', ['-tvzf', '-', 'run'], { input: fromTree, encoding: 'utf8' })).toMatch(/^-rwxr-xr-x /);

    const known = git(['archive', '--format=zip', tree, '--', 'run']);
    const unknown = await archiveFiles([{ path: 'run', content: script }]);
    const declared = (await JSZip.loadAsync(known)).file('run')?.unixPermissions;
    expect(typeof declared).toBe('number');
    expect(Number(declared) & 0o777).toBe(0o755);
    expect((await JSZip.loadAsync(unknown)).file('run')?.unixPermissions).toBeFalsy();

    const storage = new LocalProjectStorage();

    for (const zip of [known, unknown]) {
      const { db } = fixture();
      const zipBase64 = zip.toString('base64');
      const imported = await storage.importZip(scope.projectId, zipBase64, { replaceExisting: true });
      const entries = imported.map(({ path, content, encoding }) => ({ path, content, encoding: encoding ?? 'utf8' }));

      const b = await saveImportedGeneration(
        db,
        scope,
        1,
        { files: { entries } },
        { ...scope, zipBase64, replaceExisting: true },
      );

      const attempt = { ...scope, version: b.version, deploymentId: 'deploy1', buildId: 'build1' };
      const preview = await createSavedGenerationContext(db, b, attempt);
      expect(execFileSync('tar', ['-tvzf', '-', './run'], { input: preview.bytes, encoding: 'utf8' })).toMatch(
        /^-rw-r--r-- /,
      );
      expect(execFileSync('tar', ['-xzOf', '-', './run'], { input: preview.bytes, encoding: 'utf8' })).toBe(script);
      await expect(savedBuildContext(db, b, attempt, 'persist', 'preserve-executables')).rejects.toThrow(
        'SAVED_CONTEXT_MODE_UNAVAILABLE',
      );
    }
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

it('binds Git modes to saved ZIP versions through write, rename and deletion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mode-revisions-'));
  const scope = { projectId: 'p', workspaceId: 'one' };
  const { db } = fixture();

  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, env: { PATH: '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1' } })
      .toString()
      .trim();

  try {
    git('init', '-q', '--template=');
    await writeFile(join(root, 'tool'), 'B');
    await chmod(join(root, 'tool'), 0o755);

    const binary = Buffer.from([0, 255]);
    await writeFile(join(root, 'data'), binary);
    git('-c', 'core.filemode=true', 'add', 'tool', 'data');

    const tree = git('write-tree');

    const commit = git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@invalid',
      'commit-tree',
      tree,
      '-m',
      'fixture',
    );

    const imported = { ...scope, checkout: root, commit };

    const entries = [
      { path: 'tool', content: 'B' },
      { path: 'data', content: binary.toString('base64'), encoding: 'base64' },
    ];

    const state = { files: { entries } };
    await expect(
      saveGitGeneration(
        db,
        scope,
        1,
        { files: { entries: [...entries.slice(1), { path: 'tool', content: 'C' }] } },
        imported,
      ),
    ).rejects.toThrow('INVALID_MODE_EVIDENCE');
    await expect(saveGitGeneration(db, scope, 1, state, { ...imported, workspaceId: 'two' })).rejects.toThrow(
      'INVALID_MODE_EVIDENCE',
    );

    const blob = git('rev-parse', commit + ':tool');
    git('update-index', '--add', '--cacheinfo', '120000,' + blob + ',link');

    const linked = git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@invalid',
      'commit-tree',
      git('write-tree'),
      '-m',
      'fixture',
    );
    await expect(
      saveGitGeneration(
        db,
        scope,
        1,
        { files: { entries: [...entries, { path: 'link', content: 'B' }] } },
        { ...imported, commit: linked },
      ),
    ).rejects.toThrow('INVALID_MODE_EVIDENCE');

    const b = await saveGitGeneration(db, scope, 1, state, imported);
    await expect(
      advanceSavedGeneration(db, scope, b, { kind: 'create', path: 'unknown', content: '' }, 'verified-git'),
    ).rejects.toThrow('INVALID_MODE_EVIDENCE');

    const updated = await advanceSavedGeneration(
      db,
      scope,
      b,
      { kind: 'write', path: 'tool', content: 'C' },
      'verified-git',
    );
    const renamed = await advanceSavedGeneration(
      db,
      scope,
      updated,
      { kind: 'move', path: 'tool', newPath: 'bin/tool' },
      'verified-git',
    );

    const c = await advanceSavedGeneration(db, scope, renamed, { kind: 'delete', path: 'data' }, 'verified-git');

    for (const [ref, path, content] of [
      [b, 'tool', 'B'],
      [c, 'bin/tool', 'C'],
    ] as const) {
      const zip = await JSZip.loadAsync(await readWorkspaceGeneration(db, ref));
      expect(await zip.file(path)?.async('string')).toBe(content);

      const attempt = { ...scope, version: ref.version, deploymentId: 'deployment', buildId: 'build' };
      const { bytes } = await createSavedGenerationContext(db, ref, attempt, 'verified-git');
      const tar = (...args: string[]) => execFileSync('tar', args, { input: bytes });
      expect(tar('-tvzf', '-', './' + path).toString()).toMatch(/^-rwxr-xr-x /);
      expect(tar('-xzOf', '-', './' + path).toString()).toBe(content);

      if (ref === b) {
        expect(tar('-tvzf', '-', './data').toString()).toMatch(/^-rw-r--r-- /);
        expect(tar('-xzOf', '-', './data')).toEqual(binary);
      } else {
        expect(tar('-tzf', '-').toString().split('\n')).not.toContain('./data');
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
