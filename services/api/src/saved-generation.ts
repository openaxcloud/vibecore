// Internal candidate for a complete, already authorized save of an existing workspace.
import { createHash } from 'node:crypto';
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

export async function validateGenerationImportPaths(zipBase64: string) {
  for (const file of await filesFromZipBase64(zipBase64)) {
    requireMutablePath(file.path);
  }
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

        if (op.kind === 'move') {
          const path = op.newPath + file.path.slice(op.path.length);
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

  return saveWorkspaceGeneration(db, scope, ref.version, { ...state, files: { ...metadata, entries } });
}
