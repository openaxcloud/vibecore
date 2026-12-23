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
type GenerationReference = Scope & {
  version: number;
  key: string;
  byteLength: number;
  contentHash: string;
  modeTableHash: string | null;
};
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
  parent?: GenerationReference,
) {
  generationKey(scope, expectedVersion);

  const state = structuredClone(nextState);
  const zip = await archiveFiles(archiveEntries(state));

  if (parent) {
    return db.$transaction(
      async (tx) => {
        await readWorkspaceGeneration(tx, parent);
        return commitGeneration(tx, scope, expectedVersion, state, zip, modes);
      },
      { isolationLevel: 'Serializable' },
    );
  }

  return db.$transaction((tx) => commitGeneration(tx, scope, expectedVersion, state, zip, modes));
}

async function commitGeneration(
  tx: Prisma.TransactionClient,
  scope: Scope,
  expectedVersion: number,
  state: Prisma.InputJsonObject,
  zip: Buffer,
  modes?: Modes,
): Promise<GenerationReference> {
  const { projectId, workspaceId } = scope;
  const version = expectedVersion + 1;
  const key = generationKey(scope, version);
  const byteLength = zip.length;
  const contentHash = createHash('sha256').update(zip).digest('hex');

  if (modes) {
    const entries = archiveEntries(state);

    if (
      modes.size !== entries.length ||
      entries.some((entry) => !['100644', '100755'].includes(modes.get(entry.path) ?? ''))
    ) {
      throw invalidModes();
    }
  }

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

  const table = modes ? Buffer.from(JSON.stringify({ key, contentHash, entries: [...modes] })) : undefined;
  const modeTableHash = table ? createHash('sha256').update(table).digest('hex') : null;
  const reference = { projectId, workspaceId, version, key, byteLength, contentHash, modeTableHash };
  const descriptor = Buffer.from(JSON.stringify(reference));

  await tx.projectStorageObject.create({
    data: {
      projectId,
      key: key + '/reference-v1',
      kind: 'saved-generation-reference-v1',
      contentBase64: descriptor.toString('base64'),
      byteLength: descriptor.length,
      contentHash: createHash('sha256').update(descriptor).digest('hex'),
    },
  });

  if (table && modeTableHash) {
    await tx.projectStorageObject.create({
      data: {
        projectId,
        key: key + '/modes',
        kind: 'git-generation-modes',
        contentBase64: table.toString('base64'),
        byteLength: table.length,
        contentHash: modeTableHash,
      },
    });
  }

  return reference;
}

async function readGenerationReference(
  db: Pick<Db, 'projectStorageObject'>,
  base: Omit<Awaited<ReturnType<typeof saveWorkspaceGeneration>>, 'modeTableHash'>,
) {
  const { projectId, workspaceId, version, key, byteLength, contentHash } = base;

  const object = await db.projectStorageObject.findFirstOrThrow({
    where: { projectId, key: key + '/reference-v1', kind: 'saved-generation-reference-v1' },
  });

  const bytes = Buffer.from(object.contentBase64, 'base64');

  if (bytes.length !== object.byteLength || createHash('sha256').update(bytes).digest('hex') !== object.contentHash) {
    throw invalidModes();
  }

  const descriptor = JSON.parse(bytes.toString());

  if (
    !descriptor ||
    descriptor.key !== key ||
    descriptor.projectId !== projectId ||
    descriptor.workspaceId !== workspaceId ||
    descriptor.version !== version ||
    descriptor.byteLength !== byteLength ||
    descriptor.contentHash !== contentHash ||
    !(
      descriptor.modeTableHash === null ||
      (typeof descriptor.modeTableHash === 'string' && /^[0-9a-f]{64}$/.test(descriptor.modeTableHash))
    )
  ) {
    throw invalidModes();
  }

  return {
    projectId,
    workspaceId,
    version,
    key,
    byteLength,
    contentHash,
    modeTableHash: descriptor.modeTableHash as string | null,
  };
}

export async function readWorkspaceGeneration(
  db: Pick<Db, 'projectStorageObject'>,
  ref: Awaited<ReturnType<typeof saveWorkspaceGeneration>>,
) {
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

  const reference = await readGenerationReference(db, ref);

  if (ref.modeTableHash !== reference.modeTableHash) {
    throw invalidModes();
  }

  if (reference.modeTableHash !== null) {
    const files = await validatedGenerationFiles(bytes.toString('base64'));
    await readGitGenerationModes(
      db,
      reference,
      files.map((file) => file.path),
    );
  }

  return bytes;
}

