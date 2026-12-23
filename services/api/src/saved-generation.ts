// Internal candidate for a complete, already authorized save of an existing workspace.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import type { DatabaseClient, Prisma } from '@vibecore/database';
import { archiveFiles, filesFromZipBase64, decodeFileContent, SECONDARY_WORKSPACES_DIR } from './project-storage.js';

class SavedGenerationError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

type Scope = { projectId: string; workspaceId: string };
type Db = Pick<DatabaseClient, '$transaction' | 'projectStorageObject'>;

const kind = 'saved-workspace-generation';

function generationKey(scope: Scope, version: number) {
  if (!scope.projectId || !scope.workspaceId || !Number.isSafeInteger(version) || version < 1) {
    throw new SavedGenerationError('SAVED_GENERATION_INVALID_GENERATION');
  }

  return [kind, encodeURIComponent(scope.projectId), encodeURIComponent(scope.workspaceId), version].join('/');
}

function archiveEntries(state: Prisma.InputJsonObject) {
  const manifest = state.files;

  if (!manifest || typeof manifest !== 'object' || !('entries' in manifest) || !Array.isArray(manifest.entries)) {
    throw new SavedGenerationError('SAVED_GENERATION_MISSING_FILE_MANIFEST');
  }

  const paths = new Set<string>();

  return manifest.entries.map((entry: unknown) => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !('path' in entry) ||
      typeof entry.path !== 'string' ||
      entry.path.includes('\\') ||
      entry.path.includes('\0') ||
      entry.path.split('/').some((p) => !p || p === '.' || p === '..') ||
      paths.has(entry.path) ||
      !('content' in entry) ||
      typeof entry.content !== 'string'
    ) {
      throw new SavedGenerationError('SAVED_GENERATION_INVALID_ARCHIVE_ENTRY');
    }

    paths.add(entry.path);

    const encoding = 'encoding' in entry ? entry.encoding : 'utf8';

    if (encoding !== 'utf8' && encoding !== 'base64') {
      throw new SavedGenerationError('SAVED_GENERATION_INVALID_ENCODING');
    }

    if (Buffer.from(entry.content, encoding).toString(encoding) !== entry.content) {
      throw new SavedGenerationError('SAVED_GENERATION_LOSSY_ARCHIVE_ENTRY');
    }

    return { path: entry.path, content: entry.content, encoding: encoding as 'utf8' | 'base64' };
  });
}

export async function saveWorkspaceGeneration(
  db: Pick<Db, '$transaction'>,
  scope: Scope,
  expectedVersion: number,
  nextState: Prisma.InputJsonObject,
) {
  return persistGeneration(db, scope, expectedVersion, nextState);
}

type Mode = '100644' | '100755';
type Modes = Map<string, Mode>;

const git = promisify(execFile);
const invalidModes = () => new SavedGenerationError('SAVED_GENERATION_INVALID_MODE_EVIDENCE');

// Internal only: checkout and commit must come from the authorized importer, never the request.
export async function saveGitGeneration(
  db: Pick<Db, '$transaction'>,
  authorized: Scope,
  expectedVersion: number,
  nextState: Prisma.InputJsonObject,
  imported: Scope & { checkout: string; commit: string },
) {
  const scope = { ...authorized };
  const state = structuredClone(nextState);
  const { projectId, workspaceId, commit, checkout } = imported;

  if (
    projectId !== scope.projectId ||
    workspaceId !== scope.workspaceId ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)
  ) {
    throw invalidModes();
  }

  const run = async (...args: string[]) =>
    (
      await git('git', ['--no-replace-objects', '--git-dir', checkout + '/.git', ...args], {
        encoding: 'buffer',
        maxBuffer: 64 * 1024 * 1024,
        env: {
          PATH: '/usr/bin:/bin',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_NO_LAZY_FETCH: '1',
          GIT_ALLOW_PROTOCOL: '',
        },
      })
    ).stdout;

  if ((await run('cat-file', '-t', commit)).toString().trim() !== 'commit') {
    throw invalidModes();
  }

  const tree = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    await run('ls-tree', '-rz', '--full-tree', commit),
  );

  const files = new Map(archiveEntries(state).map((file) => [file.path, file]));
  const modes: Modes = new Map();

  for (const entry of tree.split('\0').slice(0, -1)) {
    const tab = entry.indexOf('\t');
    const path = entry.slice(tab + 1);
    requireMutablePath(path);

    const [mode, kind, oid] = entry.slice(0, tab).split(' ');
    const file = files.get(path);

    if ((mode !== '100644' && mode !== '100755') || kind !== 'blob' || !file || modes.has(path)) {
      throw invalidModes();
    }

    if (!(await run('cat-file', 'blob', oid)).equals(decodeFileContent(file.content, file.encoding))) {
      throw invalidModes();
    }

    modes.set(path, mode);
  }

  if (modes.size !== files.size) {
    throw invalidModes();
  }

  return persistGeneration(db, scope, expectedVersion, state, modes);
}

async function persistGeneration(
  db: Pick<Db, '$transaction'>,
  scope: Scope,
  expectedVersion: number,
  nextState: Prisma.InputJsonObject,
  modes?: Modes,
) {
  const { projectId, workspaceId } = scope;
  generationKey(scope, expectedVersion);

  const version = expectedVersion + 1;
  const key = generationKey(scope, version);
  const state = structuredClone(nextState);
  const zip = await archiveFiles(archiveEntries(state));
  const byteLength = zip.length;
  const contentHash = createHash('sha256').update(zip).digest('hex');

  return db.$transaction(async (tx) => {
    const result = await tx.workspaceIdeState.updateMany({
      where: { workspaceId, workspace: { projectId }, version: expectedVersion },
      data: { state, version: { increment: 1 } },
    });

    if (result.count !== 1) {
      throw new SavedGenerationError('SAVED_GENERATION_GENERATION_CONFLICT');
    }

    await tx.projectStorageObject.create({
      data: { projectId, key, kind, contentBase64: zip.toString('base64'), byteLength, contentHash },
    });

    if (modes) {
      const table = Buffer.from(JSON.stringify({ key, contentHash, entries: [...modes] }));
      await tx.projectStorageObject.create({
        data: {
          projectId,
          key: key + '/modes',
          kind: 'git-generation-modes',
          contentBase64: table.toString('base64'),
          byteLength: table.length,
          contentHash: createHash('sha256').update(table).digest('hex'),
        },
      });
    }

    return { projectId, workspaceId, version, key, byteLength, contentHash };
  });
}

export async function readWorkspaceGeneration(db: Db, ref: Awaited<ReturnType<typeof saveWorkspaceGeneration>>) {
  const { key, projectId, workspaceId, version, byteLength, contentHash } = ref;

  if (key !== generationKey({ projectId, workspaceId }, version)) {
    throw new SavedGenerationError('SAVED_GENERATION_GENERATION_KEY_MISMATCH');
  }

  const object = await db.projectStorageObject.findFirstOrThrow({ where: { key, projectId, kind } });
  const bytes = Buffer.from(object.contentBase64, 'base64');

  if (
    bytes.length !== byteLength ||
    object.byteLength !== byteLength ||
    object.contentHash !== contentHash ||
    createHash('sha256').update(bytes).digest('hex') !== contentHash
  ) {
    throw new SavedGenerationError('SAVED_GENERATION_GENERATION_BYTES_MISMATCH');
  }

  return bytes;
}

export async function readGitGenerationModes(
  db: Db,
  ref: Awaited<ReturnType<typeof saveWorkspaceGeneration>>,
  paths: string[],
) {
  if (generationKey(ref, ref.version) !== ref.key) {
    throw invalidModes();
  }

  const object = await db.projectStorageObject.findFirstOrThrow({
    where: { key: ref.key + '/modes', projectId: ref.projectId, kind: 'git-generation-modes' },
  });

  const bytes = Buffer.from(object.contentBase64, 'base64');

  if (object.byteLength !== bytes.length || object.contentHash !== createHash('sha256').update(bytes).digest('hex')) {
    throw invalidModes();
  }

  const data = JSON.parse(bytes.toString());

  if (data.key !== ref.key || data.contentHash !== ref.contentHash || !Array.isArray(data.entries)) {
    throw invalidModes();
  }

  const modes: Modes = new Map();

  for (const entry of data.entries) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      (entry[1] !== '100644' && entry[1] !== '100755') ||
      modes.has(entry[0])
    ) {
      throw invalidModes();
    }

    modes.set(entry[0], entry[1]);
  }

  if (modes.size !== paths.length || paths.some((path) => !modes.has(path))) {
    throw invalidModes();
  }

  return modes;
}

export async function validatedGenerationFiles(zipBase64: string) {
  const files = await filesFromZipBase64(zipBase64);

  for (const file of files) {
    requireMutablePath(file.path);
  }

  return files;
}

export async function validateGenerationImportPaths(zipBase64: string) {
  await validatedGenerationFiles(zipBase64);
}

/*
 * Internal only. The caller must own both the authorized workspace and the completed replacement.
 * A project-only import result cannot supply this workspace-scoped evidence.
 */
export async function saveImportedGeneration(
  db: Pick<Db, '$transaction'>,
  authorized: Scope,
  expectedVersion: number,
  nextState: Prisma.InputJsonObject,
  replacement: Scope & { replaceExisting: true; zipBase64: string },
) {
  const scope = { ...authorized };

  if (
    replacement.replaceExisting !== true ||
    'previousContents' in replacement ||
    replacement.projectId !== scope.projectId ||
    replacement.workspaceId !== scope.workspaceId
  ) {
    throw new SavedGenerationError('SAVED_GENERATION_IMPORT_SCOPE_MISMATCH');
  }

  const state = structuredClone(nextState);
  const entries = archiveEntries(state);
  const imported = await filesFromZipBase64(replacement.zipBase64);
  const byPath = new Map(entries.map((f) => [f.path, f]));

  if (imported.length !== byPath.size) {
    throw new SavedGenerationError('SAVED_GENERATION_IMPORT_INVENTORY_MISMATCH');
  }

  for (const file of imported) {
    if (file.path.split('/').includes('.git') || file.path.split('/')[0] === SECONDARY_WORKSPACES_DIR) {
      throw new SavedGenerationError('SAVED_GENERATION_IMPORT_PROTECTED_PATH');
    }

    const saved = byPath.get(file.path);

    if (
      !saved ||
      !decodeFileContent(saved.content, saved.encoding).equals(decodeFileContent(file.content, file.encoding))
    ) {
      throw new SavedGenerationError('SAVED_GENERATION_IMPORT_INVENTORY_MISMATCH');
    }
  }

  return saveWorkspaceGeneration(db, scope, expectedVersion, state);
}