export async function readGitGenerationModes(
  db: Pick<Db, 'projectStorageObject'>,
  ref: Awaited<ReturnType<typeof saveWorkspaceGeneration>>,
  paths: string[],
) {
  if (generationKey(ref, ref.version) !== ref.key) {
    throw invalidModes();
  }

  const reference = await readGenerationReference(db, ref);

  if (reference.modeTableHash === null || reference.modeTableHash !== ref.modeTableHash) {
    throw invalidModes();
  }

  const object = await db.projectStorageObject.findFirstOrThrow({
    where: { key: ref.key + '/modes', projectId: ref.projectId, kind: 'git-generation-modes' },
  });

  const bytes = Buffer.from(object.contentBase64, 'base64');

  if (
    object.contentHash !== ref.modeTableHash ||
    object.byteLength !== bytes.length ||
    object.contentHash !== createHash('sha256').update(bytes).digest('hex')
  ) {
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

  const modes =
    modePolicy === 'verified-git' || ref.modeTableHash !== null
      ? await readGitGenerationModes(db, ref, [...byPath.keys()])
      : undefined;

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

  return persistGeneration(db, scope, ref.version, { ...state, files: { ...metadata, entries } }, modes, ref);
}

type Observation = { activityId: string; actorUserId: string };

const observationAction = 'project.export_zip.verified_parent';
const parentConflict = () => new SavedGenerationError('SAVED_GENERATION_GENERATION_CONFLICT');

async function observedParent(tx: Prisma.TransactionClient, scope: Scope) {
  const roots = await tx.workspace.findMany({
    where: { projectId: scope.projectId },
    orderBy: { createdAt: 'asc' },
    take: 2,
    select: { id: true, createdAt: true },
  });

  if (roots[0]?.id !== scope.workspaceId || roots[0].createdAt.getTime() === roots[1]?.createdAt.getTime()) {
    throw parentConflict();
  }

  const project = await tx.projectIdeState.findUniqueOrThrow({ where: { projectId: scope.projectId } });
  const workspace = await tx.workspaceIdeState.findUniqueOrThrow({ where: { workspaceId: scope.workspaceId } });
  const key = generationKey(scope, workspace.version);

  const object = await tx.projectStorageObject.findFirstOrThrow({
    where: { key, kind, projectId: scope.projectId },
    select: { byteLength: true, contentHash: true },
  });

  const generation = await readGenerationReference(tx, { ...scope, version: workspace.version, key, ...object });
  const bytes = await readWorkspaceGeneration(tx, generation);
  const files = await validatedGenerationFiles(bytes.toString('base64'));
  const byPath = new Map(files.map((file) => [file.path, file]));

  if (!files.length || byPath.size !== files.length) {
    throw parentConflict();
  }

  for (const row of [project, workspace]) {
    const entries = archiveEntries(row.state as Prisma.InputJsonObject);

    if (
      entries.length !== files.length ||
      entries.some((entry) => {
        const file = byPath.get(entry.path);
        return !file || file.content !== entry.content || file.encoding !== entry.encoding;
      })
    ) {
      throw parentConflict();
    }
  }

  return {
    bytes,
    metadata: { projectVersion: project.version, generation, modeTableHash: generation.modeTableHash },
  };
}

// The route supplies the authenticated actor and authorized primary workspace.
export function observeEditorParent(db: Db, scope: Scope, actorUserId: string) {
  return db.$transaction(
    async (tx) => {
      const { bytes, metadata } = await observedParent(tx, scope);

      const activity = await tx.projectActivity.create({
        data: { projectId: scope.projectId, actorUserId, action: observationAction, metadata },
      });

      return {
        bytes,
        manifestVersion: metadata.projectVersion,
        activityId: activity.id,
        generation: metadata.generation,
      };
    },
    { isolationLevel: 'Serializable' },
  );
}

// Internal recipe only. The caller must already hold write authorization for this exact scope.
export async function commitVerifiedEditorGeneration(
  db: Db,
  authorized: Scope,
  expectedProjectVersion: number,
  parent: Awaited<ReturnType<typeof saveWorkspaceGeneration>> | Observation,
  edit: { path: string; content: string; previous?: string },
  authorize?: (tx: Prisma.TransactionClient) => Promise<void>,
) {
  const scope = { ...authorized };
  const supplied = { ...parent };
  const { path, content } = edit;
  const conflict = () => new SavedGenerationError('SAVED_GENERATION_GENERATION_CONFLICT');

  if (
    ('key' in supplied && (supplied.projectId !== scope.projectId || supplied.workspaceId !== scope.workspaceId)) ||
    !Number.isSafeInteger(expectedProjectVersion) ||
    expectedProjectVersion < 1 ||
    typeof content !== 'string' ||
    content.includes('\0') ||
    Buffer.from(content).toString() !== content
  ) {
    throw conflict();
  }

  requireMutablePath(path);

  return db.$transaction(
    async (tx) => {
      await authorize?.(tx);

      let ref;

      if ('activityId' in supplied) {
        if (
          typeof supplied.activityId !== 'string' ||
          !supplied.activityId ||
          typeof supplied.actorUserId !== 'string' ||
          !supplied.actorUserId
        ) {
          throw parentConflict();
        }

        const { metadata } = await observedParent(tx, scope);

        if (metadata.projectVersion !== expectedProjectVersion) {
          throw parentConflict();
        }

        await tx.projectActivity.findFirstOrThrow({
          where: {
            id: supplied.activityId,
            projectId: scope.projectId,
            actorUserId: supplied.actorUserId,
            action: observationAction,
            metadata: { equals: metadata },
          },
        });
        ref = metadata.generation;
      } else {
        ref = supplied;
      }

      const primaries = await tx.workspace.findMany({
        where: { projectId: scope.projectId },
        orderBy: { createdAt: 'asc' },
        take: 2,
        select: { id: true, createdAt: true },
      });

      if (
        primaries[0]?.id !== scope.workspaceId ||
        primaries[0].createdAt.getTime() === primaries[1]?.createdAt.getTime()
      ) {
        throw conflict();
      }

      const project = await tx.projectIdeState.findFirstOrThrow({
        where: { projectId: scope.projectId, version: expectedProjectVersion },
      });
      const workspace = await tx.workspaceIdeState.findFirstOrThrow({
        where: { workspaceId: scope.workspaceId, workspace: { projectId: scope.projectId }, version: ref.version },
      });

      const zip = await readWorkspaceGeneration(tx, ref);
      const archived = await validatedGenerationFiles(zip.toString('base64'));
      const byPath = new Map(archived.map((file) => [file.path, file]));

      if (!byPath.size || byPath.size !== archived.length || byPath.get(path)?.encoding !== 'utf8') {
        throw conflict();
      }

      if (edit.previous !== undefined && byPath.get(path)?.content !== edit.previous) {
        throw conflict();
      }

      const modes = ref.modeTableHash === null ? undefined : await readGitGenerationModes(tx, ref, [...byPath.keys()]);
      const updatedAt = new Date().toISOString();

      function advance(state: Prisma.JsonValue) {
        const root = state as Prisma.InputJsonObject;
        const entries = archiveEntries(root);

        if (entries.length !== byPath.size) {
          throw conflict();
        }

        for (const e of entries) {
          const file = byPath.get(e.path);

          if (!file || e.encoding !== file.encoding || e.content !== file.content) {
            throw conflict();
          }
        }

        const manifest = root.files as Prisma.InputJsonObject;
        const raw = manifest.entries as Prisma.InputJsonObject[];

        const next = raw.map((entry) => {
          /*
           * These are the only entry formats supplied by the versioned manifests.
           * Refuse unrepresented mode bits or other file semantics instead of dropping them.
           */
          if (Object.keys(entry).some((key) => !['path', 'content', 'encoding', 'ecrit'].includes(key))) {
            throw conflict();
          }

          return entry.path === path ? { ...entry, content, ecrit: true } : entry;
        });

        return { ...root, files: { ...manifest, updatedAt, entries: next } };
      }

      const p = advance(project.state);
      const w = advance(workspace.state);
      const nextZip = await archiveFiles(archiveEntries(w));
      const clock = (project.state as Prisma.InputJsonObject).fileWriteClock as Prisma.InputJsonObject | undefined;
      const projectVersion = expectedProjectVersion + 1;

      const changed = await tx.projectIdeState.updateMany({
        where: { projectId: scope.projectId, version: expectedProjectVersion },
        data: {
          version: { increment: 1 },
          state: {
            ...p,
            fileWriteClock: {
              ...clock,
              replaced: clock?.replaced ?? 0,
              paths: { ...(clock?.paths as Prisma.InputJsonObject), [path]: projectVersion },
            },
          },
        },
      });

      if (changed.count !== 1) {
        throw conflict();
      }

      const generation = await commitGeneration(tx, scope, ref.version, w, nextZip, modes);

      if ('activityId' in supplied) {
        const { metadata } = await observedParent(tx, scope);

        const activity = await tx.projectActivity.create({
          data: { projectId: scope.projectId, actorUserId: supplied.actorUserId, action: observationAction, metadata },
        });

        return { projectVersion, generation, editorObservationId: activity.id };
      }

      return { projectVersion, generation };
    },
    { isolationLevel: 'Serializable' },
  );
}