type FileMutation =
  | { kind: 'write' | 'create'; path: string; content: string; encoding?: 'utf8' | 'base64' }
  | { kind: 'delete'; path: string }
  | { kind: 'move'; path: string; newPath: string };

function requireMutablePath(path: string) {
  const parts = path.split('/');

  if (
    path.includes('\\') ||
    path.includes('\0') ||
    parts.some((part) => !part || part === '.' || part === '..' || part === '.git') ||
    parts[0] === SECONDARY_WORKSPACES_DIR
  ) {
    throw new SavedGenerationError('SAVED_GENERATION_INVALID_MUTATION_PATH');
  }
}

// Only handles acknowledged operations on regular files and subtrees represented by files.
export async function advanceSavedGeneration(
  db: Db & Pick<DatabaseClient, 'workspaceIdeState'>,
  authorized: Scope,
  previous: Awaited<ReturnType<typeof saveWorkspaceGeneration>>,
  operation: FileMutation,
  modePolicy?: 'verified-git',
) {
  const scope = { ...authorized };
  const ref = { ...previous };
  const op = { ...operation };

  if (scope.workspaceId !== ref.workspaceId || scope.projectId !== ref.projectId) {
    throw new SavedGenerationError('SAVED_GENERATION_MUTATION_SCOPE_MISMATCH');
  }

  requireMutablePath(op.path);

  if (op.kind === 'move') {
    requireMutablePath(op.newPath);
  }

  const archive = await readWorkspaceGeneration(db, ref);
  const files = await filesFromZipBase64(archive.toString('base64'));

  const head = await db.workspaceIdeState.findFirstOrThrow({
    where: { workspaceId: scope.workspaceId, workspace: { projectId: scope.projectId }, version: ref.version },
    select: { state: true },
  });

  const state = head.state as Prisma.InputJsonObject;
  const manifest = archiveEntries(state);
  const byPath = new Map(files.map((file) => [file.path, file]));

  if (
    manifest.length !== byPath.size ||
    manifest.some((f) => {
      const archived = byPath.get(f.path);
      return (
        !archived ||
        !decodeFileContent(archived.content, archived.encoding).equals(decodeFileContent(f.content, f.encoding))
      );
    })
  ) {
    throw new SavedGenerationError('SAVED_GENERATION_PARENT_MANIFEST_MISMATCH');
  }

  const modes = modePolicy === 'verified-git' ? await readGitGenerationModes(db, ref, [...byPath.keys()]) : undefined;

  if (modes && op.kind === 'create') {
    throw invalidModes();
  }

  const metadata = state.files as Prisma.InputJsonObject;
  const oldEntries = metadata.entries as Prisma.InputJsonObject[];
  const extras = new Map(oldEntries.map((entry) => [entry.path as string, entry]));
  const under = (path: string, root: string) => path === root || path.startsWith(root + '/');
  const collision = (root: string) => files.some((f) => under(f.path, root) || under(root, f.path));
  const invalid = () => new SavedGenerationError('SAVED_GENERATION_INVALID_MUTATION');

  switch (op.kind) {
    case 'write':
    case 'create':
      if (op.kind === 'write' ? !byPath.has(op.path) : collision(op.path)) {
        throw invalid();
      }

      byPath.set(op.path, { path: op.path, content: op.content, encoding: op.encoding ?? 'utf8' });
      extras.set(op.path, { ...extras.get(op.path), ecrit: true });
      break;
    case 'delete':
    case 'move': {
      const affected = files.filter((f) => under(f.path, op.path));

      if (!affected.length || (op.kind === 'move' && (under(op.newPath, op.path) || collision(op.newPath)))) {
        throw invalid();
      }

      for (const file of affected) {
        byPath.delete(file.path);

        const mode = modes?.get(file.path);
        modes?.delete(file.path);

        if (op.kind === 'move') {
          const path = op.newPath + file.path.slice(op.path.length);

          if (mode) {
            modes?.set(path, mode);
          }

          byPath.set(path, { ...file, path });
          extras.set(path, { ...extras.get(file.path), ecrit: true });
        }
      }
      break;
    }
    default:
      throw invalid();
  }

  const entries = Array.from(byPath.values(), (f) => ({ ...extras.get(f.path), ...f }));

  return persistGeneration(db, scope, ref.version, { ...state, files: { ...metadata, entries } }, modes);
}
